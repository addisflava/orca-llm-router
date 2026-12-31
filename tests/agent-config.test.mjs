// Agents with file-based provider config get the router provider + fresh model
// list written on every config change, and their original files restored on
// opt-out. These tests use isolated HOME/XDG/TMP dirs via dynamic import.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sandbox = mkdtempSync(join(tmpdir(), 'orca-agent-config-'))
const previous = {
  HOME: process.env.HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  TMPDIR: process.env.TMPDIR
}
process.env.HOME = sandbox
process.env.XDG_CONFIG_HOME = join(sandbox, 'xdg')
process.env.TMPDIR = join(sandbox, 'tmp')
mkdirSync(process.env.TMPDIR, { recursive: true })

const { AGENT_CONFIG_TARGETS, AGENT_CONFIG_BACKUP_DIR, PI_AGENT_DIR, KILO_CONFIG_FILE, pruneOpenCodeModelState, restoreAgentConfigs, writeAgentConfigs, writePiLaunchConfig, writeKiloLaunchConfig } = await import('../worker/agent-config.mjs')
const { syntheticModelId } = await import('../worker/agent-catalog.mjs')

const ALL_AGENTS = ['codebuddy', 'gemini', 'qwen-code', 'aider', 'goose', 'continue', 'kimi', 'jcode', 'crush', 'droid', 'openclaw', 'omp', 'hermes', 'kilo', 'cline']

function installedDirs() {
  for (const path of [
    '.aider', '.codebuddy', '.gemini', '.qwen', '.continue', '.kimi', '.jcode',
    '.factory', '.openclaw', '.omp', '.hermes', '.cline', '.pi',
    '.local/share/kilo'
  ]) mkdirSync(join(sandbox, path), { recursive: true })
  for (const path of ['goose', 'crush', 'kilo']) mkdirSync(join(process.env.XDG_CONFIG_HOME, path), { recursive: true })
  writeFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'auto-commits: true\n')
}

test.after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(sandbox, { recursive: true, force: true })
})

test('writes provider + model list into agent config files and restores them', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  const geminiSettings = AGENT_CONFIG_TARGETS.gemini.settings
  const aider = AGENT_CONFIG_TARGETS.aider.yaml
  installedDirs()
  writeFileSync(geminiEnv, 'USER_SETTING=keep\n')
  writeFileSync(geminiSettings, JSON.stringify({ mcp: { servers: {} } }, null, 2))

  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one', 'demo/two'],
    agents: ALL_AGENTS
  })
  assert.ok(written.includes('gemini') && written.includes('aider') && written.includes('continue'))

  const envText = readFileSync(geminiEnv, 'utf8')
  assert.match(envText, /USER_SETTING=keep/)
  assert.match(envText, /GOOGLE_GEMINI_BASE_URL="http:\/\/127\.0\.0\.1:18080"/)
  assert.match(envText, /GEMINI_MODEL="demo\/one"/)
  const settings = JSON.parse(readFileSync(geminiSettings, 'utf8'))
  assert.deepEqual(settings.mcp, { servers: {} })
  assert.equal(settings.env.GOOGLE_GEMINI_BASE_URL, 'http://127.0.0.1:18080')

  const aiderText = readFileSync(aider, 'utf8')
  assert.match(aiderText, /auto-commits: true/)
  assert.match(aiderText, /openai-api-base: http:\/\/127\.0\.0\.1:18080/)
  assert.match(aiderText, /model: openai\/demo\/one/)

  const continueText = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.match(continueText, /name: demo\/two/)
  assert.match(continueText, /apiBase: http:\/\/127\.0\.0\.1:18080\/v1/)

  const kimi = readFileSync(AGENT_CONFIG_TARGETS.kimi.toml, 'utf8')
  assert.match(kimi, /\[providers\.orca-router\]/)
  assert.match(kimi, /base_url = "http:\/\/127\.0\.0\.1:18080\/v1"/)
  assert.match(kimi, /\[models\."demo\/two"\]/)

  const kilo = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.kilo.json, 'utf8'))
  assert.equal(kilo['openai-compatible'].baseUrl, 'http://127.0.0.1:18080/v1')
  assert.equal(kilo['openai-compatible'].model, 'demo/one')
  const cline = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.cline.state, 'utf8'))
  assert.equal(cline.openAiBaseUrl, 'http://127.0.0.1:18080')

  const crush = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.crush.json, 'utf8'))
  assert.deepEqual(crush.providers['orca-router'].models.map((m) => m.id), ['demo/one', 'demo/two'])
  const droid = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.droid.json, 'utf8'))
  assert.equal(droid.customModels.length, 2)
  const openclaw = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.openclaw.json, 'utf8'))
  assert.equal(openclaw.models.providers['orca-router'].models.length, 2)
  assert.equal(openclaw.agents.defaults.model.primary, 'orca-router/demo/one')
  const omp = readFileSync(AGENT_CONFIG_TARGETS.ompModels.yaml, 'utf8')
  assert.match(omp, /type: openai-models-list/)
  const hermes = readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8')
  assert.match(hermes, /name: orca-router/)
  assert.match(hermes, /"demo\/two": \{\}/)
  const jcode = readFileSync(AGENT_CONFIG_TARGETS.jcode.toml, 'utf8')
  assert.match(jcode, /\[providers\.orca-router\]/)

  // CodeBuddy's CustomModelsJSON feature reads a full models.json.
  const codebuddyModels = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.codebuddy.models, 'utf8'))
  assert.deepEqual(codebuddyModels.availableModels, ['demo/one', 'demo/two'])
  assert.equal(codebuddyModels.models[0].url, 'http://127.0.0.1:18080/v1')
  // Qwen Code's /model picker reads modelProviders.
  const qwen = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, 'utf8'))
  assert.deepEqual(qwen.modelProviders.openai.map((model) => model.id), ['demo/one', 'demo/two'])
  assert.equal(qwen.security.auth.selectedType, 'openai')
  assert.equal(qwen.model.name, 'demo/one')
  // Kilo's OpenCode-style provider block carries the full model list.
  const kiloGenerated = JSON.parse(readFileSync(KILO_CONFIG_FILE, 'utf8'))
  assert.deepEqual(Object.keys(kiloGenerated.provider['orca-router'].models), ['demo/one', 'demo/two'])
  const kiloUser = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.kiloConfig.json, 'utf8'))
  assert.ok(kiloUser.provider['orca-router'])

  restoreAgentConfigs()
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER_SETTING=keep\n')
  assert.deepEqual(JSON.parse(readFileSync(geminiSettings, 'utf8')), { mcp: { servers: {} } })
  assert.equal(readFileSync(aider, 'utf8'), 'auto-commits: true\n')
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.continue.yaml), false)
})

test('a changed model list refreshes the published config in place', () => {
  const aider = AGENT_CONFIG_TARGETS.aider.yaml
  installedDirs()
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/old'], agents: ['aider'] })
  assert.match(readFileSync(aider, 'utf8'), /model: openai\/demo\/old/)
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/new'], agents: ['aider'] })
  const text = readFileSync(aider, 'utf8')
  assert.doesNotMatch(text, /demo\/old/)
  assert.match(text, /model: openai\/demo\/new/)
  restoreAgentConfigs()
})

test('the Claude global write merges router env into ~/.claude/settings.json and restores it', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  const original = {
    hooks: { SessionStart: [{ hooks: [] }] },
    model: syntheticModelId('demo/one'),
    env: { KEEP_ME: '1' }
  }
  writeFileSync(settingsPath, JSON.stringify(original, null, 2))
  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one', 'demo/two'],
    agents: ['claude'],
    claudeEnv: {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080',
      ANTHROPIC_AUTH_TOKEN: 'orca-router',
      ANTHROPIC_MODEL: 'demo/one'
    }
  })
  assert.deepEqual(written, ['claude'])
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.deepEqual(settings.hooks, original.hooks, 'unrelated Claude settings are kept')
  assert.equal(settings.env.KEEP_ME, '1', 'existing env entries are kept')
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18080')
  assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, 'orca-router')
  assert.equal(settings.env.ANTHROPIC_MODEL, 'demo/one')
  assert.equal(settings.apiKeyHelper, '')
  // The gateway's synthetic id is not a model the gateway lists: keep the
  // user's choice as the real selector instead.
  assert.equal(settings.model, 'demo/one')
  restoreAgentConfigs()
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), original)
})

test('a stale gateway model id is dropped from Claude settings', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  writeFileSync(settingsPath, JSON.stringify({ model: syntheticModelId('demo/gone') }, null, 2))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one'],
    agents: ['claude'],
    claudeEnv: { ANTHROPIC_MODEL: 'demo/one' }
  })
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.equal('model' in settings, false)
  assert.equal(settings.env.ANTHROPIC_MODEL, 'demo/one')
  restoreAgentConfigs()
})

test('a router-converted real Claude selector is dropped when its model disappears', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  writeFileSync(settingsPath, JSON.stringify({ model: syntheticModelId('demo/one') }, null, 2))
  const sync = (modelIds) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds,
    agents: ['claude'],
    claudeEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_AUTH_TOKEN: 'orca-router' }
  })
  sync(['demo/one', 'demo/two'])
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).model, 'demo/one')
  sync(['demo/two'])
  const after = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.equal('model' in after, false, 'the stale real selector is dropped')
  restoreAgentConfigs()
})

test('switching Claude off keeps edits made to settings.json after the router wrote it', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', env: { KEEP_ME: '1' } }, null, 2))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one'],
    agents: ['claude'],
    claudeEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_MODEL: 'demo/one' }
  })
  // Claude Code edits its own file while the router is on.
  const edited = JSON.parse(readFileSync(settingsPath, 'utf8'))
  edited.theme = 'light'
  edited.hooks = { SessionStart: [] }
  edited.env.USER_KEY = 'x'
  writeFileSync(settingsPath, JSON.stringify(edited, null, 2))
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 'orca-router', modelIds: ['demo/one'], agents: [] })
  const after = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.equal(after.theme, 'light', 'a later theme edit is kept')
  assert.deepEqual(after.hooks, { SessionStart: [] }, 'a later hooks edit is kept')
  assert.equal(after.env.USER_KEY, 'x', 'a later env edit is kept')
  assert.equal(after.env.KEEP_ME, '1')
  assert.equal('ANTHROPIC_BASE_URL' in after.env, false, 'our env keys are removed')
  assert.equal('ANTHROPIC_MODEL' in after.env, false)
  assert.equal('apiKeyHelper' in after, false)
})

test('a later Claude sync drops env keys it no longer sets', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  writeFileSync(settingsPath, JSON.stringify({}, null, 2))
  const sync = (claudeEnv) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one', 'demo/two'],
    agents: ['claude'],
    claudeEnv
  })
  sync({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_MODEL: 'demo/one' })
  sync({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_MODEL: 'demo/two' })
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).env.ANTHROPIC_MODEL, 'demo/two')
  sync({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080' })
  const after = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.equal('ANTHROPIC_MODEL' in after.env, false, 'a dropped env key is reverted')
  assert.equal(after.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18080')
  restoreAgentConfigs()
})

test('a Claude settings file created by the router is removed again when empty', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  rmSync(settingsPath, { force: true })
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one'],
    agents: ['claude'],
    claudeEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080' }
  })
  assert.equal(existsSync(settingsPath), true)
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 'orca-router', modelIds: ['demo/one'], agents: [] })
  assert.equal(existsSync(settingsPath), false, 'nothing of ours is left behind')
})

test('only an enabled, installed agent gets a config file', () => {
  mkdirSync(join(sandbox, '.continue'), { recursive: true })
  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.deepEqual(written, ['continue'])
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.kimi.toml), false)
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.cline.secrets), false)
  restoreAgentConfigs()
})

test('an enabled agent whose config folder is absent is left alone', () => {
  rmSync(join(sandbox, '.gemini'), { recursive: true, force: true })
  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['gemini']
  })
  assert.deepEqual(written, [])
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.gemini.env), false)
})

test('switching one agent off restores only that agent', () => {
  installedDirs()
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  writeFileSync(geminiEnv, 'USER_SETTING=keep\n')
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['gemini', 'continue']
  })
  assert.match(readFileSync(geminiEnv, 'utf8'), /GEMINI_API_KEY/)
  const continueText = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.match(continueText, /orca-router|demo\/one/)

  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER_SETTING=keep\n')
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8'), /demo\/one/)
  restoreAgentConfigs()
})

test('a file deleted while routed is not lost when the agent is switched off', () => {
  installedDirs()
  const aider = AGENT_CONFIG_TARGETS.aider.yaml
  writeFileSync(aider, 'ORIGINAL=1\n')
  const call = (agents) => writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents })
  call(['aider'])
  rmSync(aider)
  call(['aider'])
  call([])
  assert.equal(readFileSync(aider, 'utf8'), 'ORIGINAL=1\n')
  // A second ordinary sync must not delete the restored original.
  call([])
  assert.equal(existsSync(aider), true)
  assert.equal(readFileSync(aider, 'utf8'), 'ORIGINAL=1\n')
  restoreAgentConfigs()
})

test('disabling a created config removes it after a model-list change', () => {
  mkdirSync(join(sandbox, '.continue'), { recursive: true })
  const file = AGENT_CONFIG_TARGETS.continue.yaml
  rmSync(file, { force: true })
  const call = (modelIds, agents) => writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds, agents })
  call(['demo/one'], ['continue'])
  assert.equal(existsSync(file), true)
  call(['demo/two'], ['continue'])
  call(['demo/two'], [])
  assert.equal(existsSync(file), false)
})

test('a created config rewritten by its agent is preserved on disable', () => {
  mkdirSync(join(sandbox, '.cline'), { recursive: true })
  const state = AGENT_CONFIG_TARGETS.cline.state
  rmSync(state, { force: true })
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: ['cline'] })
  writeFileSync(state, JSON.stringify({ userSetting: 'keep', actModeApiProvider: 'openai' }))
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(existsSync(state), true)
  assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), { userSetting: 'keep', actModeApiProvider: 'openai' })
})

test('restore never recreates the config folder of an uninstalled agent', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, Buffer.from(geminiEnv, 'utf8').toString('hex')), 'ORIGINAL=1\n')
  rmSync(join(sandbox, '.gemini'), { recursive: true, force: true })
  restoreAgentConfigs()
  assert.equal(existsSync(geminiEnv), false)
})

test('backups are private to the user', () => {
  installedDirs()
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.equal(statSync(AGENT_CONFIG_BACKUP_DIR).mode & 0o777, 0o700)
  for (const name of readdirSync(AGENT_CONFIG_BACKUP_DIR)) {
    if (/^[0-9a-f]+$/i.test(name)) {
      assert.equal(statSync(join(AGENT_CONFIG_BACKUP_DIR, name)).mode & 0o777, 0o600)
    }
  }
  restoreAgentConfigs()
})

test('a stray file in the backup folder is ignored', () => {
  const previousCwd = process.cwd()
  const cwd = join(sandbox, 'cwd')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, '.DS_Store'), 'junk')
  try {
    process.chdir(cwd)
    assert.doesNotThrow(() => restoreAgentConfigs())
    assert.deepEqual(readdirSync(cwd), [])
  } finally {
    process.chdir(previousCwd)
  }
})

test('inactive agents do not rewrite untouched files or replace symlinks', () => {
  const kimi = AGENT_CONFIG_TARGETS.kimi.toml
  mkdirSync(join(sandbox, '.kimi'), { recursive: true })
  writeFileSync(kimi, 'USER=one\n', { mode: 0o600 })
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(readFileSync(kimi, 'utf8'), 'USER=one\n')
  assert.equal(statSync(kimi).mode & 0o777, 0o600)

  const target = join(sandbox, 'real-hermes.env')
  writeFileSync(target, 'USER=one\n# BEGIN LLM Router for Orca agent provider\nOLD=1\n# END LLM Router for Orca agent provider\n', { mode: 0o600 })
  mkdirSync(join(sandbox, '.hermes'), { recursive: true })
  const link = AGENT_CONFIG_TARGETS.hermes.env
  symlinkSync(target, link)
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(lstatSync(link).isSymbolicLink(), true)
  assert.doesNotMatch(readFileSync(target, 'utf8'), /LLM Router for Orca/)
  assert.equal(statSync(target).mode & 0o777, 0o600)
})

test('legacy temp backups are migrated and restore the original file', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  mkdirSync(join(sandbox, '.gemini'), { recursive: true })
  writeFileSync(geminiEnv, 'USER=keep\n# BEGIN Orca LLM Router agent provider\nGEMINI_API_KEY="old"\n# END Orca LLM Router agent provider\n')
  const legacyDir = join(process.env.TMPDIR, 'orca-llm-router', 'agent-config-backups')
  mkdirSync(legacyDir, { recursive: true })
  writeFileSync(join(legacyDir, Buffer.from(geminiEnv, 'utf8').toString('hex')), 'USER=keep\n')
  restoreAgentConfigs()
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER=keep\n')
  assert.equal(existsSync(legacyDir), false, 'legacy backups are imported once')
  writeFileSync(geminiEnv, 'USER=edited\n')
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER=edited\n')
})

test('a legacy manifest entry with a backup restores the original', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  mkdirSync(join(sandbox, '.gemini'), { recursive: true })
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(geminiEnv, 'MANAGED=1\n')
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, Buffer.from(geminiEnv, 'utf8').toString('hex')), 'ORIGINAL=1\n')
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, 'created.json'), JSON.stringify([geminiEnv]))
  restoreAgentConfigs()
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'ORIGINAL=1\n')
})

test('backups live outside the OS temp folder', () => {
  installedDirs()
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.equal(AGENT_CONFIG_BACKUP_DIR.startsWith(process.env.TMPDIR), false)
  assert.equal(existsSync(AGENT_CONFIG_BACKUP_DIR), true)
  restoreAgentConfigs()
})

test('launch helpers generate Pi and Kilo files without a global opt-in', () => {
  rmSync(join(sandbox, '.pi'), { recursive: true, force: true })
  writePiLaunchConfig(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'] })
  writeKiloLaunchConfig(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'] })
  assert.ok(existsSync(join(PI_AGENT_DIR, 'models.json')))
  assert.ok(existsSync(KILO_CONFIG_FILE))
  assert.equal(existsSync(join(sandbox, '.pi')), false)
  restoreAgentConfigs()
})

test('Pi starts on the first model in modelOrder', () => {
  writePiLaunchConfig(
    { modelOrder: ['demo/two'] },
    { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one', 'demo/two'] }
  )
  const settings = JSON.parse(readFileSync(join(PI_AGENT_DIR, 'settings.json'), 'utf8'))
  assert.equal(settings.defaultModel, 'orca-router/demo/two')
  // An empty order keeps the first routable model.
  writePiLaunchConfig(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'] })
  assert.equal(
    JSON.parse(readFileSync(join(PI_AGENT_DIR, 'settings.json'), 'utf8')).defaultModel,
    'orca-router/demo/one'
  )
  restoreAgentConfigs()
})

test('agent model choices survive later syncs; only a router-published model is repaired', () => {
  installedDirs()
  const clinePath = AGENT_CONFIG_TARGETS.cline.state
  const openclawPath = AGENT_CONFIG_TARGETS.openclaw.json
  const kiloPath = AGENT_CONFIG_TARGETS.kilo.json
  writeFileSync(clinePath, JSON.stringify({ openAiModelId: 'gpt-4o', planModeOpenAiModelId: 'gpt-4o' }, null, 2))
  writeFileSync(openclawPath, JSON.stringify({
    agents: { defaults: { model: { primary: 'anthropic/claude', fallbacks: ['anthropic/backup'] } } }
  }, null, 2))
  writeFileSync(kiloPath, JSON.stringify({ 'openai-compatible': { model: 'gpt-4o' } }, null, 2))
  const sync = (modelIds) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds,
    agents: ['cline', 'openclaw', 'kilo']
  })
  sync(['demo/one', 'demo/two'])

  let cline = JSON.parse(readFileSync(clinePath, 'utf8'))
  assert.equal(cline.openAiModelId, 'demo/one')
  assert.equal(cline.planModeOpenAiModelId, 'demo/one')
  let openclaw = JSON.parse(readFileSync(openclawPath, 'utf8'))
  assert.equal(openclaw.agents.defaults.model.primary, 'orca-router/demo/one')
  assert.deepEqual(openclaw.agents.defaults.model.fallbacks, ['anthropic/backup'], 'other model fields are kept')
  assert.equal(JSON.parse(readFileSync(kiloPath, 'utf8'))['openai-compatible'].model, 'demo/one')

  // The agent's own picker switches act mode to another router model.
  cline.openAiModelId = 'demo/two'
  writeFileSync(clinePath, JSON.stringify(cline, null, 2))
  openclaw.agents.defaults.model.primary = 'orca-router/demo/two'
  writeFileSync(openclawPath, JSON.stringify(openclaw, null, 2))
  sync(['demo/one', 'demo/two'])
  cline = JSON.parse(readFileSync(clinePath, 'utf8'))
  assert.equal(cline.openAiModelId, 'demo/two', 'the person\'s pick is not reset to the first router model')
  assert.equal(JSON.parse(readFileSync(openclawPath, 'utf8')).agents.defaults.model.primary, 'orca-router/demo/two')

  // A foreign model is left alone; a router-published model that disappeared is repaired.
  cline.openAiModelId = 'gpt-4o'
  writeFileSync(clinePath, JSON.stringify(cline, null, 2))
  sync(['demo/three'])
  cline = JSON.parse(readFileSync(clinePath, 'utf8'))
  assert.equal(cline.openAiModelId, 'gpt-4o', 'a foreign model is not replaced')
  assert.equal(cline.planModeOpenAiModelId, 'demo/three', 'a stale router model is repaired')
  assert.equal(JSON.parse(readFileSync(openclawPath, 'utf8')).agents.defaults.model.primary, 'orca-router/demo/three')
  assert.equal(JSON.parse(readFileSync(kiloPath, 'utf8'))['openai-compatible'].model, 'demo/three')

  // Once the person switches Cline's act provider away, later syncs leave it alone.
  cline.actModeApiProvider = 'anthropic'
  writeFileSync(clinePath, JSON.stringify(cline, null, 2))
  sync(['demo/four'])
  cline = JSON.parse(readFileSync(clinePath, 'utf8'))
  assert.equal(cline.actModeApiProvider, 'anthropic')
  assert.equal(cline.planModeApiProvider, 'openai')
  assert.equal(cline.planModeOpenAiModelId, 'demo/four')
  restoreAgentConfigs()
})

test('Gemini and Qwen env overrides step aside when the person selects a model', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.gemini.settings, JSON.stringify({}, null, 2))
  writeFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, JSON.stringify({}, null, 2))
  const sync = (modelIds) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds,
    agents: ['gemini', 'qwen-code']
  })
  sync(['demo/one', 'demo/two'])
  let gemini = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.gemini.settings, 'utf8'))
  assert.equal(gemini.env.GEMINI_MODEL, 'demo/one')
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.gemini.env, 'utf8'), /GEMINI_MODEL="demo\/one"/)
  let qwen = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, 'utf8'))
  assert.equal(qwen.model.name, 'demo/one')
  assert.equal(qwen.env.OPENAI_MODEL, 'demo/one')

  // The agent's picker persists a model; our env override must not outrank it.
  gemini.model = { name: 'demo/two' }
  writeFileSync(AGENT_CONFIG_TARGETS.gemini.settings, JSON.stringify(gemini, null, 2))
  qwen.model = { name: 'demo/two' }
  writeFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, JSON.stringify(qwen, null, 2))
  sync(['demo/one', 'demo/two'])
  gemini = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.gemini.settings, 'utf8'))
  assert.equal(gemini.model.name, 'demo/two')
  assert.equal('GEMINI_MODEL' in gemini.env, false, 'our env override is dropped')
  assert.doesNotMatch(readFileSync(AGENT_CONFIG_TARGETS.gemini.env, 'utf8'), /GEMINI_MODEL/)
  qwen = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, 'utf8'))
  assert.equal(qwen.model.name, 'demo/two')
  assert.equal('OPENAI_MODEL' in qwen.env, false, 'our env override is dropped')
  assert.doesNotMatch(readFileSync(AGENT_CONFIG_TARGETS['qwen-code'].env, 'utf8'), /OPENAI_MODEL/)

  // Removing the model the person picked repairs it instead of leaving a dead id.
  sync(['demo/three'])
  gemini = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.gemini.settings, 'utf8'))
  assert.equal(gemini.env.GEMINI_MODEL, 'demo/three')
  qwen = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, 'utf8'))
  assert.equal(qwen.model.name, 'demo/three')
  restoreAgentConfigs()
})

test('a legacy Gemini/Qwen env override is removed when the persisted model already wins', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.gemini.settings, JSON.stringify({
    model: { name: 'demo/one' },
    env: { GEMINI_MODEL: 'demo/old' }
  }, null, 2))
  writeFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, JSON.stringify({
    model: { name: 'demo/one' },
    env: { OPENAI_MODEL: 'demo/old' }
  }, null, 2))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one', 'demo/two'],
    agents: ['gemini', 'qwen-code']
  })
  const gemini = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.gemini.settings, 'utf8'))
  assert.equal(gemini.model.name, 'demo/one')
  assert.equal('GEMINI_MODEL' in gemini.env, false)
  const qwen = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, 'utf8'))
  assert.equal(qwen.model.name, 'demo/one')
  assert.equal('OPENAI_MODEL' in qwen.env, false)
  restoreAgentConfigs()
})

test('YAML agents keep their picked model, preserve sibling keys, and repair only router models', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'auto-commits: true\nmodel: openai/old\n')
  writeFileSync(AGENT_CONFIG_TARGETS.goose.yaml, 'GOOSE_PROVIDER: anthropic\nGOOSE_MODEL: claude-sonnet\n')
  writeFileSync(AGENT_CONFIG_TARGETS.ompModels.yaml, 'providers:\n  mine:\n    baseUrl: https://example.com\n')
  writeFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, 'modelRoles:\n  smol: anthropic/haiku\n  default: anthropic/claude\n')
  writeFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'model:\n  default: claude-sonnet\n  provider: anthropic\ncustom_providers:\n  - name: mine\n    base_url: https://example.com/v1\n')
  const agents = ['aider', 'goose', 'omp', 'hermes']
  const sync = (modelIds) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds,
    agents
  })
  sync(['demo/one', 'demo/two'])

  const aider = readFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'utf8')
  assert.equal((aider.match(/^model:/gm) || []).length, 1, 'no duplicate top-level model keys')
  assert.match(aider, /model: openai\/demo\/one/)
  assert.match(aider, /auto-commits: true/)
  const goose = readFileSync(AGENT_CONFIG_TARGETS.goose.yaml, 'utf8')
  assert.match(goose, /GOOSE_PROVIDER: openai/)
  assert.match(goose, /GOOSE_MODEL: demo\/one/)
  assert.doesNotMatch(goose, /GOOSE_DEFAULT_MODEL/)
  const omp = readFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, 'utf8')
  assert.match(omp, /smol: anthropic\/haiku/, 'other OMP roles are kept')
  assert.match(omp, /default: orca-router\/demo\/one/)
  assert.equal((omp.match(/^modelRoles:/gm) || []).length, 1)
  const ompModels = readFileSync(AGENT_CONFIG_TARGETS.ompModels.yaml, 'utf8')
  assert.match(ompModels, /mine:/)
  assert.match(ompModels, /orca-router:/)
  assert.equal((ompModels.match(/^providers:/gm) || []).length, 1)
  const hermes = readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8')
  assert.match(hermes, /default: demo\/one/)
  assert.match(hermes, /provider: orca-router/)
  assert.match(hermes, /- name: mine/)
  assert.match(hermes, /- name: orca-router/)

  // Everyone picks the second router model.
  writeFileSync(AGENT_CONFIG_TARGETS.aider.yaml, aider.replace('model: openai/demo/one', 'model: openai/demo/two'))
  writeFileSync(AGENT_CONFIG_TARGETS.goose.yaml, goose.replace('GOOSE_MODEL: demo/one', 'GOOSE_MODEL: demo/two'))
  writeFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, omp.replace('orca-router/demo/one', 'orca-router/demo/two'))
  const nextHermes = hermes.replace('default: demo/one', 'default: demo/two')
  writeFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, nextHermes)
  sync(['demo/one', 'demo/two'])
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'utf8'), /model: openai\/demo\/two/)
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.goose.yaml, 'utf8'), /GOOSE_MODEL: demo\/two/)
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, 'utf8'), /default: orca-router\/demo\/two/)
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8'), /default: demo\/two/)

  // The picked models were router-published; dropping them repairs the selection.
  sync(['demo/three'])
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'utf8'), /model: openai\/demo\/three/)
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.goose.yaml, 'utf8'), /GOOSE_MODEL: demo\/three/)
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, 'utf8'), /default: orca-router\/demo\/three/)
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8'), /default: demo\/three/)
  restoreAgentConfigs()
})

test('Continue and Droid keep user entries while the OpenCode state drops dead router models', () => {
  installedDirs()
  mkdirSync(join(sandbox, '.local/state/opencode'), { recursive: true })
  writeFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'models:\n  - name: mine\n    provider: openai\n    model: gpt-4o\n    roles:\n      - chat\n      - edit\n')
  writeFileSync(AGENT_CONFIG_TARGETS.droid.json, JSON.stringify({
    customModels: [{ model: 'mine', id: 'custom:mine', index: 0, baseUrl: 'https://example.com/v1' }]
  }, null, 2))
  const statePath = join(sandbox, '.local/state/opencode/model.json')
  writeFileSync(statePath, JSON.stringify({
    recent: [
      { providerID: 'orca-router', modelID: 'demo/old' },
      { providerID: 'orca-router', modelID: 'demo/one' },
      { providerID: 'other', modelID: 'x' }
    ],
    favorite: [{ providerID: 'orca-router', modelID: 'demo/old' }],
    variant: { 'orca-router/demo/old': 'high', 'orca-router/demo/one': 'default', 'other/x': 'low' },
    speed: { 'orca-router/demo/old': 'fast', 'orca-router/demo/one': 'fast', 'other/x': 'fast' }
  }))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue', 'droid']
  })
  const cont = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.match(cont, /name: mine/)
  assert.match(cont, /name: demo\/one/)
  assert.match(cont, /roles:\n      - chat\n      - edit/, 'nested lists stay inside the user entry')
  assert.equal((cont.match(/^models:/gm) || []).length, 1)
  // A gateway port change replaces the router entries instead of leaving the
  // old endpoint behind as a second "user" entry.
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18081',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue', 'droid']
  })
  const moved = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.match(moved, /name: mine/)
  assert.match(moved, /127\.0\.0\.1:18081\/v1/)
  assert.doesNotMatch(moved, /127\.0\.0\.1:18080/)

  const droid = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.droid.json, 'utf8'))
  assert.deepEqual(droid.customModels.map((item) => item.model), ['mine', 'demo/one'])
  const untouched = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(untouched.recent.length, 3, 'writeAgentConfigs alone does not touch OpenCode state')
  pruneOpenCodeModelState(['demo/one'])
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.deepEqual(state.recent.map((item) => `${item.providerID}/${item.modelID}`), ['orca-router/demo/one', 'other/x'])
  assert.deepEqual(state.favorite, [])
  assert.equal('orca-router/demo/old' in state.variant, false)
  assert.equal('orca-router/demo/one' in state.variant, true)
  assert.equal('other/x' in state.variant, true)
  assert.equal('orca-router/demo/old' in state.speed, false)
  assert.equal('orca-router/demo/one' in state.speed, true)
  assert.equal('other/x' in state.speed, true)
  pruneOpenCodeModelState([])
  const pruned = JSON.parse(readFileSync(statePath, 'utf8'))
  assert.equal(pruned.recent.some((item) => item.providerID === 'orca-router'), false)
  assert.equal('orca-router/demo/one' in pruned.variant, false)
  assert.equal(pruned.recent.some((item) => item.providerID === 'other'), true)
  restoreAgentConfigs()
})

test('JCode writes its default under [provider] and keeps unrelated provider tables', () => {
  installedDirs()
  const path = AGENT_CONFIG_TARGETS.jcode.toml
  writeFileSync(path, '[provider]\ndefault_provider = "magpie"\ndefault_model = "old"\n\n[providers.magpie]\ntype = "openai-compatible"\n')
  const sync = (modelIds) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds,
    agents: ['jcode']
  })
  sync(['demo/one', 'demo/two'])
  let text = readFileSync(path, 'utf8')
  assert.match(text, /\[provider\]\ndefault_provider = "orca-router"\ndefault_model = "demo\/one"/)
  assert.match(text, /\[providers\.magpie\]/)
  assert.match(text, /\[providers\.orca-router\]/)
  assert.doesNotMatch(text, /\[providers\.orca-router\][^[]*default_model/)
  writeFileSync(path, `${text}\n[[items]]\nname = "keep"\n`)
  sync(['demo/one', 'demo/two'])
  assert.match(readFileSync(path, 'utf8'), /\[\[items\]\]\nname = "keep"/)

  writeFileSync(path, text.replace('default_model = "demo/one"', 'default_model = "demo/two"'))
  sync(['demo/one', 'demo/two'])
  assert.match(readFileSync(path, 'utf8'), /default_model = "demo\/two"/)
  sync(['demo/three'])
  assert.match(readFileSync(path, 'utf8'), /default_model = "demo\/three"/)

  // A provider the person switched away from is not forced back during repair.
  writeFileSync(path, readFileSync(path, 'utf8').replace('default_provider = "orca-router"', 'default_provider = "magpie"'))
  sync(['demo/four'])
  text = readFileSync(path, 'utf8')
  assert.match(text, /default_provider = "magpie"/)
  assert.match(text, /default_model = "demo\/three"/)
  restoreAgentConfigs()
})

test('Continue removes its own entry without orphaning a nested list', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'models:\n  - name: router-model\n    apiBase: http://127.0.0.1:18080/v1\n    roles:\n      - chat\n      - edit\n')
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  const text = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.doesNotMatch(text, /roles:|      - chat/)
  assert.match(text, /name: demo\/one/)
  assert.equal((text.match(/^models:/gm) || []).length, 1)
  restoreAgentConfigs()
})

test('OMP updates modelRoles.default without touching a nested default key', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, 'modelRoles:\n  default: anthropic/claude\n  group:\n    default: nested-value\n')
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['omp']
  })
  const text = readFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, 'utf8')
  assert.match(text, /default: orca-router\/demo\/one/)
  assert.match(text, /group:\n    default: nested-value/)
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/two'],
    agents: ['omp']
  })
  const moved = readFileSync(AGENT_CONFIG_TARGETS.ompConfig.yaml, 'utf8')
  assert.match(moved, /default: orca-router\/demo\/two/)
  assert.match(moved, /group:\n    default: nested-value/)
  restoreAgentConfigs()
})

test('a column-0 YAML list is merged without mixing indentation', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'models:\n- name: mine\n  apiBase: https://example.com\n')
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  const text = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.match(text, /^- name: demo\/one/m)
  assert.match(text, /^- name: mine/m)
  assert.equal((text.match(/^models:/gm) || []).length, 1)
  restoreAgentConfigs()
})

test('a quoted router model with a trailing comment is still recognized', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'auto-commits: true\n')
  const sync = (modelIds) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds,
    agents: ['aider']
  })
  sync(['demo/one'])
  writeFileSync(
    AGENT_CONFIG_TARGETS.aider.yaml,
    readFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'utf8').replace('model: openai/demo/one', 'model: "openai/demo/one" # mine')
  )
  sync(['demo/two'])
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'utf8'), /model: openai\/demo\/two/)
  restoreAgentConfigs()
})

test('Hermes replaces its provider entry even when the name has a trailing comment', () => {
  installedDirs()
  const sync = (modelIds) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds,
    agents: ['hermes']
  })
  sync(['demo/one'])
  writeFileSync(
    AGENT_CONFIG_TARGETS.hermes.yaml,
    readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8').replace('- name: orca-router', '- name: orca-router # ours')
  )
  sync(['demo/two'])
  const text = readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8')
  assert.equal((text.match(/- name: orca-router/g) || []).length, 1)
  assert.match(text, /"demo\/two": \{\}/)
  restoreAgentConfigs()
})

test('a corrupt model state file fails safe instead of taking over a foreign model', () => {
  installedDirs()
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, 'agent-model-state.json'), '{broken')
  const clinePath = AGENT_CONFIG_TARGETS.cline.state
  writeFileSync(clinePath, JSON.stringify({ openAiModelId: 'gpt-4o', planModeOpenAiModelId: 'gpt-4o' }, null, 2))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['cline']
  })
  const cline = JSON.parse(readFileSync(clinePath, 'utf8'))
  assert.equal(cline.openAiModelId, 'gpt-4o')
  assert.equal(cline.planModeOpenAiModelId, 'gpt-4o')
  restoreAgentConfigs()
})

test('the corrupt-state guard survives a sync that cannot read an agent config', () => {
  installedDirs()
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, 'agent-model-state.json'), '{broken')
  const clinePath = AGENT_CONFIG_TARGETS.cline.state
  writeFileSync(clinePath, '{broken')
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['cline']
  })
  writeFileSync(clinePath, JSON.stringify({ openAiModelId: 'gpt-4o', planModeOpenAiModelId: 'gpt-4o' }, null, 2))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['cline']
  })
  const cline = JSON.parse(readFileSync(clinePath, 'utf8'))
  assert.equal(cline.openAiModelId, 'gpt-4o')
  assert.equal(cline.planModeOpenAiModelId, 'gpt-4o')
  restoreAgentConfigs()
})

test('an unreadable agent config does not erase its published model history', () => {
  installedDirs()
  const clinePath = AGENT_CONFIG_TARGETS.cline.state
  writeFileSync(clinePath, JSON.stringify({ openAiModelId: 'gpt-4o', planModeOpenAiModelId: 'gpt-4o' }, null, 2))
  const sync = () => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['cline']
  })
  sync()
  const statePath = join(AGENT_CONFIG_BACKUP_DIR, 'agent-model-state.json')
  assert.ok(JSON.parse(readFileSync(statePath, 'utf8')).cline)

  writeFileSync(clinePath, '{broken')
  sync()
  assert.ok(JSON.parse(readFileSync(statePath, 'utf8')).cline, 'history survives a broken config read')
  restoreAgentConfigs()
})

test('a foreign model chosen after takeover does not get the router provider forced', () => {
  installedDirs()
  writeFileSync(AGENT_CONFIG_TARGETS.goose.yaml, 'GOOSE_PROVIDER: anthropic\nGOOSE_MODEL: claude-sonnet\n')
  writeFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'model:\n  default: claude-sonnet\n  provider: anthropic\n')
  const agents = ['goose', 'hermes']
  const sync = () => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents
  })
  sync()
  writeFileSync(AGENT_CONFIG_TARGETS.goose.yaml, 'GOOSE_MODEL: claude-sonnet\n')
  writeFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'model:\n  default: claude-sonnet\n')
  sync()
  assert.doesNotMatch(readFileSync(AGENT_CONFIG_TARGETS.goose.yaml, 'utf8'), /GOOSE_PROVIDER/)
  assert.doesNotMatch(readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8'), /provider:/)
  restoreAgentConfigs()
})
