// The global Codex/OpenCode writes are opt-in. These tests use their own
// process so the worker's module-level config paths point at temp dirs.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'orca-global-config-'))
const previousCodexHome = process.env.CODEX_HOME
const previousXdgHome = process.env.XDG_CONFIG_HOME
const previousXdgState = process.env.XDG_STATE_HOME
const previousTmp = process.env.TMPDIR
process.env.CODEX_HOME = join(home, 'codex')
process.env.XDG_CONFIG_HOME = join(home, 'xdg')
process.env.XDG_STATE_HOME = join(home, 'state')
// worker/main.mjs derives OPENCODE_CONFIG_DIR from os.tmpdir() at import time.
// Redirect TMPDIR too, or these tests clobber the real per-launch catalogs.
process.env.TMPDIR = join(home, 'tmp')
mkdirSync(process.env.TMPDIR, { recursive: true })

const { applyGlobalAgentConfig, restoreGlobalAgentConfig, openCodeProfileRouted, codexProfileRouted, globalPublishFlags, normalizeUsageFetchInput } = await import('../worker/main.mjs')
const { DEFAULT_CONFIG, normalizeConfig } = await import('../worker/sidecar.mjs')

const codexFile = join(process.env.CODEX_HOME, 'config.toml')
const opencodeDir = join(process.env.XDG_CONFIG_HOME, 'opencode')
const opencodeFile = join(opencodeDir, 'opencode.jsonc')
const config = normalizeConfig({
  ...structuredClone(DEFAULT_CONFIG),
  providers: [{ name: 'demo', baseUrl: 'https://api.example.com', models: ['demo/model'], keys: [] }],
  defaultModel: 'demo/model'
})

function storageHarness() {
  const store = new Map()
  return {
    store,
    orca: {
      storage: {
        get: async (key) => store.get(key) ?? null,
        set: async (key, value) => { store.set(key, value) },
        delete: async (key) => { store.delete(key) }
      }
    }
  }
}

test.after(() => {
  if (previousCodexHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = previousCodexHome
  if (previousXdgHome === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = previousXdgHome
  if (previousXdgState === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previousXdgState
  if (previousTmp === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = previousTmp
  rmSync(home, { recursive: true, force: true })
})

test('global routing outside Orca is opt-in and the directory name is compliant', () => {
  const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
  const setting = manifest.contributes.settings.find((item) => item.key === 'routeOutsideOrca')
  assert.ok(setting)
  assert.equal(setting.default, false)
  assert.match(setting.title, /outside Orca/)
  // The directory rejects names that start with "Orca"; the id may stay.
  assert.equal(manifest.name.startsWith('Orca'), false)
  assert.equal(manifest.id, 'llm-router')
})

test('publishing follows the switches, not whether the gateway has started yet', () => {
  // Activation republishes before sidecar.start() resolves. The decision comes
  // from the switches alone (`globalPublishFlags`), never from `sidecar.running`:
  // reading `running` there made a fresh worker delete the blocks it was about
  // to rewrite, and left them deleted when the start failed, so a Codex session
  // that resumes by provider name then reported modelProviderNotConfigured.
  assert.deepEqual(globalPublishFlags(config, { enabled: true, routeOutsideOrca: true }), {
    codex: true,
    opencode: true,
    others: false
  })
  assert.deepEqual(globalPublishFlags(config, { enabled: true, routeOutsideOrca: false }), {
    codex: false,
    opencode: false,
    others: false
  })
  assert.deepEqual(globalPublishFlags(config, { enabled: false, routeOutsideOrca: true }), {
    codex: false,
    opencode: false,
    others: false
  })
})

test('an Agents-tab toggle decides the Codex publish without touching the sidecar', () => {
  const state = { enabled: true, routeOutsideOrca: false }
  const codexOff = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'codex', name: 'Codex', enabled: false, scope: 'system-default' }]
  })
  assert.deepEqual(globalPublishFlags(codexOff, state), { codex: false, opencode: false, others: false })

  const codexOn = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'codex', name: 'Codex', enabled: true, scope: 'system-default' }]
  })
  assert.deepEqual(globalPublishFlags(codexOn, state), { codex: true, opencode: false, others: false })

  const otherAgentOn = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'gemini', name: 'Gemini', enabled: true, scope: 'system-default' }]
  })
  assert.deepEqual(globalPublishFlags(otherAgentOn, state), { codex: false, opencode: false, others: true })
})

test('applyGlobalAgentConfig publishes both global configs and restore undoes both', async () => {
  mkdirSync(process.env.CODEX_HOME, { recursive: true })
  mkdirSync(opencodeDir, { recursive: true })
  const original = {
    $schema: 'https://opencode.ai/config.json',
    mcp: { servers: { docs: { type: 'remote', url: 'https://example.com/mcp' } } },
    provider: {}
  }
  writeFileSync(opencodeFile, `${JSON.stringify(original, null, 2)}\n`)
  const originalCodex = 'model = "gpt-5.5"\n\n[projects."/tmp/x"]\ntrust_level = "trusted"\n'
  writeFileSync(codexFile, originalCodex)

  const { orca, store } = storageHarness()
  assert.equal(await applyGlobalAgentConfig(orca, config), true)
  assert.match(readFileSync(codexFile, 'utf8'), /# BEGIN Orca LLM Router managed profile/)
  assert.match(readFileSync(codexFile, 'utf8'), /\[model_providers\.orca-router\]/)
  const written = JSON.parse(readFileSync(opencodeFile, 'utf8'))
  assert.ok(written.provider['orca-router'])
  assert.ok(written.providers['orca-router'])
  assert.equal(written.providers['orca-router'].settings.baseURL, 'http://127.0.0.1:18080/v1')
  assert.deepEqual(written.mcp, original.mcp)
  assert.ok(store.has('router.codexConfigBackup'))
  assert.equal(readFileSync(`${codexFile}.orca-backup`, 'utf8'), originalCodex)

  await restoreGlobalAgentConfig(orca)
  assert.doesNotMatch(readFileSync(codexFile, 'utf8'), /orca-router/)
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "gpt-5\.5"$/m)
  assert.deepEqual(JSON.parse(readFileSync(opencodeFile, 'utf8')), original)
  assert.equal(existsSync(`${opencodeFile}.orca-backup`), false)
  assert.equal(existsSync(`${codexFile}.orca-backup`), false)
  assert.equal(store.has('router.codexConfigBackup'), false)
})

test('restoreGlobalAgentConfig is a no-op when nothing was installed', async () => {
  const { orca } = storageHarness()
  writeFileSync(codexFile, 'model = "gpt-5.5"\n')
  const before = readFileSync(codexFile, 'utf8')
  await restoreGlobalAgentConfig(orca)
  assert.equal(readFileSync(codexFile, 'utf8'), before)
})

test('the OpenCode Agents tab toggle opts in without the outside-Orca setting', () => {
  const enabled = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'opencode', enabled: true, name: 'opencode' }]
  })
  const disabled = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'opencode', enabled: false, name: 'opencode' }]
  })
  assert.equal(openCodeProfileRouted(enabled), true)
  assert.equal(openCodeProfileRouted(disabled), false)
})

test('a fresh install does not route Codex or OpenCode globally', () => {
  const fresh = normalizeConfig(structuredClone(DEFAULT_CONFIG))
  assert.equal(codexProfileRouted(fresh), false)
  assert.equal(openCodeProfileRouted(fresh), false)
})

test('a launch-only profile does not publish a global config', () => {
  const launchOnly = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'codex', enabled: true, scope: 'router-only', name: 'Codex' }]
  })
  const global = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'codex', enabled: true, scope: 'system-default', name: 'Codex' }]
  })
  assert.equal(codexProfileRouted(launchOnly), false)
  assert.equal(codexProfileRouted(global), true)
})

test('Claude publishes globally only when its Write-global-config switch is on', () => {
  const state = { enabled: true, routeOutsideOrca: false }
  const legacy = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'claude', name: 'Claude', enabled: true }]
  })
  const launchOnly = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'claude', name: 'Claude', enabled: true, scope: 'router-only' }]
  })
  const optedIn = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'claude', name: 'Claude', enabled: true, scope: 'system-default' }]
  })
  assert.deepEqual(globalPublishFlags(legacy, state), { codex: false, opencode: false, others: false })
  assert.deepEqual(globalPublishFlags(launchOnly, state), { codex: false, opencode: false, others: false })
  assert.deepEqual(globalPublishFlags(optedIn, state), { codex: false, opencode: false, others: true })
})

test('the Codex Agents tab toggle also opts in to the global catalog', () => {
  const enabled = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'codex', enabled: true, name: 'Codex' }]
  })
  const disabled = normalizeConfig({
    ...structuredClone(config),
    agentProfiles: [{ agent: 'codex', enabled: false, name: 'Codex' }]
  })
  assert.equal(codexProfileRouted(enabled), true)
  assert.equal(codexProfileRouted(disabled), false)
})

test('apply/restore can target OpenCode alone and leave Codex untouched', async () => {
  mkdirSync(process.env.CODEX_HOME, { recursive: true })
  mkdirSync(opencodeDir, { recursive: true })
  const originalCodex = 'model = "gpt-5.5"\n'
  writeFileSync(codexFile, originalCodex)
  writeFileSync(opencodeFile, `${JSON.stringify({ $schema: 'https://opencode.ai/config.json', provider: {} }, null, 2)}\n`)

  const { orca } = storageHarness()
  assert.equal(await applyGlobalAgentConfig(orca, config, { codex: false, opencode: true }), true)
  assert.equal(readFileSync(codexFile, 'utf8'), originalCodex)
  assert.ok(JSON.parse(readFileSync(opencodeFile, 'utf8')).provider['orca-router'])

  await restoreGlobalAgentConfig(orca, { codex: false, opencode: true })
  assert.equal(JSON.parse(readFileSync(opencodeFile, 'utf8')).provider['orca-router'], undefined)
  assert.equal(readFileSync(codexFile, 'utf8'), originalCodex)
})

// The Agents tab publishes the router's whole model list to Codex's catalog and
// OpenCode's provider config. Saving a provider's model list in the Providers
// tab re-applies both, so adding or removing a model immediately shows up in
// the agents' pickers instead of waiting for the next launch.
test('re-applying after a provider model change refreshes both agent catalogs', async () => {
  mkdirSync(process.env.CODEX_HOME, { recursive: true })
  mkdirSync(opencodeDir, { recursive: true })
  writeFileSync(codexFile, '')
  writeFileSync(opencodeFile, `${JSON.stringify({ $schema: 'https://opencode.ai/config.json', provider: {} }, null, 2)}\n`)

  const catalogPath = join(process.env.TMPDIR, 'orca-llm-router', 'codex-models.json')
  const configWith = (ids) => normalizeConfig({
    ...structuredClone(DEFAULT_CONFIG),
    providers: [{ name: 'demo', baseUrl: 'https://api.example.com', models: ids.map((id) => ({ id })), keys: [] }]
  })
  const { orca } = storageHarness()

  await applyGlobalAgentConfig(orca, configWith(['one']))
  assert.deepEqual(JSON.parse(readFileSync(catalogPath, 'utf8')).models.map((item) => item.slug), ['demo/one'])
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(opencodeFile, 'utf8')).provider['orca-router'].models), ['demo/one'])
  // The Codex config names no model yet, so the router seeds the first one.
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "demo\/one"$/m)

  await applyGlobalAgentConfig(orca, configWith(['one', 'two']))
  assert.deepEqual(JSON.parse(readFileSync(catalogPath, 'utf8')).models.map((item) => item.slug), ['demo/one', 'demo/two'])
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(opencodeFile, 'utf8')).provider['orca-router'].models), ['demo/one', 'demo/two'])
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "demo\/one"$/m)

  await applyGlobalAgentConfig(orca, configWith(['two']))
  assert.deepEqual(JSON.parse(readFileSync(catalogPath, 'utf8')).models.map((item) => item.slug), ['demo/two'])
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(opencodeFile, 'utf8')).provider['orca-router'].models), ['demo/two'])
  // The model the router seeded is gone from the provider: repair it instead
  // of leaving config.toml pointing at a model that no longer routes.
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "demo\/two"$/m)
})

test('a model the Codex picker writes survives the next global sync', async () => {
  mkdirSync(process.env.CODEX_HOME, { recursive: true })
  mkdirSync(opencodeDir, { recursive: true })
  writeFileSync(codexFile, '')

  const configWith = (ids) => normalizeConfig({
    ...structuredClone(DEFAULT_CONFIG),
    providers: [{ name: 'demo', baseUrl: 'https://api.example.com', models: ids.map((id) => ({ id })), keys: [] }]
  })
  const { orca } = storageHarness()

  await applyGlobalAgentConfig(orca, configWith(['one', 'two']))
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "demo\/one"$/m)
  // Codex TUI writes the model it was asked for back to config.toml; the
  // plugin's own switch and provider writes must not reset it to demo/one.
  writeFileSync(codexFile, readFileSync(codexFile, 'utf8').replace('model = "demo/one"', 'model = "demo/two"'))
  await applyGlobalAgentConfig(orca, configWith(['one', 'two']))
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "demo\/two"$/m)
  assert.match(readFileSync(codexFile, 'utf8'), /^model_provider = "orca-router"$/m)

  await restoreGlobalAgentConfig(orca)
  assert.doesNotMatch(readFileSync(codexFile, 'utf8'), /orca-router/)
})

test('a codex model the last catalog offered is repaired after the provider drops it', async () => {
  mkdirSync(process.env.CODEX_HOME, { recursive: true })
  mkdirSync(opencodeDir, { recursive: true })
  writeFileSync(codexFile, '')

  const configWith = (ids) => normalizeConfig({
    ...structuredClone(DEFAULT_CONFIG),
    providers: [{ name: 'demo', baseUrl: 'https://api.example.com', models: ids.map((id) => ({ id })), keys: [] }]
  })
  const { orca, store } = storageHarness()

  await applyGlobalAgentConfig(orca, configWith(['one']))
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "demo\/one"$/m)
  // First sync after an upgrade: the stored record predates the `published`
  // history, so only the catalog on disk still knows demo/one was the router's.
  const record = store.get('router.codexConfigBackup')
  delete record.published
  delete record.applied
  await applyGlobalAgentConfig(orca, configWith(['two']))
  assert.match(readFileSync(codexFile, 'utf8'), /^model = "demo\/two"$/m)
})

test('enabling OpenCode publish creates its global config when none exists yet', async () => {
  rmSync(opencodeDir, { recursive: true, force: true })
  const { orca } = storageHarness()
  const fresh = normalizeConfig({
    ...structuredClone(DEFAULT_CONFIG),
    providers: [{ name: 'demo', baseUrl: 'https://api.example.com', models: [{ id: 'model' }], keys: [] }]
  })
  assert.equal(await applyGlobalAgentConfig(orca, fresh, { codex: false, opencode: true }), true)
  const written = JSON.parse(readFileSync(opencodeFile, 'utf8'))
  assert.deepEqual(Object.keys(written.provider['orca-router'].models), ['demo/model'])
  await restoreGlobalAgentConfig(orca, { codex: false, opencode: true })
  assert.equal(existsSync(opencodeFile), false)
})

test('turning the gateway off also withdraws the per-agent global writes', () => {
  const geminiConfig = normalizeConfig({
    ...config,
    agentProfiles: [{ agent: 'gemini', name: 'Gemini CLI', model: '', enabled: true, scope: 'system-default' }]
  })
  const on = globalPublishFlags(geminiConfig, { enabled: true, routeOutsideOrca: false })
  assert.equal(on.codex, false)
  assert.equal(on.opencode, false)
  assert.equal(on.others, true)
  const off = globalPublishFlags(geminiConfig, { enabled: false, routeOutsideOrca: false })
  assert.equal(off.others, false, 'turning the gateway off leaves no other-agent global write active')
  assert.equal(on.others !== off.others, true, 'the settings refresh detects the switch')
})

test('normalizeUsageFetchInput keeps an existing connector method when the payload omits one', () => {
  const meters = [{ id: 'balance', kind: 'balance', label: 'Balance', remaining: '$.available', unit: '$.currency' }]
  const previous = {
    enabled: true,
    connectors: [{ id: 'oceantoken', type: 'http-json', endpoint: 'https://api.oceantoken.ai/oceantoken/billing/summary', method: 'POST', auth: 'provider-api-key', mapping: { meters } }]
  }
  const saved = normalizeUsageFetchInput(
    { enabled: true, connectors: [{ id: 'oceantoken', endpoint: 'https://api.oceantoken.ai/oceantoken/billing/summary', auth: 'provider-api-key', mapping: { meters } }] },
    previous
  )
  assert.equal(saved.connectors[0].method, 'POST', 'the prior POST method is preserved')
  const explicit = normalizeUsageFetchInput(
    { enabled: true, connectors: [{ id: 'oceantoken', endpoint: 'https://api.oceantoken.ai/oceantoken/billing/summary', method: 'POST', mapping: { meters } }] },
    previous
  )
  assert.equal(explicit.connectors[0].method, 'POST', 'an explicit method wins')
  const fresh = normalizeUsageFetchInput(
    { enabled: true, connectors: [{ id: 'custom', endpoint: 'https://usage.example.test/credits', mapping: { meters } }] }
  )
  assert.equal(fresh.connectors[0].method, 'GET', 'new connectors still default to GET')
})

test('an OpenCode config with comments is left untouched and the skipped write is reported once', async () => {
  mkdirSync(opencodeDir, { recursive: true })
  const jsonc = '{\n  // comments and trailing commas are valid JSONC\n  "provider": {},\n}\n'
  writeFileSync(opencodeFile, jsonc)
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.join(' ')) }
  try {
    const { orca } = storageHarness()
    await applyGlobalAgentConfig(orca, config, { codex: false, opencode: true })
    await applyGlobalAgentConfig(orca, config, { codex: false, opencode: true })
    await restoreGlobalAgentConfig(orca, { codex: false, opencode: true })
  } finally {
    console.warn = originalWarn
  }
  assert.equal(readFileSync(opencodeFile, 'utf8'), jsonc, 'comments are never stripped by a JSON round-trip')
  assert.equal(warnings.filter((line) => /comments or could not be parsed/.test(line)).length, 1)
  assert.equal(existsSync(`${opencodeFile}.orca-backup`), false, 'no backup is taken for a file we cannot write')
  rmSync(opencodeFile, { force: true })
})

test('an OpenCode config with trailing commas is parsed, merged, and restored byte for byte', async () => {
  mkdirSync(opencodeDir, { recursive: true })
  const original = '{\n  "$schema": "https://opencode.ai/config.json",\n  "provider": {},\n}\n'
  writeFileSync(opencodeFile, original)
  const { orca } = storageHarness()
  await applyGlobalAgentConfig(orca, config, { codex: false, opencode: true })
  const written = JSON.parse(readFileSync(opencodeFile, 'utf8'))
  assert.ok(written.provider['orca-router'])
  assert.deepEqual(Object.keys(written.provider['orca-router'].models), ['demo/demo/model'])
  await restoreGlobalAgentConfig(orca, { codex: false, opencode: true })
  assert.equal(readFileSync(opencodeFile, 'utf8'), original)
  rmSync(opencodeFile, { force: true })
})

test('OpenCode restore can remove the router from a trailing-comma JSONC file without a backup', async () => {
  mkdirSync(opencodeDir, { recursive: true })
  writeFileSync(opencodeFile, '{\n  "theme": "dark",\n  "provider": { "orca-router": { "models": {} } },\n}\n')
  const { orca } = storageHarness()
  await restoreGlobalAgentConfig(orca, { codex: false, opencode: true })
  const written = JSON.parse(readFileSync(opencodeFile, 'utf8'))
  assert.equal(written.theme, 'dark')
  assert.equal(written.provider['orca-router'], undefined)
  rmSync(opencodeFile, { force: true })
})
