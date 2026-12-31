// Orca LLM Router worker: owns the self-contained local gateway and wires it into Orca.
//
//   agent launch -> agent.launch.before hook rewrites env (ANTHROPIC_BASE_URL,
//                   OPENAI_BASE_URL, auth) and, for Claude Code, adds
//                   `--settings` so on-disk settings cannot override the local
//                   gateway at http://127.0.0.1:18080 (or the configured port).
//                   OpenCode gets a generated OPENCODE_CONFIG so its model
//                   picker lists the gateway's providers and models; Codex gets
//                   a generated model catalog plus per-launch `-c` provider
//                   overrides. Those per-launch overrides cover every agent Orca
//                   starts. The Codex/OpenCode toggles in the Agents tab (or the
//                   `routeOutsideOrca` setting) also publish the same provider
//                   and full model list to those tools' global configs, so plain
//                   terminal sessions see the same picker. Both catalogs are
//                   regenerated whenever a provider's model list is saved. Those
//                   writes are removed when the router stops, the plugin
//                   deactivates, or the relevant switch is turned off.
//   CLI -> sidecar (worker/sidecar.mjs) -> providers in the config, with
//                   conditional routing rules, rewrites, aliases, fallback
//                   chains, retries and per-provider credential pools.
//
// Config lives in storage 'router.config' (seeded from DEFAULT_CONFIG);
// API keys live in secrets:own under the key entries' secretKey names, never
// in storage or logs. Settings (port, host, timeouts, enabled) come from Orca
// Settings via settings:own and are cached so the launch hook never blocks on
// a host round-trip.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { gunzipSync, gzipSync } from 'node:zlib'
import {
  DEFAULT_CONFIG,
  CUSTOM_PROVIDER_TEMPLATES,
  MODELS_DEV_URL_ALIASES,
  allPresets,
  presetFor,
  presetRoutable,
  applyPresetUrls,
  createSidecar,
  convertLegacyConfig,
  convertClaudeCodeRouterConfig,
  convertOmniRouteConfig,
  mergeRouterConfigs,
  detectAndConvertConfig,
  detectLocalRouterConfigs,
  fetchProviderUsage,
  probeProviderUsage,
  resolveUsageFetch,
  normalizeConfig,
  extractModelLimits,
  normalizeModelLimits,
  buildAgentLaunchEnv,
  buildOpenCodeConfig,
  buildCodexModelCatalog,
  routerModelIds,
  routerModelState,
  routerModelEntriesView,
  mergeOpenCodeConfig,
  agentProfileFor,
  providerFromPreset,
  presetSupported,
  resolvedPreset,
  catalogModelsForPreset,
  catalogModeName,
  protocolsFromNpm,
  stripPresetUrls,
  isWebChatTransport,
  webchatCatalog,
  webchatConfigured,
  joinUpstreamUrl,
  normalizeBaseUrlInput
} from './sidecar.mjs'
import { normalizeVpnServer } from './proxy.mjs'
import { createPriceCatalog, priceEntriesFromModelsDev } from './pricing.mjs'
import {
  createFetchObserver,
  createFailureLogger,
  createStallProbe,
  describeActiveHandles,
  describeFetch
} from './diagnostics.mjs'
import {
  AUTH_PROVIDERS,
  startAuthBrowser,
  captureAuth,
  connectPageTarget,
  publicAuthSession,
  removeProfileSafely,
} from './webchat/auth.mjs'
import { DeepSeekWebTransport, normalizeCredential as normalizeDeepSeekCred } from './webchat/deepseek.mjs'
import { QwenWebTransport, normalizeCredential as normalizeQwenCred } from './webchat/qwen.mjs'
import { ORCA_AGENTS } from './orca-agents.mjs'
import { AGENT_CONFIG_AGENT_IDS, agentConfigInstalled, pruneOpenCodeModelState, restoreAgentConfigs, writeAgentConfigs, writeKiloLaunchConfig, writePiLaunchConfig, piLaunchInfo, KILO_CONFIG_FILE } from './agent-config.mjs'

const CONFIG_KEY = 'router.config'
// The models.dev catalog, kept the way OpenCode caches it: the whole api.json
// (each model with its `limit`, `cost` and per-model API) behind the preset
// list, base URLs, suggested models, context windows and pricing.
//
// api.json is ~7.5 MB of JSON and Orca caps one storage value at 256 KiB, so
// the catalog is gzipped, base64-encoded and split into parts. The manifest
// below is the commit point; the parts live under `router.modelsDevCatalog.
// <at>.<n>` so a write never overwrites the generation still being read.
const MODELS_DEV_CATALOG_KEY = 'router.modelsDevCatalog'
const MODELS_DEV_CATALOG_PART_PREFIX = 'router.modelsDevCatalog.'
const MODELS_DEV_CATALOG_VERSION = 2
// JSON quotes add 2 bytes; 240,000 leaves room under the 262,144-byte cap.
const MODELS_DEV_CATALOG_CHUNK_CHARS = 240_000

function modelsDevCatalogPartKey(at, index) {
  return `${MODELS_DEV_CATALOG_PART_PREFIX}${at}.${index}`
}

export function packModelsDevCatalog(catalog, at = Date.now()) {
  const packed = gzipSync(Buffer.from(JSON.stringify(catalog), 'utf8'), { level: 9 }).toString('base64')
  const parts = []
  for (let index = 0; index < packed.length; index += MODELS_DEV_CATALOG_CHUNK_CHARS) {
    parts.push(packed.slice(index, index + MODELS_DEV_CATALOG_CHUNK_CHARS))
  }
  return { manifest: { v: MODELS_DEV_CATALOG_VERSION, at, parts: parts.length, bytes: packed.length }, parts }
}

// Read the stored value: a v2 manifest with its parts, or a catalog cached by
// an older build (a gzipped compact catalog, or the plain `{ providers }` value
// from before gzip) upgraded to the models.dev shape.
export function unpackModelsDevCatalog(value, parts = []) {
  if (!value || typeof value !== 'object') return {}
  if (value.v === MODELS_DEV_CATALOG_VERSION) {
    if (!Array.isArray(parts) || parts.length !== value.parts) return {}
    try {
      const packed = parts.join('')
      if (typeof value.bytes === 'number' && packed.length !== value.bytes) return {}
      const data = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf8'))
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
    } catch {
      return {}
    }
  }
  if (value.providers && typeof value.providers === 'object') return upgradeCompactCatalog(value.providers)
  if (typeof value.packed === 'string') {
    try {
      return upgradeCompactCatalog(JSON.parse(gunzipSync(Buffer.from(value.packed, 'base64')).toString('utf8')))
    } catch {
      return {}
    }
  }
  return {}
}

const LEGACY_PROTOCOL_NPM = { anthropic: '@ai-sdk/anthropic', gemini: '@ai-sdk/google', openai: '@ai-sdk/openai' }

// The compact catalog an older build stored: model ids as an array plus
// separate `costs` and `modelApis` maps. Rebuild the models.dev shape from it
// so a preset keeps its URL, prices and per-model endpoints without waiting for
// the network (limits were not kept and arrive with the next sync).
export function upgradeCompactCatalog(compact) {
  const catalog = {}
  for (const [id, entry] of Object.entries(compact ?? {})) {
    if (!entry || typeof entry !== 'object') continue
    const models = {}
    for (const modelId of Array.isArray(entry.models) ? entry.models : []) {
      models[modelId] = { id: modelId }
    }
    for (const [modelId, cost] of Object.entries(entry.costs ?? {})) {
      const converted = modelsDevCostFromCompact(cost)
      if (!converted) continue
      models[modelId] = { id: modelId, ...(models[modelId] ?? {}), cost: converted }
    }
    for (const [modelId, info] of Object.entries(entry.modelApis ?? {})) {
      const npm = LEGACY_PROTOCOL_NPM[info?.protocol]
      if (!info?.api || !npm) continue
      models[modelId] = { id: modelId, ...(models[modelId] ?? {}), provider: { api: info.api, npm } }
    }
    const api = String(entry.api ?? '').trim().replace(/\/+$/, '')
    catalog[id] = {
      id,
      name: String(entry.name ?? id),
      ...(api ? { api } : {}),
      ...(entry.npm ? { npm: String(entry.npm) } : {}),
      models
    }
  }
  return catalog
}

// Undo compactModelCost: the compact rates an older catalog stored, back in
// the models.dev `cost` shape so compactModelCost yields them again.
function modelsDevCostFromCompact(cost) {
  if (!cost || typeof cost !== 'object') return null
  const raw = {}
  for (const [from, to] of [['input', 'input'], ['output', 'output'], ['cacheRead', 'cache_read'], ['cacheWrite', 'cache_write'], ['reasoning', 'reasoning']]) {
    if (typeof cost[from] === 'number' && Number.isFinite(cost[from])) raw[to] = cost[from]
  }
  if (Array.isArray(cost.tiers)) {
    const tiers = cost.tiers
      .filter((tier) => typeof tier?.size === 'number' && Number.isFinite(tier.size))
      .map((tier) => {
        const out = { tier: { type: 'context', size: tier.size } }
        for (const [from, to] of [['input', 'input'], ['output', 'output'], ['cacheRead', 'cache_read'], ['cacheWrite', 'cache_write'], ['reasoning', 'reasoning']]) {
          if (typeof tier[from] === 'number' && Number.isFinite(tier[from])) out[to] = tier[from]
        }
        return out
      })
    if (tiers.length) raw.tiers = tiers
  }
  return Object.keys(raw).length ? raw : null
}

// Load the catalog for activation. A manifest whose parts are missing, short or
// unreadable yields an empty catalog, which makes the next sync fetch again
// instead of trusting a broken cache.
export async function readModelsDevCatalog(orca) {
  const stored = await storageGet(orca, MODELS_DEV_CATALOG_KEY)
  if (!stored.ok || !stored.value) return {}
  const value = stored.value
  const at = Number(value.at) || 0
  let catalog
  if (value.v === MODELS_DEV_CATALOG_VERSION) {
    const parts = []
    for (let index = 1; index <= Number(value.parts ?? 0); index += 1) {
      const part = await storageGet(orca, modelsDevCatalogPartKey(at, index))
      if (!part.ok || typeof part.value !== 'string') return {}
      parts.push(part.value)
    }
    catalog = unpackModelsDevCatalog(value, parts)
  } else {
    catalog = unpackModelsDevCatalog(value)
  }
  return Object.keys(catalog).length ? catalog : {}
}

async function writeModelsDevCatalog(orca, catalog, at) {
  const { manifest, parts } = packModelsDevCatalog(catalog, at)
  // Parts first, manifest last: a failed write leaves the previous catalog
  // readable rather than a manifest pointing at missing parts. The sweep runs
  // only after the new manifest is in place and also collects parts an aborted
  // write left behind.
  for (let index = 0; index < parts.length; index += 1) {
    await orca.storage.set(modelsDevCatalogPartKey(at, index + 1), parts[index])
  }
  await orca.storage.set(MODELS_DEV_CATALOG_KEY, manifest)
  if (typeof orca?.storage?.keys === 'function') {
    try {
      const keep = `${MODELS_DEV_CATALOG_PART_PREFIX}${at}.`
      for (const key of await orca.storage.keys()) {
        if (!key.startsWith(MODELS_DEV_CATALOG_PART_PREFIX) || key.startsWith(keep)) continue
        await storageDelete(orca, key)
      }
    } catch { /* best-effort cleanup */ }
  }
  return manifest
}
// Usage counters and provider health are runtime state, not settings. They are
// snapshotted separately so a plugin restart keeps the 24h windows and badges.
const RUNTIME_KEY = 'router.runtime'
const RUNTIME_FLUSH_INTERVAL_MS = 10_000
// Persisted request logs are opt-in and live under their own key. Only sanitized
// entries (no bodies or headers) are written; see panelLogEntry.
const LOGS_KEY = 'router.logs'
const LOGS_PERSIST_THROTTLE_MS = 5_000
const MAX_PERSISTED_LOGS = 300
const STATUS_BAR_ID = 'router-status'

let sidecar = null
let runtimeFlushTimer = null
let runtimeWrite = Promise.resolve()
let persistedLogs = []
let logsDirty = false
let lastLogPersistAt = 0
let logFlushTimer = null
let logWrite = Promise.resolve()
let config = null
let modelsDevCatalog = {}
let priceCatalog = createPriceCatalog([])
let modelsDevTimer = null
let settings = { enabled: true, routeOutsideOrca: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 200 }
const secretsCache = new Map()
const keyUsageCache = new Map()
const authSessions = new Map() // webchat transport -> auth session state
const KEY_USAGE_TTL_MS = 60_000
let boundAddress = null
let installedAgentsCache = null

// Diagnostics only: nothing here changes routing or timeouts. They record what
// the gateway and its network stack were doing when something goes wrong, so a
// recurrence can be diagnosed from `orca plugin logs` instead of a restart.
const diagnosticsLog = (level, message) => {
  const line = `[llm-router] ${message}`
  try {
    if (level === 'warn' || level === 'error') console.warn(line)
    else console.info(line)
  } catch {
    /* logging must never break a request */
  }
}
const providerFetch = (url, init) => globalThis.fetch(url, init)
const observedFetch = createFetchObserver({
  fetchImpl: providerFetch,
  log: diagnosticsLog,
  probe: createStallProbe({ fetchImpl: providerFetch })
})
const logRequestFailure = createFailureLogger({ log: diagnosticsLog })

// --- Orca agent list --------------------------------------------------------
// The agent ids Orca launches (and this plugin toggles) live in orca-agents.mjs.
// `installed` mirrors the host's own PATH probe so the panel can lead with the
// agents a person can actually launch.
function commandOnPath(command) {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        if (existsSync(join(dir, command + ext))) return true
      } catch {
        /* unreadable PATH entry */
      }
    }
  }
  return false
}

function installedAgentIds() {
  if (installedAgentsCache) return installedAgentsCache
  const found = new Set()
  for (const agent of ORCA_AGENTS) {
    const commands = agent.commands ?? [agent.id]
    if (!commands.some(commandOnPath)) continue
    if ((agent.requires ?? []).some((required) => !commandOnPath(required))) continue
    found.add(agent.id)
  }
  installedAgentsCache = found
  return found
}

function agentRoutes() {
  const normalized = normalizeConfig(config)
  const installed = installedAgentIds()
  return ORCA_AGENTS.map((agent) => {
    const profile = agentProfileFor(normalized, agent.id)
    const ownProfile = profile && canonicalAgentId(profile.agent) === agent.id
    return {
      agent: agent.id,
      name: agent.name,
      installed: installed.has(agent.id),
      enabled: profile?.enabled !== false,
      global: ownProfile ? profilePublishesGlobally(profile) : false,
      // Match the writer's own probe for the agents whose global config lives
      // in their config dir; the panel must not offer a switch that cannot write.
      globalCapable: agentHasGlobalWriter(agent.id) && (AGENT_CONFIG_AGENT_IDS.includes(agent.id)
        ? agentConfigInstalled(agent.id)
        : installed.has(agent.id))
    }
  })
}

// A provider meter is only allowed to lift a key mark when it shows headroom
// and no other meter is spent. A meter without `remaining` is not evidence.
export function usageShowsHeadroom(meters = []) {
  const usable = meters.filter((meter) => meter && (meter.kind === 'quota' || meter.kind === 'balance'))
  if (!usable.length) return false
  const headroom = usable.some((meter) => meter.remaining != null
    ? Number(meter.remaining) > 0
    : meter.limit != null && meter.used != null && Number(meter.limit) > Number(meter.used))
  const spent = usable.some((meter) => meter.remaining != null
    ? Number(meter.remaining) <= 0
    : meter.limit != null && meter.used != null && Number(meter.used) >= Number(meter.limit))
  return headroom && !spent
}

// A balance meter says how much money is left, not whether the credential is
// still accepted. An `auth` mark therefore ignores it: a revoked key with a
// positive balance would otherwise be un-marked on every poll and cost one more
// 401 per cycle.
export function usageMayClearMark(block, meters = [], fetchedAt = Infinity) {
  if (!block || block.reason === 'auth') return false
  // A reading cached before the 429 says "headroom" but predates the verdict.
  // Only a meter fetched after the mark was written may lift it.
  if (block.markedAt != null && Number(fetchedAt) <= Number(block.markedAt)) return false
  // A balance cannot prove a rolling window has reset, so a `window` mark only
  // listens to quota meters; a `quota` mark accepts either kind.
  const relevant = (meters ?? []).filter((meter) => meter && (
    block.reason === 'quota' ? meter.kind === 'quota' || meter.kind === 'balance' : meter.kind === 'quota'
  ))
  return usageShowsHeadroom(relevant)
}

export function panelLogEntry(entry) {
  if (!entry) return null
  const described = entry.upstreamError ?? null
  const upstreamCode = described
    ? String(described.code || described.type || described.status || described.reason || '').slice(0, 120) || null
    : null
  return {
    at: entry.at,
    upstream: entry.upstream ?? null,
    resolvedProvider: entry.resolvedProvider ?? null,
    route: entry.route ?? null,
    agent: entry.agent ?? null,
    // Only the server's display name is shown; URLs and credentials never are.
    vpn: entry.vpn ?? null,
    credential: entry.credential ?? null,
    requestModel: entry.requestModel,
    resolvedModel: entry.resolvedModel,
    model: entry.model ?? entry.resolvedModel ?? '',
    protocol: entry.protocol ?? '',
    stream: entry.stream ?? null,
    failedOver: entry.failedOver === true,
    errorCode: entry.errorCode ?? null,
    upstreamCode,
    policyId: entry.policyId ?? null,
    status: Number(entry.status ?? 0),
    latencyMs: entry.latencyMs ?? null,
    attempts: Array.isArray(entry.attempts) ? entry.attempts.slice(0, 10) : [],
    failures: Array.isArray(entry.failures)
      ? entry.failures.slice(0, 10).map((f) => ({
          provider: f.provider,
          model: f.model,
          status: f.status,
          error: typeof f.error === 'string' ? f.error.slice(0, 200) : undefined,
          code: typeof f.code === 'string' ? f.code.slice(0, 80) : undefined,
          credential: typeof f.credential === 'string' ? f.credential.slice(0, 80) : undefined,
          retryAfter: typeof f.retryAfter === 'string' ? f.retryAfter.slice(0, 40) : undefined
        }))
      : undefined,
    delaysMs: entry.delaysMs,
    bytes: entry.bytes,
    tokens: entry.tokens ? {
      input: Number(entry.tokens.input ?? 0),
      output: Number(entry.tokens.output ?? 0),
      cache: entry.tokens.cache != null ? Number(entry.tokens.cache) : undefined,
      cacheRead: entry.tokens.cacheRead != null ? Number(entry.tokens.cacheRead) : undefined,
      cacheWrite: entry.tokens.cacheWrite != null ? Number(entry.tokens.cacheWrite) : undefined,
      cacheWrite1h: entry.tokens.cacheWrite1h != null ? Number(entry.tokens.cacheWrite1h) : undefined,
      reasoning: entry.tokens.reasoning != null ? Number(entry.tokens.reasoning) : undefined
    } : null,
    cost: entry.cost != null ? Number(entry.cost) : null,
    priceSource: entry.priceSource ?? null,
    compression: entry.compression ?? null,
    relay: entry.relay ?? null,
    cache: entry.cache ?? null,
    cacheSavedTokens: entry.cacheSavedTokens != null ? Number(entry.cacheSavedTokens) : undefined,
    cacheSavedCost: entry.cacheSavedCost != null ? Number(entry.cacheSavedCost) : undefined,
    error: typeof entry.error === 'string' ? entry.error.slice(0, 256) : undefined
  }
}

// --- Claude Code settings override -----------------------------------------
// Claude Code applies its on-disk settings over the process env, so an agent
// configured by another router (base URL, apiKeyHelper) would ignore the env
// this hook injects. Passing --settings with our own env wins at CLI
// precedence while leaving the rest of the user's settings intact.
const CLAUDE_SETTINGS_DIR = join(tmpdir(), 'orca-llm-router')
const CLAUDE_SETTINGS_FILE = join(CLAUDE_SETTINGS_DIR, 'claude-settings.json')
const CLAUDE_SETTINGS_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_BASE_URL',
  'CLAUDE_AGENT_API_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
  'NO_PROXY',
  'no_proxy',
  'CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT',
  'CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY',
  'ANTHROPIC_MODEL',
  'OPENAI_MODEL',
  'MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL'
]

function pickClaudeSettingsEnv(env) {
  const settingsEnv = {}
  for (const key of CLAUDE_SETTINGS_ENV_KEYS) {
    if (typeof env[key] === 'string' && env[key] !== '') settingsEnv[key] = env[key]
  }
  return settingsEnv
}

// The global write has no launch event env to merge NO_PROXY with, so it leaves
// the user's proxy bypass alone (each launch still passes its own through
// --settings). A pre-existing ANTHROPIC_API_KEY in the settings env would
// outrank the auth token and raise the custom-key prompt, so blank it the way
// the launch hook does.
function globalClaudeEnv(current, { base, token }) {
  const env = pickClaudeSettingsEnv(buildAgentLaunchEnv(current, 'claude', { base, token }).env)
  delete env.NO_PROXY
  delete env.no_proxy
  env.ANTHROPIC_API_KEY = ''
  return env
}

function writeClaudeSettings(env) {
  const settingsEnv = pickClaudeSettingsEnv(env)
  try {
    mkdirSync(CLAUDE_SETTINGS_DIR, { recursive: true })
    // An empty apiKeyHelper removes any helper the user's own settings define
    // (for example another router's), so Claude Code does not warn about or use
    // it alongside the auth token this plugin injects.
    writeFileSync(CLAUDE_SETTINGS_FILE, JSON.stringify({ apiKeyHelper: '', env: settingsEnv }, null, 2))
    return CLAUDE_SETTINGS_FILE
  } catch {
    return null
  }
}

// Insert `--settings <file>` after the leading claude executable. Only the
// first token is inspected, so a prompt that mentions "claude" is untouched.
function injectClaudeSettings(command, settingsPath) {
  const script = String(command ?? '')
  if (!script || script.includes('--settings')) return script
  const first = script.match(/^(\s*)((?:"[^"]*"|'[^']*'|\S+))/)
  if (!first) return script
  const executable = first[2].replace(/["']/g, '').split(/[/\\]/).pop() ?? ''
  if (!/^claude(\.(cmd|exe|ps1))?$/i.test(executable)) return script
  const quoted = process.platform === 'win32'
    ? `"${settingsPath}"`
    : `'${settingsPath.replace(/'/g, `'\\''`)}'`
  const at = first[1].length + first[2].length
  return `${script.slice(0, at)} --settings ${quoted}${script.slice(at)}`
}

// --- OpenCode provider injection -------------------------------------------
// OpenCode does not read OPENAI_BASE_URL, and its v2 CLI talks to a shared
// background server that ignores env from later launches. A generated config
// file publishes the gateway and its models; `--standalone` makes the v2 CLI
// start a private server that actually inherits it.
const OPENCODE_CONFIG_DIR = join(tmpdir(), 'orca-llm-router')
const OPENCODE_CONFIG_FILE = join(OPENCODE_CONFIG_DIR, 'opencode.json')
const CODEX_CATALOG_FILE = join(OPENCODE_CONFIG_DIR, 'codex-models.json')
let opencodeV2Cache = null

function writeOpenCodeConfig(config, { base, token, agentId }) {
  const { document } = buildOpenCodeConfig(config, { base, token, agentId, lookup: modelsDevLimitsForProvider, lookupName: modelsDevNameForProvider })
  try {
    mkdirSync(OPENCODE_CONFIG_DIR, { recursive: true })
    // Atomic replace: parallel launches share one file and must never read a
    // partially written document.
    const temporary = `${OPENCODE_CONFIG_FILE}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(document))
    renameSync(temporary, OPENCODE_CONFIG_FILE)
    try { pruneOpenCodeModelState(routerModelIds(config)) } catch { /* best-effort */ }
    return OPENCODE_CONFIG_FILE
  } catch {
    return null
  }
}

function opencodeSupportsStandalone() {
  if (opencodeV2Cache !== null) return opencodeV2Cache
  try {
    const version = execFileSync('opencode', ['--version'], { encoding: 'utf8', timeout: 5000 })
    opencodeV2Cache = /(?:^|\s)v?2\./.test(version)
  } catch {
    opencodeV2Cache = false
  }
  return opencodeV2Cache
}

// Insert `--standalone` after the leading opencode/opencode2 executable. Orca
// already passes it for the opencode2 agent; this covers v2 installed as the
// plain `opencode` command without breaking older v1 builds.
function injectOpenCodeStandalone(command) {
  const script = String(command ?? '')
  if (!script || /(^|\s)--standalone(\s|$)/.test(script)) return script
  const first = script.match(/^(\s*)((?:"[^"]*"|'[^']*'|\S+))/)
  if (!first) return script
  const executable = first[2].replace(/["']/g, '').split(/[/\\]/).pop() ?? ''
  if (!/^opencode2?(\.(cmd|exe|ps1))?$/i.test(executable)) return script
  const at = first[1].length + first[2].length
  return `${script.slice(0, at)} --standalone${script.slice(at)}`
}

// Codex reads its provider and model catalog from config. Orca launches get
// per-launch `-c key=value` overrides; only the opt-in `routeOutsideOrca`
// setting also installs a marker-delimited block in ~/.codex/config.toml for
// native chat and a plain terminal `codex`. The block is removed when the
// router stops, the plugin deactivates, or the setting is turned off. The
// user's original values are kept in plugin storage so the restore preserves
// unrelated edits.
const CODEX_CONFIG_MARKER_BEGIN = '# BEGIN Orca LLM Router managed profile'
const CODEX_CONFIG_MARKER_END = '# END Orca LLM Router managed profile'
const CODEX_PROVIDER_MARKER_BEGIN = '# BEGIN Orca LLM Router managed Codex provider'
const CODEX_PROVIDER_MARKER_END = '# END Orca LLM Router managed Codex provider'
// Top-level keys the router captures into the storage backup when it replaces
// them: the always-owned routing keys, plus the model and reasoning effort it
// had to seed or repair. restoreCodexGlobal puts the person's values back.
const CODEX_CAPTURE_TOP_LEVEL = ['model', 'model_provider', 'model_catalog_json', 'model_reasoning_effort']
// Routing keys belong to the router: rewritten on every sync, removed on
// restore.
const CODEX_OWNED_TOP_LEVEL = ['model_provider', 'model_catalog_json']
// Codex's own model picker writes these two top-level keys (codex-rs
// tui/src/config_update.rs `build_model_selection_edits`). They belong to
// Codex and the person; the router only seeds them when none is set, after
// taking the provider over, or to repair a model the router itself published
// and no longer serves. See `planCodexModel`.
const CODEX_MODEL_TOP_LEVEL = ['model', 'model_reasoning_effort']
const CODEX_CONFIG_BACKUP_KEY = 'router.codexConfigBackup'
let lastCodexCatalogJson = null
let activeOrca = null
let lastCodexBackup = null
// Codex config paths whose managed block this process published. The automatic
// restore paths only remove a block this process owns: a foreign process —
// `orca plugin check`'s mock host with an empty store — must not strip the
// block the real worker installed, even when ~/.codex/config.toml.orca-backup
// is on disk. A block left behind by a killed worker is refreshed by the next
// enabled activation and otherwise left alone instead of stripped blind.
const publishedCodexPaths = new Set()
let openCodePublished = false
// True once this activation loaded a real stored config, or a save wrote one.
// A host that starts with an empty (or unreadable) store has no plugin install
// behind it, so it must not publish the default config to the user's real files.
let storeOwnsConfig = false
let skippedHostLogged = false

function writeCodexCatalog(config, { agentId }) {
  const { document, model } = buildCodexModelCatalog(config, { agentId, lookup: modelsDevLimitsForProvider, lookupName: modelsDevNameForProvider })
  const serialized = JSON.stringify(document)
  if (serialized === lastCodexCatalogJson && existsSync(CODEX_CATALOG_FILE)) {
    return { path: CODEX_CATALOG_FILE, model }
  }
  try {
    mkdirSync(OPENCODE_CONFIG_DIR, { recursive: true })
    // Atomic replace: parallel launches share one file and must never read a
    // partially written catalog.
    const temporary = `${CODEX_CATALOG_FILE}.${process.pid}.tmp`
    writeFileSync(temporary, serialized)
    renameSync(temporary, CODEX_CATALOG_FILE)
    lastCodexCatalogJson = serialized
    return { path: CODEX_CATALOG_FILE, model }
  } catch {
    return null
  }
}

// The models the last catalog write offered to Codex. Read before the catalog
// is rewritten: on the first sync after an upgrade it is the only record of
// what the router published before the `published` history existed.
function readPublishedCodexModels() {
  try {
    const document = JSON.parse(readFileSync(CODEX_CATALOG_FILE, 'utf8'))
    return (Array.isArray(document?.models) ? document.models : [])
      .map((item) => (typeof item?.slug === 'string' ? item.slug : ''))
      .filter(Boolean)
  } catch {
    return []
  }
}

function codexConfigPath() {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex')
  return join(home, 'config.toml')
}


function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tomlQuoted(value) {
  return `"${tomlString(value)}"`
}

// Remove the marker-delimited managed blocks, leaving every other line intact.
// Each block is closed only by its own END marker: matching any END (or the
// wrong one) used to swallow user lines that followed the provider block.
function stripCodexManagedBlocks(text) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let endMarker = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === CODEX_CONFIG_MARKER_BEGIN) {
      endMarker = CODEX_CONFIG_MARKER_END
      continue
    }
    if (trimmed === CODEX_PROVIDER_MARKER_BEGIN) {
      endMarker = CODEX_PROVIDER_MARKER_END
      continue
    }
    if (endMarker) {
      if (trimmed === endMarker) endMarker = null
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

// Return a top-level TOML table (header plus its key lines), or null.
function extractTomlTable(text, tableName) {
  const lines = String(text ?? '').split('\n')
  const header = new RegExp(`^\\s*\\[${escapeRegExp(tableName)}\\]\\s*(?:#.*)?$`)
  const anyHeader = /^\s*\[/
  let start = -1
  for (let index = 0; index < lines.length; index++) {
    if (header.test(lines[index])) { start = index; break }
  }
  if (start < 0) return null
  let end = lines.length
  for (let index = start + 1; index < lines.length; index++) {
    if (anyHeader.test(lines[index])) { end = index; break }
  }
  return lines.slice(start, end).join('\n').replace(/\n+$/, '')
}

function stripTomlTable(text, tableName) {
  const lines = String(text ?? '').split('\n')
  const header = new RegExp(`^\\s*\\[${escapeRegExp(tableName)}\\]\\s*(?:#.*)?$`)
  const anyHeader = /^\s*\[/
  const out = []
  let skipping = false
  for (const line of lines) {
    if (header.test(line)) { skipping = true; continue }
    if (skipping && anyHeader.test(line)) skipping = false
    if (!skipping) out.push(line)
  }
  return out.join('\n')
}

// Top-level keys are the bare `key = value` lines before the first table.
function extractTopLevelKeys(text, keys) {
  const lines = String(text ?? '').split('\n')
  const found = {}
  let inTopLevel = true
  for (const line of lines) {
    if (/^\s*\[/.test(line)) inTopLevel = false
    if (!inTopLevel) continue
    const match = line.match(/^\s*([A-Za-z0-9_-]+)\s*=/)
    if (match && keys.includes(match[1]) && !(match[1] in found)) found[match[1]] = line.trim()
  }
  return found
}

// Top-level `key = "value"` lines as { key: { line, value } }. Only string
// values are read: what our writer emits and what Codex's toml_edit keeps.
function readCodexTopLevel(text, keys) {
  const found = {}
  for (const [key, line] of Object.entries(extractTopLevelKeys(text, keys))) {
    const match = line.match(/^[A-Za-z0-9_-]+\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/)
    if (!match) continue
    const value = match[1] !== undefined ? match[1].replace(/\\(.)/g, '$1') : match[2]
    found[key] = { line, value }
  }
  return found
}

function stripTopLevelKeys(text, keys) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let inTopLevel = true
  for (const line of lines) {
    if (/^\s*\[/.test(line)) inTopLevel = false
    if (inTopLevel) {
      const match = line.match(/^\s*([A-Za-z0-9_-]+)\s*=/)
      if (match && keys.includes(match[1])) continue
    }
    out.push(line)
  }
  return out.join('\n')
}

// Reasoning efforts Codex's catalog offers. A profile effort outside the list
// is pinned to `high`, the way older router builds wrote it.
function codexEffort(value) {
  const text = String(value ?? '')
  if (!text) return ''
  return ['low', 'medium', 'high'].includes(text) ? text : 'high'
}

// The model a fresh write seeds when the file names none, and the one a dead
// model is repaired to: the profile model (already a routable selector), then
// the router default, then the first routable selector - the same chain a
// launch pins with (`agentModelSelector`).
function codexFallbackModel({ config, model }) {
  const passed = String(model ?? '').trim()
  if (passed) return passed
  if (!config) return ''
  const fallback = routerModelState(config, config.defaultModel)
  if (fallback.state === 'routable') return fallback.selector
  return routerModelIds(config)[0] ?? ''
}

/**
 * Decide what Codex's top-level `model` should be after this sync.
 *
 * The router owns the provider wiring and the model catalog; Codex's own picker
 * writes `model` and `model_reasoning_effort`, so those are the person's. The
 * router only replaces a model that it published and no longer serves, or seeds
 * one when none is set, or on the first takeover - the model in the file then
 * belongs to the provider the router is replacing, so it cannot survive.
 * Anything else (a model the router never published) is left alone. A
 * switched-off provider or route is treated like a removed model: it is not
 * in /v1/models, so a router-published selection is repaired.
 */
export function planCodexModel({ existing, state, fallback, published = [], managed = true }) {
  const value = String(existing ?? '').trim()
  const next = String(fallback ?? '').trim()
  if (!value) return { state: 'empty', write: Boolean(next), value: next }
  if (state === 'routable') return { state, write: false, value }
  if (published.includes(value)) return { state: 'gone', write: Boolean(next), value: next || value }
  if (!managed) return { state: 'takeover', write: Boolean(next), value: next || value }
  return { state: 'foreign', write: false, value }
}

// Build the managed Codex config. The routing keys must come before any table,
// so the profile block is prepended and the provider table appended. The block
// carries only what the router owns (`model_provider`, `model_catalog_json`);
// `model` and `model_reasoning_effort` are plain top-level keys above it, set
// only when the caller decided to (`planCodexModel`) - an empty value leaves
// the person's own line where it is. Everything else is kept verbatim.
export function buildCodexManagedConfig(text, { base, token, catalogPath, model, reasoningEffort }) {
  const owned = [...CODEX_OWNED_TOP_LEVEL, ...(model ? ['model'] : []), ...(reasoningEffort ? ['model_reasoning_effort'] : [])]
  let clean = stripCodexManagedBlocks(text)
  clean = stripTomlTable(clean, 'model_providers.orca-router')
  clean = stripTopLevelKeys(clean, owned)
  clean = clean.replace(/^\n+/, '').replace(/\n+$/, '')
  const baseUrl = `${String(base).replace(/\/+$/, '').replace(/\/v1$/, '')}/v1`
  const pinned = [
    ...(model ? [`model = ${tomlQuoted(model)}`] : []),
    ...(reasoningEffort ? [`model_reasoning_effort = ${tomlQuoted(reasoningEffort)}`] : [])
  ].join('\n')
  const profile = [
    CODEX_CONFIG_MARKER_BEGIN,
    'model_provider = "orca-router"',
    `model_catalog_json = ${tomlQuoted(catalogPath)}`,
    CODEX_CONFIG_MARKER_END
  ].join('\n')
  const provider = [
    CODEX_PROVIDER_MARKER_BEGIN,
    '[model_providers.orca-router]',
    'name = "Orca LLM Router"',
    `base_url = ${tomlQuoted(baseUrl)}`,
    `experimental_bearer_token = ${tomlQuoted(token)}`,
    'wire_api = "responses"',
    'requires_openai_auth = false',
    CODEX_PROVIDER_MARKER_END
  ].join('\n')
  return `${pinned ? `${pinned}\n` : ''}${profile}\n\n${clean ? `${clean}\n\n` : ''}${provider}\n`
}

function readCodexConfigFile() {
  const path = codexConfigPath()
  try {
    return { path, text: readFileSync(path, 'utf8') }
  } catch {
    return { path, text: '' }
  }
}

function writeCodexConfigFile(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, text)
  renameSync(temporary, path)
}

// Global-config writes are rare, so one line in `orca plugin logs` is what tells
// a stripped Codex block apart from one that was never written. A failure used
// to disappear into `.catch(() => {})` and stayed invisible until a resume broke.
function codexConfigLog(level, message) {
  try {
    if (level === 'error' || level === 'warn') console.warn(`[llm-router] ${message}`)
    else console.info(`[llm-router] ${message}`)
  } catch {
    /* logging must never break routing */
  }
}

function reportCodexConfigFailure(action) {
  return (error) => {
    codexConfigLog('error', `codex config: ${action} failed: ${error?.message ?? error}`)
  }
}

// The storage record is the primary backup, but clearing Orca's plugin store
// would leave the managed block installed with nothing to restore. Keep the
// pre-edit file beside Codex's own config (the same sidecar shape OpenCode
// uses) so the original values survive that, and remove it with the block.
function codexBackupFile(path) {
  return `${path}.orca-backup`
}

function codexBackupFromText(path, text) {
  return {
    path,
    keys: extractTopLevelKeys(text, CODEX_CAPTURE_TOP_LEVEL),
    providerTable: extractTomlTable(text, 'model_providers.orca-router'),
    appliedAt: new Date().toISOString()
  }
}

function readCodexBackupFile(path) {
  try {
    return codexBackupFromText(path, readFileSync(codexBackupFile(path), 'utf8'))
  } catch {
    return null
  }
}

export async function applyCodexGlobal(orca, options) {
  if (!orca || !options?.catalogPath) return null
  const { path, text: current } = readCodexConfigFile()
  const managed = current.includes(CODEX_CONFIG_MARKER_BEGIN) || current.includes('[model_providers.orca-router]')
  const stored = await storageGet(orca, CODEX_CONFIG_BACKUP_KEY)
  const recorded = [
    stored.ok && stored.value?.path === path ? stored.value : null,
    lastCodexBackup?.path === path ? lastCodexBackup : null,
    readCodexBackupFile(path)
  ].filter(Boolean)
  // A `fallback` record only says the original values were unreadable; prefer
  // any real backup (including the sidecar copy) over it.
  const backup = recorded.find((entry) => entry.fallback !== true) ?? recorded[0] ?? null

  // What the file names before anything is stripped decides whether the model
  // still belongs to the router (see planCodexModel). `offered` is every model
  // the router has published to Codex (`published`) plus what it serves now.
  const existing = readCodexTopLevel(current, CODEX_MODEL_TOP_LEVEL)
  const modelState = options.config
    ? routerModelState(options.config, existing.model?.value ?? '').state
    : ''
  const offered = new Set([
    ...(backup?.published ?? []),
    ...(options.previousModels ?? []),
    ...(options.config ? routerModelIds(options.config) : [])
  ])
  if (modelState === 'routable' && existing.model?.value) offered.add(existing.model.value)
  const plan = planCodexModel({
    existing: existing.model?.value ?? '',
    state: modelState,
    fallback: codexFallbackModel(options),
    published: [...offered],
    managed
  })
  const published = [...new Set([...offered, ...(plan.write && plan.value ? [plan.value] : [])])]
  // The person's own effort stays; a profile effort is seeded only while we
  // set the model (fresh install, takeover, repair) and none is set yet.
  const seededEffort = plan.write && !existing.model_reasoning_effort?.value
    ? codexEffort(options.reasoningEffort)
    : ''
  // What the router leaves in the file as its own, so restore puts the
  // person's value back only where the file still carries what was applied.
  // A router-scoped pick cannot route once the managed provider is removed,
  // so it still restores; a foreign model stays the person's.
  const previousApplied = backup?.applied ?? {}
  const routerScopedModel = Boolean(existing.model?.value) && (
    existing.model.value === previousApplied.model ||
    modelState === 'routable' ||
    offered.has(existing.model.value)
  )
  const applied = {}
  if (plan.write && plan.value) applied.model = plan.value
  else if (routerScopedModel) applied.model = existing.model.value
  if (seededEffort) applied.model_reasoning_effort = seededEffort
  else if (existing.model_reasoning_effort?.value && existing.model_reasoning_effort.value === previousApplied.model_reasoning_effort) {
    applied.model_reasoning_effort = existing.model_reasoning_effort.value
  }

  if (!managed) {
    // First apply (and any later apply after Codex rewrote the file and
    // dropped our block) remembers the values we replace. The backup keeps the
    // person's original values; a model we are about to replace is their latest
    // one, so it wins over what an earlier apply captured.
    // Record the sidecar even when the file did not exist yet (an empty copy):
    // a later cleared store then still knows our block can simply be stripped.
    if (!existsSync(codexBackupFile(path))) {
      try {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(codexBackupFile(path), current)
      } catch { /* backup is best-effort */ }
    }
    const mergedKeys = {
      ...extractTopLevelKeys(current, CODEX_CAPTURE_TOP_LEVEL),
      ...(backup?.keys ?? {})
    }
    if (plan.write && existing.model?.line) mergedKeys.model = existing.model.line
    const providerTable =
      backup?.providerTable ?? extractTomlTable(current, 'model_providers.orca-router')
    const changed =
      !backup ||
      backup.path !== path ||
      JSON.stringify(backup.keys ?? {}) !== JSON.stringify(mergedKeys) ||
      (backup.providerTable ?? null) !== (providerTable ?? null) ||
      JSON.stringify(backup.published ?? []) !== JSON.stringify(published) ||
      JSON.stringify(backup.applied ?? {}) !== JSON.stringify(applied)
    const nextBackup = {
      path,
      keys: mergedKeys,
      providerTable,
      published,
      applied,
      appliedAt: changed
        ? new Date().toISOString()
        : backup?.appliedAt ?? new Date().toISOString()
    }
    if (changed) await orca.storage.set(CODEX_CONFIG_BACKUP_KEY, nextBackup).catch(() => {})
    lastCodexBackup = nextBackup
  } else if (!backup || backup.path !== path) {
    // Marker present without a usable backup (for example storage was cleared):
    // restore what we can by stripping our own block.
    // Keep an empty sidecar too: it records that our block holds no values of
    // the person's, so a second cleared store can still withdraw the block.
    // `applied` stays empty: with nothing to put back, restore must not delete
    // a model line it cannot replace.
    if (!existsSync(codexBackupFile(path))) {
      try {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(codexBackupFile(path), '')
      } catch { /* backup is best-effort */ }
    }
    const fallback = {
      path,
      keys: {},
      providerTable: null,
      published,
      applied: {},
      appliedAt: new Date().toISOString(),
      fallback: true
    }
    await orca.storage.set(CODEX_CONFIG_BACKUP_KEY, fallback).catch(() => {})
    lastCodexBackup = fallback
  } else {
    // A fallback record has nothing to put back (`applied` stays empty), so
    // restore never deletes a model line it cannot replace.
    const ownApplied = backup.fallback === true ? {} : applied
    const changed =
      JSON.stringify(backup.published ?? []) !== JSON.stringify(published) ||
      JSON.stringify(backup.applied ?? {}) !== JSON.stringify(ownApplied)
    const nextBackup = changed
      ? { ...backup, published, applied: ownApplied, appliedAt: new Date().toISOString() }
      : backup
    if (changed) await orca.storage.set(CODEX_CONFIG_BACKUP_KEY, nextBackup).catch(() => {})
    lastCodexBackup = nextBackup
  }
  const next = buildCodexManagedConfig(current, {
    base: options.base,
    token: options.token,
    catalogPath: options.catalogPath,
    model: plan.write ? plan.value : '',
    reasoningEffort: seededEffort
  })
  if (next === current) {
    // An idempotent match still means this process owns the block: the file
    // holds exactly what we would write, so an automatic restore may remove it.
    publishedCodexPaths.add(path)
    return path
  }
  writeCodexConfigFile(path, next)
  // Record ownership only once the write succeeded.
  publishedCodexPaths.add(path)
  if (plan.write && plan.state === 'gone') {
    codexConfigLog(
      'warn',
      `codex config: model "${existing.model?.value ?? ''}" is no longer offered by the router; switched the default model to "${plan.value}"`
    )
  }
  codexConfigLog('info', `codex config: published the managed provider and profile to ${path}`)
  return path
}

export async function restoreCodexGlobal(orca) {
  if (!orca) return false
  const { path, text: current } = readCodexConfigFile()
  const stored = await storageGet(orca, CODEX_CONFIG_BACKUP_KEY)
  const recorded = [
    stored.ok && stored.value?.path === path ? stored.value : null,
    lastCodexBackup?.path === path ? lastCodexBackup : null,
    readCodexBackupFile(path)
  ].filter(Boolean)
  // Prefer a real backup; a `fallback` record still counts as the record that
  // says our block is there and nothing original is left to put back.
  const backup = recorded.find((entry) => entry.fallback !== true) ?? recorded[0] ?? null
  const managed = current.includes(CODEX_CONFIG_MARKER_BEGIN) || current.includes('[model_providers.orca-router]')
  if (!managed && !backup) return false
  // No record at all (a store cleared before the sidecar copy existed, or a
  // host under test whose store never held one): the managed block is the only
  // copy of the model pin and reasoning effort, so leave the file byte-identical
  // and say why. A `fallback` record is different: `applyCodexGlobal` wrote it
  // after finding our own block, so stripping that block is the restore.
  if (managed && !backup) {
    codexConfigLog('warn', `codex config: left ${path} unchanged; no usable backup to restore`)
    return false
  }
  let next = stripCodexManagedBlocks(current)
  next = stripTomlTable(next, 'model_providers.orca-router')
  next = stripTopLevelKeys(next, CODEX_OWNED_TOP_LEVEL)
  next = next.replace(/^\n+/, '').replace(/\n+$/, '')
  // `model` and `model_reasoning_effort` are Codex's own keys. Put the
  // person's value back only where the file still carries exactly what the
  // router applied; a model picked or edited since stays. A record written
  // before the router stopped owning the model pin (`applied` missing) kept
  // the pin inside the block, so the backup is the restore.
  const applied = backup?.applied
  for (const key of CODEX_MODEL_TOP_LEVEL) {
    const original = backup?.keys?.[key]
    if (applied) {
      const value = applied[key]
      if (typeof value !== 'string' || !value) continue
      const now = readCodexTopLevel(next, [key])[key]?.value ?? ''
      if (now !== value) continue
    } else if (!original) {
      continue
    }
    next = stripTopLevelKeys(next, [key]).replace(/^\n+/, '')
    if (original) next = `${original}\n\n${next}`
  }
  next = next.replace(/^\n+/, '').replace(/\n+$/, '')
  if (backup) {
    const entries = Object.entries(backup.keys ?? {}).filter(([, value]) => typeof value === 'string' && value)
    const present = extractTopLevelKeys(next, entries.map(([key]) => key))
    const keyLines = entries.filter(([key]) => !(key in present)).map(([, value]) => value)
    if (keyLines.length) next = `${keyLines.join('\n')}\n\n${next}`
    if (backup.providerTable) next = `${next ? `${next}\n\n` : ''}${backup.providerTable}`
  }
  const result = next ? `${next}\n` : ''
  if (!managed && next === current.replace(/^\n+/, '').replace(/\n+$/, '')) {
    // Our block is already gone and the backup has nothing left to put back:
    // drop the stale record without rewriting the file, and never create an
    // empty config.toml when the file is missing.
    lastCodexBackup = null
    publishedCodexPaths.delete(path)
    await storageDelete(orca, CODEX_CONFIG_BACKUP_KEY)
    try { rmSync(codexBackupFile(path), { force: true }) } catch { /* best-effort */ }
    return false
  }
  writeCodexConfigFile(path, result)
  lastCodexBackup = null
  publishedCodexPaths.delete(path)
  await storageDelete(orca, CODEX_CONFIG_BACKUP_KEY)
  try { rmSync(codexBackupFile(path), { force: true }) } catch { /* best-effort */ }
  codexConfigLog(
    'info',
    managed
      ? `codex config: removed the managed provider and profile from ${path}`
      : `codex config: restored the original provider settings in ${path}`
  )
  return true
}

// Orca's structured agent sessions (the Agents tab) read each agent's own
// config instead of running the per-launch hook, so the Codex and OpenCode
// toggles in the Agents tab are the opt-in for publishing the provider there.
// `routeOutsideOrca` still forces both writes for plain terminal sessions and
// older installs. There is deliberately no periodic re-insert: a block a
// person deletes stays deleted until the next explicit config change or router
// start.
export async function applyGlobalAgentConfig(orca, current, { codex = true, opencode = true } = {}) {
  if (!orca || !current) return false
  if (codex) {
    // Read what the last catalog offered before this one replaces it: after an
    // upgrade that list is the only record of the models the router published.
    const previousModels = readPublishedCodexModels()
    const catalog = writeCodexCatalog(current, { agentId: 'codex' })
    if (catalog) {
      const profile = agentProfileFor(normalizeConfig(current), 'codex')
      await applyCodexGlobal(orca, {
        base: gatewayAddress(),
        token: current.token || 'orca-router',
        catalogPath: catalog.path,
        model: catalog.model,
        reasoningEffort: profile?.reasoningEffort,
        config: current,
        previousModels
      }).catch(reportCodexConfigFailure('publish'))
    }
  }
  if (opencode) {
    try { pruneOpenCodeModelState(routerModelIds(current)) } catch { /* best-effort */ }
    syncOpenCodeUserConfig(current, {
      base: gatewayAddress(),
      token: current.token || 'orca-router'
    })
  }
  return true
}

// Withdraw only what this process published: a block another worker (or an
// earlier install) left on disk is not ours to remove. `restoreCodexGlobal` is
// still the low-level restore for an explicit call.
export async function restoreGlobalAgentConfig(orca, { codex = true, opencode = true } = {}) {
  const removed = { codex: false, opencode: false }
  if (codex && publishedCodexPaths.has(codexConfigPath())) {
    removed.codex = await restoreCodexGlobal(orca).catch((error) => {
      reportCodexConfigFailure('remove')(error)
      return false
    })
  }
  if (opencode && openCodePublished) {
    removed.opencode = restoreOpenCodeUserConfig()
    if (removed.opencode) reloadOpenCodeConfig()
  }
  return removed
}

// Orca's structured agent sessions (the Agents tab) read each agent's own
// config and never run the per-launch hook, so the Agents tab toggle is itself
// the opt-in for publishing the provider there. `routeOutsideOrca` still forces
// both on together for plain terminal sessions and older installs.
export function openCodeProfileRouted(current = config) {
  return profileEnabled(current, ['opencode', 'opencode2'])
}

export function codexProfileRouted(current = config) {
  return profileEnabled(current, ['codex'])
}

function profileEnabled(current, ids) {
  const profiles = normalizeConfig(current).agentProfiles ?? []
  return profiles.some((profile) => {
    if (!profilePublishesGlobally(profile)) return false
    const agent = canonicalAgentId(profile.agent)
    return ids.includes(agent)
  })
}

const AGENT_ID_SYNONYMS = {
  'claude-code': 'claude',
  'claude-design': 'claude',
  qwen: 'qwen-code'
}

function canonicalAgentId(value) {
  const id = String(value ?? '').toLowerCase().replace(/^.*[:/]/, '')
  return AGENT_ID_SYNONYMS[id] ?? id
}

function agentHasGlobalWriter(agentId) {
  return ['codex', 'opencode', 'opencode2'].includes(agentId) || AGENT_CONFIG_AGENT_IDS.includes(agentId)
}

// A profile that predates the explicit global switch had no scope; it was
// written by the old Agents toggle and is treated as opted in. New launch-only
// profiles carry `scope: 'router-only'`.
function profilePublishesGlobally(profile) {
  if (!profile || profile.enabled === false) return false
  // Claude only gained a global writer after the two-switch Agents tab, so a
  // scope-less Claude profile predates it and has not opted in: the switch
  // must be turned on explicitly.
  if (canonicalAgentId(profile.agent) === 'claude') return profile.scope === 'system-default'
  return profile.scope !== 'router-only'
}

// Every other agent that reads its provider from its own config file is also
// opt-in: only a stored profile with `enabled: true` publishes the router
// catalog to Gemini, Qwen, Crush, Droid and the rest.
function enabledAgentIds(current = config) {
  const profiles = normalizeConfig(current).agentProfiles ?? []
  const ids = new Set()
  for (const profile of profiles) {
    if (!profilePublishesGlobally(profile)) continue
    const agent = canonicalAgentId(profile.agent)
    if (!agent || !agentHasGlobalWriter(agent)) continue
    ids.add(agent)
  }
  for (const id of ['codex', 'opencode', 'opencode2']) ids.delete(id)
  return ids
}

async function syncGlobalAgentConfig(orca, current) {
  if (!orca) return false
  // A host that started without a stored config (orca plugin check's mock
  // host, or a failed store read) is not this install: it must neither publish
  // the default config nor restore what another worker wrote.
  if (!storeOwnsConfig) {
    if (!skippedHostLogged) {
      skippedHostLogged = true
      codexConfigLog('info', 'agent configs: skipped; this host has no stored router config to publish or restore')
    }
    return false
  }
  // `globalPublishFlags` answers what the switches ask for; a block on disk
  // points agents at this worker, so publishing also needs a live gateway.
  // Without this, a stop or a start that failed was undone by the next config
  // save or settings refresh.
  const live = sidecar?.status().running === true
  const wanted = globalPublishFlags(current)
  const codex = live && wanted.codex
  const opencode = live && wanted.opencode
  const others = live && wanted.others
  if (!codex && publishedCodexPaths.has(codexConfigPath())) await restoreCodexGlobal(orca).catch(reportCodexConfigFailure('remove'))
  if (!opencode && openCodePublished) restoreOpenCodeUserConfig()
  if (!codex && !opencode && !others) {
    restoreAgentConfigs()
    // Pi and Kilo read a generated launch dir, not the user's global config.
    // Keep those temp artifacts fresh even when every global switch is off.
    try {
      writePiLaunchConfig(current, {
        base: gatewayAddress(),
        token: current.token || 'orca-router',
        modelIds: routerModelIds(current)
      })
      writeKiloLaunchConfig(current, {
        base: gatewayAddress(),
        token: current.token || 'orca-router',
        modelIds: routerModelIds(current)
      })
    } catch { /* launch artifacts are best-effort */ }
    return false
  }
  // Publish a fresh model list to agents that read their provider from their own
  // config file. This runs on every config save, so adding/removing models in the
  // Providers tab updates their pickers without waiting for a relaunch.
  try {
    const base = gatewayAddress()
    const token = current.token || 'orca-router'
    writeAgentConfigs(current, {
      base,
      token,
      modelIds: routerModelIds(current),
      agents: [...enabledAgentIds(current)],
      // The same env the launch hook pins through --settings, so a restored
      // Claude session or a `claude` spawned inside another agent is routed too.
      claudeEnv: globalClaudeEnv(current, { base, token })
    })
  } catch { /* an agent config write must never block routing */ }
  return applyGlobalAgentConfig(orca, current, { codex, opencode })
}

function shellQuote(value) {
  const text = String(value)
  if (process.platform === 'win32') return `"${text.replace(/"/g, '""')}"`
  return `'${text.replace(/'/g, `'\\''`)}'`
}

// Codex parses each `-c key=value` value as TOML. Escape backslashes so a
// Windows catalog path is read literally instead of as an escape sequence.
function tomlString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

// Insert the provider and catalog overrides after the leading codex executable.
// `-c key=value` is Codex's supported per-launch config override, so an Orca
// launch never needs to rewrite the user's config file. The global block is
// installed when the Codex toggle in the Agents tab or `routeOutsideOrca` opts
// in, and its catalog is refreshed whenever a provider's model list changes.
export function injectCodexProvider(command, { base, catalogPath, model, reasoningEffort, token = 'orca-router' }) {
  const script = String(command ?? '')
  if (!script || script.includes('model_providers.orca-router')) return script
  const first = script.match(/^(\s*)((?:"[^"]*"|'[^']*'|\S+))/)
  if (!first) return script
  const executable = first[2].replace(/["']/g, '').split(/[/\\]/).pop() ?? ''
  if (!/^codex(\.(cmd|exe|ps1))?$/i.test(executable)) return script
  const overrides = [
    'model_provider="orca-router"',
    ...(model ? [`model="${tomlString(model)}"`] : []),
    ...(reasoningEffort ? [`model_reasoning_effort="${tomlString(reasoningEffort)}"`] : []),
    ...(catalogPath ? [`model_catalog_json="${tomlString(catalogPath)}"`] : []),
    'model_providers.orca-router.name="Orca LLM Router"',
    `model_providers.orca-router.base_url="${tomlString(base)}/v1"`,
    `model_providers.orca-router.experimental_bearer_token="${tomlString(token)}"`,
    'model_providers.orca-router.wire_api="responses"',
    'model_providers.orca-router.requires_openai_auth=false'
  ]
  const args = overrides.map((value) => `-c ${shellQuote(value)}`).join(' ')
  const at = first[1].length + first[2].length
  return `${script.slice(0, at)} ${args}${script.slice(at)}`
}

// A plain terminal `opencode` has no agent hook to rewrite. When the OpenCode
// toggle in the Agents tab (or the `routeOutsideOrca` setting) opts in, OpenCode
// merges the global config and watches it live, so publish the same provider
// there. The modification is intentionally narrow: replace the stale CCR
// provider with ours and repoint model ids, leaving MCP servers, agents,
// plugins and unrelated providers untouched. Orca-launched agents use a
// generated OPENCODE_CONFIG instead.
const OPENCODE_USER_DIR = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode')
const OPENCODE_USER_FILE = join(OPENCODE_USER_DIR, 'opencode.jsonc')
const OPENCODE_USER_BACKUP = `${OPENCODE_USER_FILE}.orca-backup`
const LEGACY_ROUTER_PROVIDERS = ['claude-code-router']
let opencodeJsoncWarned = false

// OpenCode v2 keeps a background service that loads config once at startup.
// Rewriting ~/.config/opencode/opencode.jsonc is not enough: without a reload
// the running service keeps the old provider list and the model picker stays
// stale until the next full restart. That is why models used to appear only
// sporadically.
function reloadOpenCodeConfig() {
  // node --test runs with a throwaway HOME. A detached `opencode reload`
  // spawned there keeps writing into that temp dir (its log, cache, a bun
  // dylib) after the test removed it — the ENOTEMPTY cleanup race — and would
  // also talk to the developer's real OpenCode service. Tests never need it.
  // `orca plugin test` / `orca plugin check` set ORCA_PLUGIN_TEST_ROOT.
  if (process.env.NODE_TEST_CONTEXT || process.env.ORCA_PLUGIN_TEST_ROOT) return false
  // Fire-and-forget: OpenCode's background service can take many seconds (or
  // never) to answer `reload`. Waiting for it here used to block plugin
  // activation long enough that Orca declared the worker unready and killed it.
  try {
    const child = spawn('opencode', ['reload'], { stdio: 'ignore', detached: true })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

// OpenCode's config file is JSONC. Strip comments/trailing commas so a file
// that only uses JSONC syntax can still be merged, but report whether the
// original carried comments: those cannot be round-tripped and must not be
// silently lost.
function parseOpenCodeJsonc(text) {
  const source = String(text ?? '')
  let stripped = ''
  let hasComments = false
  let inString = false
  let escaped = false
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      stripped += ch
      if (escaped) { escaped = false; continue }
      if (ch === '\\') { escaped = true; continue }
      if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; stripped += ch; continue }
    if (ch === '/' && source[i + 1] === '/') {
      hasComments = true
      i += 2
      while (i < source.length && source[i] !== '\n') i++
      if (i < source.length) stripped += '\n'
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      hasComments = true
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i++
      continue
    }
    stripped += ch
  }
  let cleaned = ''
  inString = false
  escaped = false
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]
    if (inString) {
      cleaned += ch
      if (escaped) { escaped = false; continue }
      if (ch === '\\') { escaped = true; continue }
      if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; cleaned += ch; continue }
    if (ch === ',') {
      let j = i + 1
      while (j < stripped.length && /\s/.test(stripped[j])) j++
      if (stripped[j] === '}' || stripped[j] === ']') continue
    }
    cleaned += ch
  }
  try {
    return { ok: true, value: JSON.parse(cleaned), hasComments }
  } catch {
    return { ok: false, hasComments }
  }
}

function syncOpenCodeUserConfig(config, { base, token }) {
  // Callers only invoke this after an explicit opt-in (Agents tab toggle or
  // routeOutsideOrca), so create the config dir/file when OpenCode has not
  // written one yet. Otherwise its plain-terminal sessions would miss the
  // router provider and the whole model list.
  let existing = {}
  let before = ''
  if (existsSync(OPENCODE_USER_FILE)) {
    try {
      before = readFileSync(OPENCODE_USER_FILE, 'utf8')
    } catch {
      return null
    }
    try {
      existing = JSON.parse(before)
    } catch {
      const jsonc = parseOpenCodeJsonc(before)
      if (!jsonc.ok || jsonc.hasComments) {
        // Comments cannot be round-tripped through JSON.stringify. Leave the
        // file alone and say so; Orca launches still use a generated config.
        if (!opencodeJsoncWarned) {
          opencodeJsoncWarned = true
          console.warn(`[llm-router] OpenCode config ${OPENCODE_USER_FILE} has comments or could not be parsed; the global provider was not written. Orca launches still use a generated config.`)
        }
        return null
      }
      existing = jsonc.value
    }
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      if (!opencodeJsoncWarned) {
        opencodeJsoncWarned = true
        console.warn(`[llm-router] OpenCode config ${OPENCODE_USER_FILE} is not a JSON object; the global provider was not written.`)
      }
      return null
    }
    if (!existsSync(OPENCODE_USER_BACKUP)) {
      try {
        writeFileSync(OPENCODE_USER_BACKUP, before)
      } catch {
        /* backup is best-effort */
      }
    }
  }
  const { document: generated } = buildOpenCodeConfig(config, { base, token, agentId: 'opencode', lookup: modelsDevLimitsForProvider, lookupName: modelsDevNameForProvider })
  const document = mergeOpenCodeConfig(existing, generated, LEGACY_ROUTER_PROVIDERS)
  const serialized = `${JSON.stringify(document, null, 2)}\n`
  opencodeJsoncWarned = false
  if (serialized === before) {
    // The file already holds exactly what we would write; this process owns it.
    openCodePublished = true
    return OPENCODE_USER_FILE
  }
  try {
    mkdirSync(dirname(OPENCODE_USER_FILE), { recursive: true })
    const temporary = `${OPENCODE_USER_FILE}.${process.pid}.tmp`
    writeFileSync(temporary, serialized)
    renameSync(temporary, OPENCODE_USER_FILE)
    reloadOpenCodeConfig()
    openCodePublished = true
    return OPENCODE_USER_FILE
  } catch {
    return null
  }
}

// Undo the opt-in OpenCode write. The pre-edit file is kept beside it so a
// restore is byte-for-byte, including any JSONC comments the writer could not
// round-trip. If the backup is gone, fall back to removing only our provider
// and the model pins we may have written, leaving unrelated edits in place.
export function restoreOpenCodeUserConfig() {
  try {
    if (existsSync(OPENCODE_USER_BACKUP)) {
      const original = readFileSync(OPENCODE_USER_BACKUP)
      const temporary = `${OPENCODE_USER_FILE}.${process.pid}.tmp`
      writeFileSync(temporary, original)
      renameSync(temporary, OPENCODE_USER_FILE)
      rmSync(OPENCODE_USER_BACKUP, { force: true })
      openCodePublished = false
      return true
    }
    if (!existsSync(OPENCODE_USER_FILE)) {
      // Nothing of ours is left to withdraw: stop treating the file as owned.
      openCodePublished = false
      return false
    }
    let raw
    try { raw = readFileSync(OPENCODE_USER_FILE, 'utf8') } catch { return false }
    let document
    try {
      document = JSON.parse(raw)
    } catch {
      const jsonc = parseOpenCodeJsonc(raw)
      if (!jsonc.ok || jsonc.hasComments) {
        console.warn(`[llm-router] OpenCode config ${OPENCODE_USER_FILE} could not be parsed during restore; leaving it untouched.`)
        return false
      }
      document = jsonc.value
    }
    if (!document || typeof document !== 'object') return false
    let changed = false
    if (document.provider && typeof document.provider === 'object' && 'orca-router' in document.provider) {
      delete document.provider['orca-router']
      changed = true
    }
    if (document.providers && typeof document.providers === 'object' && 'orca-router' in document.providers) {
      delete document.providers['orca-router']
      changed = true
    }
    for (const key of ['model', 'small_model']) {
      if (typeof document[key] === 'string' && document[key].startsWith('orca-router/')) {
        delete document[key]
        changed = true
      }
    }
    if (!changed) {
      openCodePublished = false
      return false
    }
    // If the file was created by us and holds nothing else, remove it entirely.
    const unrelated = Object.keys(document).filter((key) => !['$schema', 'disabled_providers', 'provider', 'providers'].includes(key))
    const emptyProvider = (!document.provider || Object.keys(document.provider).length === 0)
      && (!document.providers || Object.keys(document.providers).length === 0)
    if (!unrelated.length && emptyProvider) {
      rmSync(OPENCODE_USER_FILE, { force: true })
      openCodePublished = false
      return true
    }
    const temporary = `${OPENCODE_USER_FILE}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`)
    renameSync(temporary, OPENCODE_USER_FILE)
    openCodePublished = false
    return true
  } catch {
    // A failed restore (for example a locked file) keeps ownership so the next
    // sync retries; the flag is not a claim that the block is gone.
    return false
  }
}

async function storageGet(orca, key) {
  try {
    return { ok: true, value: (await orca.storage.get(key)) ?? null }
  } catch (error) {
    return { ok: false, value: null, error }
  }
}

async function storageDelete(orca, key) {
  try {
    if (typeof orca?.storage?.delete === 'function') await orca.storage.delete(key)
    else if (typeof orca?.storage?.set === 'function') await orca.storage.set(key, null)
  } catch {
    /* best-effort cleanup */
  }
}

function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value))
}

// Orca's panel bridge validates every handler result with z.json(), which
// rejects an object that owns an `undefined` value even though JSON.stringify
// would drop it. Normalize every panel handler result at the registration
// boundary so a single handler returning an unset field cannot break the panel.
function panelSafe(value) {
  if (value === undefined) return null
  const safe = jsonSafe(value)
  return safe === undefined ? null : safe
}

export function registerPanel(orca, name, handler) {
  // `plugin.request(name)` without data hands the handler null; handlers that
  // destructure their input need an empty object, not null.
  orca.panels.handle(name, async (...args) => panelSafe(await handler(...(args.length && args[0] == null ? [{}] : args))))
}

async function hostCall(orca, method, params) {
  try {
    return await orca.host.call(method, params)
  } catch {
    return null
  }
}

// Verify a web-chat credential with a cheap real upstream call. Used both when
// credentials are captured and by the panel's Test action.
async function probeWebChat(transport, creds) {
  const fetchFn = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10000) })
  try {
    const client = transport === 'deepseek-web'
      ? new DeepSeekWebTransport({ creds, fetchFn })
      : new QwenWebTransport({ creds, fetchFn })
    const ok = await client.probe()
    return { ok: Boolean(ok), message: ok ? 'verified' : 'auth check returned no result' }
  } catch (probeError) {
    return { ok: false, message: String(probeError?.message ?? probeError) }
  }
}

// The vault key a web-chat credential lives under. A provider that already
// exists keeps its own key (the user may have renamed it); otherwise derive it
// from the provider's transport, then from the transport the caller resolved.
// Never fall back to another provider's transport — the old `deepseek-web`
// default is what overwrote a different account's stored session.
// A default-shaped key (`webchat:<transport>:auth`) naming another transport is
// that leftover damage, not a user-chosen name, so it is not trusted.
function isForeignWebChatSecret(secretKey, transport) {
  const match = /^webchat:([^:]+):auth$/.exec(String(secretKey ?? ''))
  return Boolean(match && transport && match[1] !== transport)
}
export function webchatSecretKey(target, transport = null) {
  const resolved = target?.transport || transport
  if (!resolved) throw new Error('webchatSecretKey requires a web-chat transport')
  const keys = target?.keys ?? []
  const key = keys.find((k) => k.enabled !== false) ?? keys[0]
  if (key?.secretKey && !isForeignWebChatSecret(key.secretKey, resolved)) return key.secretKey
  return `webchat:${resolved}:auth`
}

// Web-chat credentials are stored as a JSON string in the vault. The transports
// and status checks consume an object, so parse those secrets on load — plain
// API keys stay untouched strings.
function parseCachedSecret(secretKey, value) {
  if (typeof value !== 'string' || !secretKey?.startsWith('webchat:')) return value
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* not JSON — keep the raw value */ }
  return value
}

async function refreshSecrets(orca) {
  secretsCache.clear()
  for (const provider of config?.providers ?? []) {
    for (const key of provider.keys ?? []) {
      try {
        const value = (await orca.secrets.get(key.secretKey)) ?? null
        if (value) secretsCache.set(key.secretKey, parseCachedSecret(key.secretKey, value))
      } catch {
        /* unreadable store: leave the slot empty, requests fall back to the caller's key */
      }
    }
  }
  for (const key of config?.clientKeys ?? []) {
    try {
      const value = (await orca.secrets.get(key.secretKey)) ?? null
      if (value) secretsCache.set(key.secretKey, parseCachedSecret(key.secretKey, value))
    } catch {
      /* as above */
    }
  }
}

// Provider-reported quota is fetched per credential, not per provider: a plan
// key can have its own rolling window. The cache keeps the 5-second panel poll
// from hammering usage endpoints; each key is refreshed at most once a minute.
async function providerKeyUsage(provider, { force = false } = {}) {
  const usageFetch = resolveUsageFetch(provider)
  const connectors = usageFetch?.enabled === false ? [] : (usageFetch?.connectors ?? [])
  if (!connectors.length) return { provider: provider.name, keys: [], reason: 'no-endpoint' }
  const pool = (provider.keys ?? []).filter((key) => key.secretKey)
  if (!pool.length) return { provider: provider.name, keys: [], reason: 'no-keys' }
  const meteredProvider = usageFetch === provider.usageFetch ? provider : { ...provider, usageFetch }
  const now = Date.now()
  if (keyUsageCache.size > 1000) {
    for (const [id, entry] of keyUsageCache) if (now - entry.at > KEY_USAGE_TTL_MS) keyUsageCache.delete(id)
  }
  const keys = await Promise.all(pool.map(async (key) => {
    const cacheKey = `${provider.name}\u0000${key.secretKey}`
    const cached = keyUsageCache.get(cacheKey)
    if (!force && cached && now - cached.at < KEY_USAGE_TTL_MS) return cached.value
    let value
    try {
      const result = await fetchProviderUsage(meteredProvider, {
        getSecret: (secretKey) => secretsCache.get(secretKey) ?? null,
        secretKey: key.secretKey
      })
      value = {
        id: key.id,
        secretKey: key.secretKey,
        enabled: key.enabled !== false,
        status: result.status,
        meters: result.meters,
        errors: result.errors,
        fetchedAt: now
      }
    } catch (error) {
      value = {
        id: key.id,
        secretKey: key.secretKey,
        enabled: key.enabled !== false,
        status: 'error',
        meters: [],
        errors: [{ message: String(error?.message ?? error) }],
        fetchedAt: now
      }
    }
    keyUsageCache.set(cacheKey, { at: now, value })
    return value
  }))
  return { provider: provider.name, keys }
}

function normalizeUsageMeter(meter, index) {
  if (!meter || typeof meter !== 'object') return null
  const mapped = {
    id: String(meter.id ?? `meter-${index + 1}`),
    kind: meter.kind === 'quota' ? 'quota' : 'balance',
    label: String(meter.label ?? meter.id ?? 'Usage'),
    ...(meter.limit != null ? { limit: meter.limit } : {}),
    ...(meter.used != null ? { used: meter.used } : {}),
    ...(meter.remaining != null ? { remaining: meter.remaining } : {}),
    ...(meter.unit != null ? { unit: String(meter.unit) } : {}),
    ...(meter.window != null ? { window: String(meter.window) } : {}),
    ...(meter.resetAt != null ? { resetAt: String(meter.resetAt) } : {})
  }
  if (mapped.limit == null && mapped.used == null && mapped.remaining == null) return null
  return mapped
}

function normalizeUsageMethod(value) {
  const text = String(value ?? '').trim().toUpperCase()
  return text === 'POST' ? 'POST' : text === 'GET' ? 'GET' : undefined
}

// Panel saves only: accept the connector shape the panel builds, trim it, and
// drop anything the usage reader cannot use.
export function normalizeUsageFetchInput(value, previous) {
  if (!value || typeof value !== 'object') return undefined
  const previousConnectors = Array.isArray(previous?.connectors) ? previous.connectors : []
  const connectors = (Array.isArray(value.connectors) ? value.connectors : [])
    .map((connector, index) => {
      const endpoint = String(connector?.endpoint ?? '').trim()
      if (!/^https?:\/\//i.test(endpoint)) return null
      const meters = (Array.isArray(connector?.mapping?.meters) ? connector.mapping.meters : [])
        .map((meter, meterIndex) => normalizeUsageMeter(meter, meterIndex))
        .filter(Boolean)
      if (!meters.length) return null
      const id = String(connector.id ?? `connector-${index + 1}`)
      // A panel payload without a method must not silently downgrade a POST
      // connector (e.g. OceanToken) to GET.
      const prior = previousConnectors.find((entry) => String(entry?.id ?? '') === id) ?? previousConnectors[index]
      const method = normalizeUsageMethod(connector.method) ?? normalizeUsageMethod(prior?.method) ?? 'GET'
      return {
        id,
        type: connector.type ?? 'http-json',
        endpoint,
        auth: connector.auth === 'none' ? 'none' : 'provider-api-key',
        method,
        ...(connector.headers && typeof connector.headers === 'object' ? { headers: connector.headers } : {}),
        ...(connector.body != null ? { body: connector.body } : {}),
        mapping: { meters }
      }
    })
    .filter(Boolean)
  if (!connectors.length) return undefined
  return { enabled: value.enabled !== false, connectors }
}

// Which global publishers the switches ask for: Codex and the OpenCode user
// config, plus every other agent whose "Write global config" switch is on.
// This is intent only; `syncGlobalAgentConfig` publishes it while the gateway
// is running and withdraws it otherwise.
export function globalPublishFlags(current = config, state = settings) {
  const on = state?.enabled === true
  const outside = state?.routeOutsideOrca === true
  return {
    codex: on && (outside || codexProfileRouted(current)),
    opencode: on && (outside || openCodeProfileRouted(current)),
    others: on && enabledAgentIds(current).size > 0
  }
}

async function refreshSettings(orca) {
  const was = globalPublishFlags()
  try {
    const live = await orca.settings.get()
    if (live && typeof live === 'object') {
      settings = {
        enabled: live.enabled ?? true,
        routeOutsideOrca: live.routeOutsideOrca === true,
        port: live.port ?? 18080,
        bindHost: live.bindHost ?? '127.0.0.1',
        timeoutMs: live.timeoutMs ?? 600000,
        retries: live.retries ?? 2,
        baseDelayMs: live.baseDelayMs ?? 200
      }
    }
  } catch {
    /* keep cache: hook must stay synchronous */
  }
  // Turning a switch off removes the matching global block; turning one on
  // publishes it again. The Agents tab toggle controls OpenCode, the opt-in
  // setting controls Codex and can also force OpenCode on; the gateway switch
  // covers every other agent that writes its own global config.
  const now = globalPublishFlags()
  if (was.codex !== now.codex || was.opencode !== now.opencode || was.others !== now.others) {
    await syncGlobalAgentConfig(orca, config).catch(reportCodexConfigFailure('sync'))
  }
}

function effectiveConfig() {
  return {
    ...config,
    port: settings.port,
    bindHost: settings.bindHost,
    timeoutMs: settings.timeoutMs,
    retries: settings.retries,
    baseDelayMs: settings.baseDelayMs
  }
}

async function announce(orca, running, port) {
  await hostCall(orca, 'statusBar.update', {
    id: STATUS_BAR_ID,
    text: running ? `router:${port}` : 'router:off',
    tone: running ? 'success' : 'warning',
    icon: 'zap'
  })
}

function gatewayAddress() {
  const host = boundAddress?.host ?? settings.bindHost
  const port = boundAddress?.port ?? settings.port
  return `http://${host}:${port}`
}

async function ensureRunning(orca) {
  if (sidecar?.status().running) {
    await syncGlobalAgentConfig(orca, config)
    return
  }
  try {
    boundAddress = await sidecar.start(settings.bindHost, settings.port)
    diagnosticsLog('info', `gateway listening on http://${boundAddress.host}:${boundAddress.port}`)
    await announce(orca, true, boundAddress.port)
    await syncGlobalAgentConfig(orca, config)
  } catch (error) {
    diagnosticsLog('error', `sidecar failed to start: ${error?.message ?? error}`)
    // The gateway never came up, so the global writes must not be left behind.
    // Taking the restore path directly keeps this from depending on `running`.
    const restored = await restoreGlobalAgentConfig(orca).catch(reportCodexConfigFailure('remove'))
    if (storeOwnsConfig) restoreAgentConfigs()
    codexConfigLog(
      'error',
      `codex config: gateway failed to start, ` +
      `${restored?.codex ? 'removed the managed Codex profile' : 'no managed Codex profile removed'}: ` +
      `${error?.message ?? error}`
    )
    await hostCall(orca, 'notifications.show', {
      title: 'Orca LLM Router',
      body: `Sidecar failed to start: ${error?.message ?? error}`
    })
  }
}

async function stopSidecar(orca) {
  await sidecar?.stop?.().catch(() => {})
  diagnosticsLog('info', 'gateway stopped')
  boundAddress = null
  // Stopping is explicit: nothing may keep pointing at a closed port, so take
  // the restore path directly instead of inferring it from the stopped sidecar.
  await restoreGlobalAgentConfig(orca).catch(reportCodexConfigFailure('remove'))
  if (storeOwnsConfig) restoreAgentConfigs()
  await announce(orca, false, settings.port)
}

function validateConfig(next) {
  if (!Array.isArray(next?.providers)) return 'providers must be an array'
  // Without a synced catalog every catalog-only preset id looks unknown, so
  // only a loaded catalog can tell a removed preset from a valid one.
  const catalogLoaded = Object.keys(modelsDevCatalog).length > 0
  const names = new Set()
  const presets = new Set()
  for (const provider of next.providers) {
    if (!provider?.name) return 'each provider needs a name'
    const name = String(provider.name).trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-')
    if (names.has(name)) return `provider ${name} appears more than once`
    names.add(name)
    // A preset is one provider per preset id, regardless of the display name
    // picked when it was added (OpenCode's existing-provider-ID rule).
    if (provider.type === 'preset' && provider.preset) {
      if (presets.has(provider.preset)) return `preset ${provider.preset} is added more than once`
      presets.add(provider.preset)
    }
    if (provider.preset && catalogLoaded && !presetFor(provider.preset, modelsDevCatalog)) {
      return `provider ${provider.name} names unknown preset ${provider.preset}`
    }
    // Preset providers resolve their URL from models.dev and web-chat
    // providers have no URL at all; only custom providers carry one.
    if (!provider.baseUrl && !provider.endpoints?.length && !provider.preset && !provider.transport) return `provider ${provider.name} needs a baseUrl`
  }
  if (!Array.isArray(next?.routes)) return 'routes must be an array'
  if (!Array.isArray(next?.policies)) return 'policies must be an array'
  if (!Array.isArray(next?.clientKeys)) return 'clientKeys must be an array'
  if (!Array.isArray(next?.agentProfiles)) return 'agentProfiles must be an array'
  if (next.aliases && typeof next.aliases !== 'object') return 'aliases must be an object'
  return null
}

async function mergeSecretsIntoConfig(next, previous, preserveMissingKeys = true) {
  // Panel saves carry no secret values; keep the stored key pools when the
  // incoming entry omits them so saving routes never drops keys. Intentional
  // removals (the key handlers) clear the pool explicitly, so they opt out.
  for (const provider of next.providers) {
    const prior = previous.providers.find((item) => item.name === provider.name)
    if (preserveMissingKeys && (!provider.keys || provider.keys.length === 0) && prior?.keys?.length) {
      provider.keys = prior.keys
    }
    provider.keys = provider.keys ?? []
  }
  const priorClientKeys = previous.clientKeys ?? []
  for (const key of next.clientKeys) {
    if (!key.secretKey) {
      const priorKey = priorClientKeys.find((item) => item.id === key.id)
      key.secretKey = priorKey?.secretKey
    }
  }
}

// Report chains that were just converted into routes. The panel shows
// the same entries from config.migration; this keeps the worker log useful
// when a config arrives through import or an older build.
function logMigrationSummary(previous, next) {
  const key = (entry) => `${entry.kind}:${entry.from}:${entry.to}`
  const before = new Set((previous?.migration ?? []).map(key))
  for (const entry of next?.migration ?? []) {
    if (before.has(key(entry))) continue
    console.info(
      `[llm-router] migrated ${entry.kind} '${entry.from}' to route '${entry.to}'` +
      ` (${entry.targets?.length ?? 0} target(s))${entry.note ? `: ${entry.note}` : ''}`
    )
  }
}

async function persistConfig(orca, next, options = {}) {
  const previous = config
  const normalized = normalizeConfig(next)
  await mergeSecretsIntoConfig(normalized, config, options.preserveMissingKeys !== false)
  // Provider and key switches are independent; usability is derived at
  // resolve time (worker/sidecar.mjs providerUsable), not stored back here.
  config = jsonSafe(dropModelsDevWindows(applyPresetUrls(normalizeConfig(normalized), modelsDevCatalog)))
  logMigrationSummary(previous, config)
  // Preset providers keep no base URL in the config file.
  await orca.storage.set(CONFIG_KEY, jsonSafe(stripPresetUrls(config)))
  storeOwnsConfig = true
  await refreshSecrets(orca)
  // Keep the global Codex/OpenCode configs in sync with provider, key, and
  // Agents tab changes. Otherwise this clears any stale global block left by
  // an older version.
  await syncGlobalAgentConfig(orca, config)
  return config
}

// Serialize runtime snapshots so a slow write cannot be overwritten by a newer
// one landing out of order. Storage failures are swallowed: usage tracking is
// best-effort and must never break routing or panel requests.
function persistRuntime(orca, snapshot) {
  runtimeWrite = runtimeWrite
    .then(() => orca.storage.set(RUNTIME_KEY, snapshot))
    .catch(() => {})
  return runtimeWrite
}

// --- Persisted request logs -------------------------------------------------
// These are opt-in and separate from the runtime snapshot: only sanitized
// entries reach storage, so captured bodies/headers are never persisted.
function persistSavedLogs() {
  if (!activeOrca) return
  logsDirty = false
  lastLogPersistAt = Date.now()
  logWrite = logWrite
    .then(() => activeOrca.storage.set(LOGS_KEY, persistedLogs))
    .catch(() => {})
  return logWrite
}

function markSavedLogsDirty() {
  if (config?.persistLogs !== true || !activeOrca) return
  logsDirty = true
  if (Date.now() - lastLogPersistAt >= LOGS_PERSIST_THROTTLE_MS) {
    persistSavedLogs()
    return
  }
  if (logFlushTimer == null && typeof setTimeout === 'function') {
    logFlushTimer = setTimeout(() => {
      logFlushTimer = null
      if (logsDirty) persistSavedLogs()
    }, LOGS_PERSIST_THROTTLE_MS)
    logFlushTimer.unref?.()
  }
}

function rememberLog(entry) {
  if (config?.persistLogs !== true) return
  const safe = panelLogEntry(entry)
  if (!safe) return
  persistedLogs.push(safe)
  if (persistedLogs.length > MAX_PERSISTED_LOGS) {
    persistedLogs.splice(0, persistedLogs.length - MAX_PERSISTED_LOGS)
  }
  markSavedLogsDirty()
}

function clearSavedLogs() {
  persistedLogs = []
  logsDirty = false
  if (logFlushTimer != null) {
    clearTimeout(logFlushTimer)
    logFlushTimer = null
  }
  persistSavedLogs()
}

/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  activeOrca = orca
  // A sync left over from a previous activation must not answer this one.
  modelsDevSync = null
  const stored = await storageGet(orca, CONFIG_KEY)
  // Decide before activation writes the default back: a host that looked empty
  // or unreadable is not an installed plugin and must leave the user's real
  // agent configs alone.
  const hasStoredConfig = stored.ok && Boolean(stored.value && (stored.value.providers || stored.value.upstreams))
  storeOwnsConfig = hasStoredConfig
  skippedHostLogged = false
  // Ownership starts with this activation: a block an earlier activation (or
  // another process) published is not ours to withdraw.
  publishedCodexPaths.clear()
  openCodePublished = false
  const storedRuntime = await storageGet(orca, RUNTIME_KEY)
  modelsDevCatalog = await readModelsDevCatalog(orca)
  priceCatalog = createPriceCatalog(priceEntriesFromModelsDev(modelsDevCatalog))
  // Never replace what the store holds just because a read failed: a transient
  // error at activation used to overwrite an imported config with the default.
  if (hasStoredConfig) {
    config = jsonSafe(applyPresetUrls(normalizeConfig(stored.value), modelsDevCatalog))
  } else {
    config = jsonSafe(applyPresetUrls(normalizeConfig(structuredClone(DEFAULT_CONFIG)), modelsDevCatalog))
  }
  // Windows an older build copied out of models.dev are resolved from the
  // stored catalog now, so drop those copies from the config.
  config = jsonSafe(dropModelsDevWindows(config))
  logMigrationSummary(stored.ok ? stored.value : null, config)
  // Preset providers keep no base URL in the config file.
  if (stored.ok) await orca.storage.set(CONFIG_KEY, jsonSafe(stripPresetUrls(config))).catch(() => {})
  await refreshSettings(orca)
  await refreshSecrets(orca)
  diagnosticsLog('info', `runtime node=${process.versions.node} electron=${process.versions.electron ?? '-'} fetch=${describeFetch(globalThis.fetch)} timeoutMs=${config.timeoutMs} retries=${config.retries} vpnServers=${config.vpnServers?.length ?? 0} handles=${describeActiveHandles()}`)

  // Older versions added a web-chat provider as soon as "Add provider" was
  // pressed, even with no credentials. Drop those orphans so the provider list
  // only contains web accounts that actually have a verified secret.
  {
    const kept = config.providers.filter((provider) => {
      if (!isWebChatTransport(provider)) return true
      const key = (provider.keys ?? []).find((k) => k.enabled !== false) ?? (provider.keys ?? [])[0]
      const secretKey = key?.secretKey || `webchat:${provider.transport}:auth`
      return webchatConfigured(provider, secretsCache.get(secretKey))
    })
    if (kept.length !== config.providers.length) {
      config = jsonSafe(normalizeConfig({ ...config, providers: kept }))
      await orca.storage.set(CONFIG_KEY, jsonSafe(stripPresetUrls(config))).catch(() => {})
    }
  }

  // Restore previously saved logs only when the toggle is on. Storage entries
  // were already sanitized on the way out, but filter defensively on the way in.
  persistedLogs = []
  if (config.persistLogs === true) {
    const storedLogs = await storageGet(orca, LOGS_KEY)
    if (storedLogs.ok && Array.isArray(storedLogs.value)) {
      persistedLogs = storedLogs.value
        .filter((entry) => entry && typeof entry.at === 'number' && Number.isFinite(entry.status))
        .slice(-MAX_PERSISTED_LOGS)
        .map((entry) => panelLogEntry(entry))
        .filter(Boolean)
    }
  }

  sidecar = createSidecar({
    getConfig: effectiveConfig,
    getSecret: (secretKey) => secretsCache.get(secretKey) ?? null,
    getPriceCatalog: () => priceCatalog,
    getModelLimits: modelsDevLimitsForProvider,
    getModelName: modelsDevNameForProvider,
    getModelProtocols: modelsDevProtocolsForProvider,
    getModelRoute: modelsDevRouteForProvider,
    fetchImpl: observedFetch.fetch,
    observeFetch: observedFetch.observe,
    initialState: storedRuntime.ok ? storedRuntime.value : null,
    persistState: (snapshot) => persistRuntime(orca, snapshot),
    onLog: (entry) => {
      try {
        const sanitized = panelLogEntry(entry)
        if (sanitized) orca.panels.post('router.log', { entry: sanitized })
      } catch {
        /* no panel open */
      }
      rememberLog(entry)
      logRequestFailure(entry)
    }
  })
  // A periodic flush catches the tail of a burst; deactivate() flushes the
  // final state. The sidecar throttles on-change writes in between.
  if (runtimeFlushTimer == null && typeof setInterval === 'function') {
    runtimeFlushTimer = setInterval(() => sidecar?.flushRuntime?.(), RUNTIME_FLUSH_INTERVAL_MS)
    runtimeFlushTimer.unref?.()
  }

  if (settings.enabled) await ensureRunning(orca)
  else await announce(orca, false, settings.port)
  // A previous run or an older version may have left the global Codex block
  // or OpenCode provider behind. With the opt-in off this clears them; with it
  // on the current provider/catalog is (re)published.
  await syncGlobalAgentConfig(orca, config).catch(reportCodexConfigFailure('sync'))
  refreshModelsDev(orca)
  // Like OpenCode's hourly models.dev schedule: preset base URLs come from the
  // catalog, so keep it fresh while the plugin is active.
  if (typeof setInterval === 'function') {
    // A second activate (without deactivate) must not leave the old interval
    // bound to the previous orca handle.
    if (modelsDevTimer != null) clearInterval(modelsDevTimer)
    modelsDevTimer = setInterval(() => refreshModelsDev(orca), MODELS_DEV_TTL_MS)
    modelsDevTimer.unref?.()
  }

  // --- panel requests ---
  registerPanel(orca, 'router.status', async () => {
    await refreshSettings(orca)
    const status = sidecar.status()
    const source = config?.persistLogs === true ? persistedLogs : (sidecar.logs || [])
    let logs = source.slice(-50).map(panelLogEntry).filter(Boolean)
    let payload = jsonSafe({
      ...status,
      agents: agentRoutes(),
      modelOrder: normalizeConfig(config).modelOrder ?? [],
      modelChoices: routerModelEntriesView(config, modelsDevNameForProvider).map((entry) => ({ id: entry.selector, name: entry.name || entry.selector })),
      logs
    })
    let serialized = JSON.stringify(payload)
    if (serialized.length > 750_000) {
      logs = logs.slice(-20)
      payload = jsonSafe({
        ...status,
        agents: agentRoutes(),
        modelOrder: normalizeConfig(config).modelOrder ?? [],
        modelChoices: routerModelEntriesView(config, modelsDevNameForProvider).map((entry) => ({ id: entry.selector, name: entry.name || entry.selector })),
        logs
      })
      serialized = JSON.stringify(payload)
      if (serialized.length > 750_000) {
        payload = jsonSafe({ ...status, agents: agentRoutes(), logs: [] })
      }
    }
    return payload
  })
  registerPanel(orca, 'router.start', async () => {
    await refreshSettings(orca)
    await ensureRunning(orca)
    return { running: sidecar.status().running, port: sidecar.status().port }
  })
  registerPanel(orca, 'router.stop', async () => {
    await stopSidecar(orca)
    return { running: false }
  })
  registerPanel(orca, 'router.restart', async () => {
    await stopSidecar(orca)
    await refreshSettings(orca)
    await ensureRunning(orca)
    return { running: sidecar.status().running, port: sidecar.status().port }
  })
  registerPanel(orca, 'router.test', async () => testProviders())
  registerPanel(orca, 'router.testProvider', async ({ provider: name }) => testProviders(name))
  registerPanel(orca, 'router.webchat.setup', async ({ transport }) => {
    const { transport: resolved } = authTransportFor(transport)
    if (!resolved) throw new Error(`unknown web-chat transport: ${transport}`)
    const existing = config.providers.find((item) => item.transport === resolved)
    if (existing) return { ok: true, provider: existing.name, created: false, secretKey: webchatSecretKey(existing, resolved) }
    const secretKey = `webchat:${resolved}:auth`
    const provider = createWebChatProvider(resolved, secretKey)
    if (!provider) throw new Error(`unknown web-chat preset: ${resolved}`)
    const next = structuredClone(config)
    next.providers.push(provider)
    await persistConfig(orca, next)
    return { ok: true, provider: provider.name, created: true, secretKey }
  })
  registerPanel(orca, 'router.webchat.resetSession', async ({ provider, affinityKey, keyIdentity: kid, all }) => {
    const transport = authTransportFor(provider).transport
    // An unknown name must not fall back to deepseek-web and wipe its sessions.
    if (!transport) return { ok: true, removed: all ? 0 : false, key: '' }
    if (all) {
      const removed = typeof sidecar?.resetWebChatSessionsByTransport === 'function'
        ? sidecar.resetWebChatSessionsByTransport(transport) : 0
      return { ok: true, removed, key: `webchat:${transport}:*` }
    }
    const key = `webchat:${transport}:${affinityKey || 'anon'}:${kid || ''}`
    const removed = typeof sidecar?.resetWebChatSession === 'function' ? sidecar.resetWebChatSession(key) : false
    return { ok: true, removed, key }
  })
  registerPanel(orca, 'router.webchat.sessions', async () => {
    const list = typeof sidecar?.webchatSessions?.list === 'function' ? sidecar.webchatSessions.list() : []
    return { ok: true, sessions: list }
  })
  // --- web-chat auth: native Chrome/CDP login capture + paste fallback -------
  const authProfilesRoot = () => join(tmpdir(), 'orca-router-webchat')
  const authTransportFor = (name) => {
    // The panel addresses a web-chat service by its transport id, so match on
    // transport first: a user provider that happens to share that id must not
    // be mistaken for the web-chat one, and a renamed web-chat provider is
    // still found by its transport. A provider name only matches a web-chat
    // provider.
    const isTransportId = Boolean(name) && isWebChatTransport({ transport: name })
    const target = isTransportId
      ? config.providers.find((item) => item.transport === name) ?? null
      : name
        ? config.providers.find((item) => item.name === name && isWebChatTransport(item)) ?? null
        : null
    const transport = target?.transport || (isTransportId ? name : null)
    return { target, transport }
  }
  const closeAuthBrowser = async (session) => {
    if (!session) return
    // Always drop the page CDP connection; it holds the header event buffer.
    try { session.cdp?.close?.() } catch { /* noop */ }
    session.cdp = null
    if (session.mode === 'attach' || !session.port) return
    // Only the child this plugin spawned may be killed. A port can be reused by
    // a browser the user started, so never send Browser.close by port.
    try { session.child?.kill?.('SIGTERM') } catch { /* already gone */ }
    await new Promise((r) => setTimeout(r, 500))
    if (session.profileDir) removeProfileSafely(session.profileDir)
  }
  const ensureWebChatKey = async (transport, secretKey) => {
    // The provider is addressed by transport: a renamed provider (or one that
    // shares its name with another provider) must still get the key.
    const provider = config.providers.find((item) => item.transport === transport)
    if (!provider) return
    // Re-authenticating (capture or paste) replaces the credential, so any mark
    // from the previous one — usually `auth` — has to go with it, including a
    // stale foreign key name left by the old fallback.
    sidecar?.clearKeyBlock?.(provider.name, secretKey)
    for (const key of provider.keys ?? []) {
      if (isForeignWebChatSecret(key.secretKey, transport)) sidecar?.clearKeyBlock?.(provider.name, key.secretKey)
    }
    const next = structuredClone(config)
    const t = next.providers.find((item) => item.transport === transport)
    if (!t) return
    t.keys = t.keys ?? []
    let changed = false
    // Repair keys still pointing at another transport's default secret (the old
    // deepseek-web fallback's damage): keep one key on this transport's secret
    // and drop any extra stale references.
    const stale = t.keys.filter((key) => isForeignWebChatSecret(key.secretKey, transport))
    if (stale.length) {
      const kept = t.keys.filter((key) => !stale.includes(key))
      if (kept.some((key) => key.secretKey === secretKey)) {
        t.keys = kept
      } else {
        stale[0].secretKey = secretKey
        t.keys = [...kept, stale[0]]
      }
      changed = true
    }
    for (const key of t.keys) {
      if (key.secretKey === secretKey && key.enabled === false) {
        key.enabled = true
        changed = true
      }
    }
    if (!t.keys.some((k) => k.secretKey === secretKey)) {
      t.keys.push({ id: 'auth', secretKey, enabled: true })
      changed = true
    }
    if (changed) await persistConfig(orca, next)
  }
  // Provider names are identities everywhere else in the config, so a web-chat
  // provider must not take a name another provider already owns.
  const createWebChatProvider = (transport, secretKey) => {
    const first = providerFromPreset(transport, { apiKeySecretKey: secretKey })
    if (!first) return null
    let provider = first
    for (let n = 2; config.providers.some((item) => item.name === provider.name); n += 1) {
      provider = providerFromPreset(transport, { name: `${first.name}-${n}`, apiKeySecretKey: secretKey })
    }
    return provider
  }
  // A web-chat provider is created only AFTER its credentials were captured and
  // verified with a real upstream call — never just because "Add provider" was
  // pressed. The preset supplies the model catalog; the key points to the vault.
  const ensureWebChatProvider = async (transport, secretKey) => {
    const existing = config.providers.find((item) => item.transport === transport)
    if (existing) return existing.name
    const provider = createWebChatProvider(transport, secretKey)
    if (!provider) return null
    const next = structuredClone(config)
    next.providers.push(provider)
    await persistConfig(orca, next)
    return provider.name
  }
  const summarizeAuth = (auth) => ({
    token: auth.token ? `OK (${auth.token.length} chars)` : 'MISSING',
    cookie: auth.cookie ? `OK (${auth.cookiesCount ?? '?'} cookies)` : 'MISSING',
    hif: (auth.hif_dliq || auth.hif_leim) ? 'captured' : 'optional',
    bx: (auth.bx_umidtoken || auth.bx_ua || auth.bx_v) ? 'captured' : 'optional',
  })

  registerPanel(orca, 'router.webchat.auth.start', async ({ provider: name }) => {
    const { target, transport } = authTransportFor(name)
    if (!transport) throw new Error(`not a web-chat provider: ${name}`)
    const prior = authSessions.get(transport)
    if (prior) { await closeAuthBrowser(prior).catch(() => {}); authSessions.delete(transport) }
    // Starting a new login invalidates any previously stored session — clear it
    // so the UI cannot show "Connected" from stale credentials captured before
    // the user actually signed in. Auto-capture restores it after a real login.
    // Keep any existing credentials until the new ones are captured AND
    // verified — a failed reconnect must not leave the account disconnected.
    const started = await startAuthBrowser(transport, { profileRoot: authProfilesRoot() })
    // Attach the CDP session NOW, before the user logs in and sends the test
    // message. Network headers (bx-*, x-hif-*) must be observed at that moment;
    // connecting only at capture time would miss them entirely.
    const url = AUTH_PROVIDERS[transport].url
    const { cdp } = await connectPageTarget(started.port, url)
    authSessions.set(transport, { ...started, provider: name, cdp, startedAt: Date.now() })
    return { ok: true, ...publicAuthSession(started), secretKey: webchatSecretKey(target, transport) }
  })

  registerPanel(orca, 'router.webchat.auth.status', async ({ provider: name }) => {
    const { target, transport } = authTransportFor(name)
    const session = transport ? authSessions.get(transport) : null
    const secretKey = transport ? webchatSecretKey(target, transport) : ''
    const creds = secretsCache.get(secretKey)
    const configured = Boolean(target && webchatConfigured(target, creds))
    const parsed = typeof creds === 'string' ? (() => { try { return JSON.parse(creds) } catch { return null } })() : creds
    const headersCaptured = transport === 'qwen-web'
      ? Boolean(parsed?.bx_umidtoken || parsed?.bx_ua || parsed?.bx_v)
      : Boolean(parsed?.hif_dliq || parsed?.hif_leim)
    return {
      ok: true,
      configured,
      secretKey,
      headersCaptured,
      session: session ? { mode: session.mode, port: session.port, startedAt: session.startedAt } : null,
    }
  })

  registerPanel(orca, 'router.webchat.auth.capture', async ({ provider: name, secretKey, silent, attempts }) => {
    const { target, transport } = authTransportFor(name)
    if (!transport) throw new Error(`not a web-chat provider: ${name}`)
    const session = authSessions.get(transport)
    if (!session) throw new Error('no web-chat login session; start the login first')
    const url = AUTH_PROVIDERS[transport].url
    // Reuse the CDP connection opened at start so headers captured while the
    // user sent the test message are still available. For silent polling we
    // leave it open so later attempts see the same accumulated header buffer.
    let cdp = session.cdp
    if (!cdp) {
      ({ cdp } = await connectPageTarget(session.port, url))
      session.cdp = cdp
    }
    const { ok, auth } = await captureAuth(transport, {
      port: session.port,
      url,
      cdp,
      attempts: Number.isFinite(attempts) ? Math.max(1, Math.min(attempts, 20)) : 20,
      close: !silent,
      // Automatic capture must prove the user actually logged in; a manual
      // Capture credentials click is an explicit override.
      requireLiveSession: Boolean(silent),
    })
    const sk = secretKey && !isForeignWebChatSecret(secretKey, transport) ? secretKey : webchatSecretKey(target, transport)
    if (!ok || !auth) {
      if (silent) return { ok: false, secretKey: sk, summary: null }
      // A failed capture must not leave the closed/dead CDP object cached —
      // the next click reconnects to the still-open browser instead.
      cdp.close()
      session.cdp = null
      throw new Error(`no credentials captured. Log in to ${url} in the opened Chrome window, send one short message (e.g. "ok"), then capture again.`)
    }
    // Only accept credentials that actually work: make a real upstream call
    // with them before saving anything or adding the provider to the config.
    // Silent capture is polled every 2.5s while the browser stays open; the
    // Qwen probe creates a remote chat, so re-verifying on every poll would
    // leave an orphan chat behind each time. Throttle silent re-verification.
    const probeDue = !silent || Date.now() - (session.lastProbeAt ?? 0) >= 60_000
    const probe = probeDue ? await probeWebChat(transport, auth) : { ok: true, message: 'verified' }
    if (probeDue) session.lastProbeAt = Date.now()
    if (!probe.ok) {
      if (silent) return { ok: false, secretKey: sk, summary: null, reason: 'verification_failed', message: probe.message }
      cdp.close()
      session.cdp = null
      throw new Error(`Credentials were captured but could not be verified: ${probe.message}`)
    }
    await orca.secrets.set(sk, JSON.stringify(auth))
    secretsCache.set(sk, auth)
    await ensureWebChatProvider(transport, sk)
    if (target) await ensureWebChatKey(transport, sk)
    if (!silent) {
      // An explicit capture means "I'm done" — close the browser and session.
      await closeAuthBrowser(session).catch(() => {})
      authSessions.delete(transport)
    }
    // Silent (automatic) capture only refreshes the stored credentials: leave
    // the window and CDP session alive so the person can finish logging in or
    // send their test message, and later polls can pick up rotated headers.
    return { ok: true, secretKey: sk, summary: summarizeAuth(auth), verified: true }
  })

  registerPanel(orca, 'router.webchat.auth.cancel', async ({ provider: name }) => {
    const { transport } = authTransportFor(name)
    const session = transport ? authSessions.get(transport) : null
    if (session) { await closeAuthBrowser(session).catch(() => {}); authSessions.delete(transport) }
    return { ok: true }
  })

  registerPanel(orca, 'router.webchat.auth.paste', async ({ provider: name, json, secretKey }) => {
    const { target, transport } = authTransportFor(name)
    if (!transport) throw new Error(`not a web-chat provider: ${name}`)
    let parsed
    try { parsed = typeof json === 'string' ? JSON.parse(json) : json } catch { parsed = null }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('credentials must be a JSON object')
    const creds = transport === 'deepseek-web' ? normalizeDeepSeekCred(parsed) : normalizeQwenCred(parsed)
    if (!creds.token) throw new Error('credentials contain no token (look for "token", "access_token" or "userToken")')
    const probe = await probeWebChat(transport, creds)
    if (!probe.ok) throw new Error(`credentials could not be verified: ${probe.message}`)
    const sk = secretKey && !isForeignWebChatSecret(secretKey, transport) ? secretKey : webchatSecretKey(target, transport)
    await orca.secrets.set(sk, JSON.stringify(creds))
    secretsCache.set(sk, creds)
    await ensureWebChatProvider(transport, sk)
    if (target) await ensureWebChatKey(transport, sk)
    return { ok: true, secretKey: sk, verified: true, summary: summarizeAuth({ ...creds, cookiesCount: creds.cookie ? 1 : 0 }) }
  })

  registerPanel(orca, 'router.clearLogs', async () => {
    if (typeof sidecar?.clearLogs === 'function') sidecar.clearLogs()
    else sidecar.logs.length = 0
    clearSavedLogs()
    return { ok: true }
  })
  registerPanel(orca, 'router.usage', async ({ window } = {}) => sidecar.usage({ window: window ?? 'today' }))
  registerPanel(orca, 'router.presets', async () => ({
    // Web-chat presets are configured from the dedicated Web Chat tab, not the
    // generic preset picker (they have no base URL and need browser login).
    // baseUrl and defaultModels come from the synced models.dev catalog where
    // the preset follows it, else from the local preset.
    presets: allPresets(modelsDevCatalog)
      .filter((preset) => !preset.transport && presetSupported(preset) && presetRoutable(preset, modelsDevCatalog))
      .map((preset) => resolvedPreset(preset, modelsDevCatalog)),
    // Custom provider templates prefill the Custom provider form; they are
    // not presets and never touch models.dev.
    templates: CUSTOM_PROVIDER_TEMPLATES
  }))
  registerPanel(orca, 'router.presetModels', async ({ preset } = {}) => ({
    ok: true,
    ...catalogModelsForPreset(preset, modelsDevCatalog)
  }))
  registerPanel(orca, 'router.modelsDev.refresh', async () => {
    const result = await syncModelsDevWindows(orca, { force: true })
    if (!result.ok) {
      const error = new Error('the catalog fetch failed; the stored catalog is kept')
      error.code = 'upstream_error'
      throw error
    }
    if (result.changed) await syncGlobalAgentConfig(orca, config).catch(reportCodexConfigFailure('sync'))
    return { ok: true, changed: result.changed, providers: Object.keys(modelsDevCatalog).length }
  })
  registerPanel(orca, 'router.config.get', async () => jsonSafe({ config }))
  registerPanel(orca, 'router.config.save', async ({ config: next }) => {
    const problem = validateConfig(next)
    if (problem) {
      const error = new Error(problem)
      error.code = 'invalid_params'
      throw error
    }
    const wasPersisting = config?.persistLogs === true
    // The panel edits a snapshot taken before discovery. Merge the in-memory
    // window cache last so saving a model list cannot erase what a Fetch
    // models call just learned.
    const merged = {
      ...next,
      modelWindows: { ...(next?.modelWindows ?? {}), ...(config?.modelWindows ?? {}) },
      modelNames: { ...(next?.modelNames ?? {}), ...(config?.modelNames ?? {}) }
    }
    await persistConfig(orca, merged)
    if (config.persistLogs === true && !wasPersisting) {
      // Seed from the live buffer so enabling the toggle is immediate.
      persistedLogs = (sidecar?.logs ?? []).slice(-MAX_PERSISTED_LOGS)
        .map(panelLogEntry).filter(Boolean)
      logsDirty = true
      persistSavedLogs()
    } else if (config.persistLogs !== true && wasPersisting) {
      clearSavedLogs()
    }
    return { ok: true }
  })
  registerPanel(orca, 'router.config.export', async () => {
    const text = JSON.stringify(config, null, 2)
    const file = join(tmpdir(), 'llm-router-config.json')
    try { writeFileSync(file, text) } catch { /* non-fatal */ }
    return jsonSafe({ config, json: text, file })
  })
  registerPanel(orca, 'router.config.detectLocal', async () => {
    const detected = detectLocalRouterConfigs()
    return jsonSafe(detected)
  })
  registerPanel(orca, 'router.config.importLocal', async ({ source, path, merge = true, encryptionKey }) => {
    let converted
    try {
      if (source === 'both') {
        const detected = detectLocalRouterConfigs()
        if (!detected.ccr && !detected.omniroute) {
          throw new Error('Neither Claude Code Router nor OmniRoute installation was found')
        }
        const ccrTarget = detected.ccr?.path
        const omniTarget = detected.omniroute?.path
        const ccrResult = ccrTarget ? detectAndConvertConfig(ccrTarget, { catalog: modelsDevCatalog }) : null
        const omniResult = omniTarget ? detectAndConvertConfig(omniTarget, { encryptionKey, catalog: modelsDevCatalog }) : null
        if (ccrResult && omniResult) {
          const merged = mergeRouterConfigs(ccrResult.config, omniResult.config, ccrResult.secrets, omniResult.secrets)
          converted = { type: 'both', config: merged.config, secrets: merged.secrets }
        } else {
          converted = ccrResult || omniResult
        }
      } else if (source === 'ccr') {
        const detected = detectLocalRouterConfigs()
        const target = path || detected.ccr?.path
        if (!target) throw new Error('Claude Code Router installation not found')
        converted = detectAndConvertConfig(target, { catalog: modelsDevCatalog })
      } else if (source === 'omni') {
        const detected = detectLocalRouterConfigs()
        const target = path || detected.omniroute?.path
        if (!target) throw new Error('OmniRoute installation not found')
        converted = detectAndConvertConfig(target, { encryptionKey, catalog: modelsDevCatalog })
      } else {
        throw new Error(`Unknown source: ${source}`)
      }
    } catch (error) {
      const failure = new Error(`Import failed: ${error?.message ?? error}`)
      failure.code = 'invalid_params'
      throw failure
    }

    for (const entry of converted.secrets) {
      try { await orca.secrets.set(entry.secretKey, entry.value) } catch { /* ignore */ }
    }

    let targetConfig = converted.config
    if (merge && config?.providers?.length) {
      const merged = mergeRouterConfigs(config, converted.config)
      targetConfig = merged.config
    }

    const problem = validateConfig(targetConfig)
    if (problem) {
      const failure = new Error(problem)
      failure.code = 'invalid_params'
      throw failure
    }

    await persistConfig(orca, targetConfig)
    await refreshSecrets(orca)
    return {
      ok: true,
      importedFrom: converted.type,
      providers: targetConfig.providers.length,
      aliases: Object.keys(targetConfig.aliases || {}).length,
      merged: Boolean(merge && config?.providers?.length)
    }
  })
  registerPanel(orca, 'router.config.import', async ({ json, path, merge = false, encryptionKey }) => {
    let converted
    try {
      if (path) {
        converted = detectAndConvertConfig(path, { encryptionKey, catalog: modelsDevCatalog })
      } else if (json) {
        converted = detectAndConvertConfig(json, { encryptionKey, catalog: modelsDevCatalog })
      } else {
        const failure = new Error('No JSON content or file path provided')
        failure.code = 'invalid_params'
        throw failure
      }
    } catch (error) {
      const failure = new Error(`Import failed: ${error?.message ?? error}`)
      failure.code = 'invalid_params'
      throw failure
    }
    for (const entry of converted.secrets) {
      try { await orca.secrets.set(entry.secretKey, entry.value) } catch { /* ignore */ }
    }

    let targetConfig = converted.config
    if (merge && config?.providers?.length) {
      const merged = mergeRouterConfigs(config, converted.config)
      targetConfig = merged.config
    }

    const problem = validateConfig(targetConfig)
    if (problem) {
      const failure = new Error(problem)
      failure.code = 'invalid_params'
      throw failure
    }
    await persistConfig(orca, targetConfig)
    await refreshSecrets(orca)
    return {
      ok: true,
      importedFrom: converted.type,
      providers: targetConfig.providers.length,
      aliases: Object.keys(targetConfig.aliases || {}).length,
      merged: Boolean(merge && config?.providers?.length)
    }
  })
  registerPanel(orca, 'router.provider.addPreset', async ({ presetId, name, secretKey, value }) => {
    if (!presetSupported({ id: presetId })) {
      const error = new Error(`preset is not supported by this router: ${presetId}`)
      error.code = 'invalid_params'
      throw error
    }
    const provider = providerFromPreset(presetId, { name, apiKeySecretKey: secretKey, catalog: modelsDevCatalog })
    if (!provider) {
      const error = new Error(`unknown preset: ${presetId}`)
      error.code = 'invalid_params'
      throw error
    }
    // Preset identity is the preset id, not the provider name: renaming a
    // preset provider must not make the same preset addable a second time.
    if (provider.type === 'preset' && config.providers.some((item) => item.preset === provider.preset)) {
      const error = new Error(`preset already added: ${provider.preset}`)
      error.code = 'conflict'
      throw error
    }
    if (config.providers.some((item) => item.name === provider.name)) {
      const error = new Error(`provider already exists: ${provider.name}`)
      error.code = 'conflict'
      throw error
    }
    if (secretKey && value) {
      await orca.secrets.set(secretKey, value)
    }
    const next = structuredClone(config)
    next.providers.push(provider)
    await persistConfig(orca, next)
    return { ok: true, provider: provider.name }
  })
  registerPanel(orca, 'router.key.add', async ({ provider: name, secretKey, id, value, priority, weight, limits }) => {
    if (!secretKey) {
      const error = new Error('a key needs a secret name')
      error.code = 'invalid_params'
      throw error
    }
    if (!value) {
      const error = new Error('empty key value')
      error.code = 'invalid_params'
      throw error
    }
    const provider = config.providers.find((item) => item.name === name)
    if (!provider) {
      const error = new Error(`unknown provider: ${name}`)
      error.code = 'invalid_params'
      throw error
    }
    await orca.secrets.set(secretKey, value)
    // A new value for the same secret name is a new credential; an old verdict
    // about the previous one must not outlive it.
    sidecar?.clearKeyBlock?.(name, secretKey)
    const next = structuredClone(config)
    const target = next.providers.find((item) => item.name === name)
    target.keys = target.keys ?? []
    const existing = target.keys.find((item) => item.secretKey === secretKey)
    const metadata = {
      ...(existing ?? { id: id || secretKey, secretKey, enabled: true })
    }
    if (id) metadata.id = id
    if (Number.isFinite(Number(priority))) metadata.priority = Number(priority)
    if (Number.isFinite(Number(weight))) metadata.weight = Number(weight)
    if (limits && typeof limits === 'object' && !Array.isArray(limits)) metadata.limits = limits
    if (existing) Object.assign(existing, metadata)
    else target.keys.push(metadata)
    await persistConfig(orca, next)
    return { ok: true, id: metadata.id, secretKey }
  })
  registerPanel(orca, 'router.key.update', async ({ provider: name, secretKey, id, enabled, priority, weight, limits, value }) => {
    const next = structuredClone(config)
    const provider = next.providers.find((item) => item.name === name)
    if (!provider) {
      const error = new Error(`unknown provider: ${name}`)
      error.code = 'invalid_params'
      throw error
    }
    const key = (provider.keys ?? []).find((item) => item.secretKey === secretKey || (id && item.id === id))
    if (!key) {
      const error = new Error(`unknown key: ${secretKey}`)
      error.code = 'invalid_params'
      throw error
    }
    if (typeof enabled === 'boolean') key.enabled = enabled
    if (typeof id === 'string' && id.trim()) key.id = id.trim()
    if (typeof value === 'string' && value.trim()) {
      if (!key.secretKey) {
        const error = new Error('key has no secret name')
        error.code = 'invalid_params'
        throw error
      }
      await orca.secrets.set(key.secretKey, value.trim())
      // A replaced secret is a different credential: the old verdict is void.
      sidecar?.clearKeyBlock?.(name, key.secretKey)
    }
    if (enabled === true) sidecar?.clearKeyBlock?.(name, key.secretKey)
    if (Number.isFinite(Number(priority))) key.priority = Number(priority)
    if (typeof weight !== 'undefined' && Number.isFinite(Number(weight))) key.weight = Number(weight)
    if (limits && typeof limits === 'object' && !Array.isArray(limits)) key.limits = limits
    await persistConfig(orca, next)
    return { ok: true }
  })
  registerPanel(orca, 'router.key.remove', async ({ provider: name, secretKey, id }) => {
    const next = structuredClone(config)
    const provider = next.providers.find((item) => item.name === name)
    if (!provider) {
      const error = new Error(`unknown provider: ${name}`)
      error.code = 'invalid_params'
      throw error
    }
    const removed = (provider.keys ?? []).filter((item) => item.secretKey === secretKey || (id && item.id === id))
    provider.keys = (provider.keys ?? []).filter((item) => !(item.secretKey === secretKey || (id && item.id === id)))
    for (const key of removed) {
      if (key.secretKey) await orca.secrets.delete(key.secretKey).catch(() => {})
      if (key.secretKey) sidecar?.clearKeyBlock?.(name, key.secretKey)
    }
    await persistConfig(orca, next, { preserveMissingKeys: false })
    return { ok: true }
  })
  // Escape hatch for a credential that was topped up outside Orca: the mark is
  // a lease, but the person who paid should not have to wait for it.
  registerPanel(orca, 'router.keyBlock.clear', async ({ provider: name, secretKey, id }) => {
    // The panel sends both. A changed key may no longer answer to its old
    // secret name, so try each reference before giving up.
    const clear = (ref) => (ref ? sidecar?.clearKeyBlock?.(name, ref) === true : false)
    const cleared = clear(secretKey) || clear(id)
    return { ok: true, cleared }
  })
  registerPanel(orca, 'router.clientKeys.create', async ({ name, expiresAt, limits }) => {
    const id = `key-${Date.now().toString(36)}`
    const secretKey = `clientKeys.${id}`
    const value = `llmr-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
    await orca.secrets.set(secretKey, value)
    const next = structuredClone(config)
    next.clientKeys.push({ id, name: name || 'Client', secretKey, expiresAt, limits: limits ?? {}, enabled: true })
    await persistConfig(orca, next)
    return { ok: true, id, key: value, secretKey }
  })
  registerPanel(orca, 'router.clientKeys.revoke', async ({ id }) => {
    const next = structuredClone(config)
    next.clientKeys = next.clientKeys.filter((key) => key.id !== id)
    await persistConfig(orca, next)
    return { ok: true }
  })
  registerPanel(orca, 'router.discoverModels', async ({ provider: name, baseUrl, protocols, secretKey, value }) => {
    // Pull model ids without touching the stored config: the caller uses the
    // list to fill a textarea before saving. A provider name reuses its saved
    // endpoint + enabled key; a bare baseUrl/protocols is used for a form that
    // has not been saved yet.
    const target = name ? config.providers.find((item) => item.name === name) : null
    if (name && !target) throw new Error(`unknown provider: ${name}`)
    // Web-chat transports have no /v1/models endpoint; return the static catalog.
    if (isWebChatTransport(target ?? { transport: null })) {
      return { ok: true, models: webchatCatalog(target).map((m) => m.id), provider: name ?? null }
    }
    const resolvedBaseUrl = normalizeBaseUrlInput(baseUrl ?? target?.baseUrl ?? target?.endpoints?.[0]?.baseUrl ?? '')
    if (!resolvedBaseUrl) throw new Error('a base URL is required to fetch models')
    const resolvedProtocols = protocols ?? target?.protocols ?? target?.capabilities ?? []
    let key = value
    if (!key && target) {
      const picked = (target.keys ?? []).find((entry) => entry.enabled !== false) ?? (target.keys ?? [])[0]
      if (picked?.secretKey) key = secretsCache.get(picked.secretKey) ?? undefined
      if (secretKey && !key) key = secretsCache.get(secretKey) ?? undefined
    } else if (!key && secretKey) {
      key = secretsCache.get(secretKey) ?? undefined
    }
    const { models, names, limits } = await fetchModels({ baseUrl: resolvedBaseUrl, protocols: resolvedProtocols, key, preset: target?.type === 'preset' })
    await rememberModelDiscovery(orca, { provider: name, baseUrl: resolvedBaseUrl, limits, names })
    refreshModelsDev(orca)
    return { ok: true, models, ...(hasNames(names) ? { names } : {}), limits, provider: name ?? null }
  })
  registerPanel(orca, 'router.discoverAllModels', async () => {
    // Pull model ids from every configured provider in one pass, so the panel
    // can offer one searchable list across providers. A provider that fails
    // reports its error and contributes no models; the others are unaffected.
    const providers = effectiveConfig().providers ?? []
    const results = await Promise.all(
      providers.map(async (provider) => {
        if (isWebChatTransport(provider)) {
          return { provider: provider.name, models: webchatCatalog(provider).map((m) => m.id) }
        }
        const baseUrl = normalizeBaseUrlInput(provider.baseUrl ?? provider.endpoints?.[0]?.baseUrl ?? '')
        if (!baseUrl) return { provider: provider.name, models: [], error: 'no base URL' }
        const key = (provider.keys ?? []).map((entry) => secretsCache.get(entry.secretKey)).find(Boolean)
        try {
          const { models, names, limits } = await fetchModels({
            baseUrl,
            protocols: provider.protocols ?? provider.capabilities ?? [],
            key,
            preset: provider.type === 'preset'
          })
          return { provider: provider.name, baseUrl, models, names, limits }
        } catch (cause) {
          return { provider: provider.name, models: [], error: String(cause?.message ?? cause) }
        }
      })
    )
    await rememberModelDiscovery(orca, results.map(({ provider, baseUrl, limits, names }) => ({ provider, baseUrl, limits, names })))
    refreshModelsDev(orca)
    return {
      ok: true,
      providers: results.map(({ limits, baseUrl, names, ...entry }) => ({
        ...entry,
        ...(hasNames(names) ? { names } : {})
      }))
    }
  })
  registerPanel(orca, 'router.testUsage', async ({ provider: name, secretKey }) => {
    const provider = config.providers.find((item) => item.name === name)
    if (!provider) throw new Error(`unknown provider: ${name}`)
    const usageFetch = resolveUsageFetch(provider)
    const meteredProvider = usageFetch === provider.usageFetch ? provider : { ...provider, usageFetch }
    return fetchProviderUsage(meteredProvider, { getSecret: (key) => secretsCache.get(key) ?? null, secretKey })
  })
  registerPanel(orca, 'router.keyUsage', async ({ provider: name, refresh } = {}) => {
    const providers = (config?.providers ?? []).filter((provider) => !name || provider.name === name)
    const results = await Promise.all(providers.map(async (provider) => {
      try {
        return await providerKeyUsage(provider, { force: refresh === true })
      } catch {
        return { provider: provider.name, keys: [], reason: 'error' }
      }
    }))
    // A provider-reported meter is fresher than a lease: if it says the balance
    // or the window has headroom again, the mark has done its job.
    const blocked = new Map((sidecar?.keyBlocks?.() ?? []).map((block) => [block.credential, block]))
    for (const result of results) {
      for (const key of result?.keys ?? []) {
        // Only positive evidence clears a mark, and only when it was fetched
        // after the mark was written: a cached reading from before the 429
        // still says "headroom" and must not erase the fresh verdict.
        const fetchedAt = Number.isFinite(key.fetchedAt) ? key.fetchedAt : 0
        if (usageMayClearMark(blocked.get(key.secretKey), key.meters, fetchedAt)) {
          sidecar?.clearKeyBlock?.(result.provider, key.secretKey)
        }
      }
    }
    return { providers: results }
  })
  registerPanel(orca, 'router.usageProbe', async ({ provider: name } = {}) => {
    const provider = (config?.providers ?? []).find((item) => item.name === name)
    if (!provider) {
      const error = new Error(`unknown provider: ${name}`)
      error.code = 'invalid_params'
      throw error
    }
    const result = await probeProviderUsage(provider, {
      getSecret: (secretKey) => secretsCache.get(secretKey) ?? null
    })
    return { provider: name, ...result }
  })
  registerPanel(orca, 'router.provider.usage', async ({ provider: name, usageFetch } = {}) => {
    const next = structuredClone(config)
    const provider = next.providers.find((item) => item.name === name)
    if (!provider) {
      const error = new Error(`unknown provider: ${name}`)
      error.code = 'invalid_params'
      throw error
    }
    const normalized = normalizeUsageFetchInput(usageFetch, provider.usageFetch)
    if (normalized) provider.usageFetch = normalized
    else delete provider.usageFetch
    await persistConfig(orca, next)
    // Drop cached per-key readings so the next click reads the new endpoint.
    for (const id of [...keyUsageCache.keys()]) {
      if (id.startsWith(`${name}\u0000`)) keyUsageCache.delete(id)
    }
    return { ok: true }
  })
  registerPanel(orca, 'router.vpn.save', async ({ server: input, username, password } = {}) => {
    const existingId = String(input?.id ?? '').trim()
    const existing = (config.vpnServers ?? []).find((item) => item.id === existingId)
    const used = new Set((config.vpnServers ?? []).filter((item) => item.id !== existingId).map((item) => item.id))
    const server = normalizeVpnServer({
      ...input,
      id: existingId || undefined,
      secretKey: existing?.secretKey || undefined
    }, used)
    if (!server) {
      const error = new Error('a VPN server needs a type (HTTP or SOCKS5) and a host')
      error.code = 'invalid_params'
      throw error
    }
    const hasCredentials = typeof username === 'string' && username.trim() !== '' || typeof password === 'string' && password !== ''
    if (hasCredentials) {
      await orca.secrets.set(server.secretKey ?? `vpn.${server.id}`, JSON.stringify({
        username: String(username ?? '').trim(),
        password: String(password ?? '')
      }))
      server.secretKey = server.secretKey ?? `vpn.${server.id}`
    } else if (existing?.secretKey) {
      // Empty credential fields mean "keep what is stored" on edit; removal of
      // the secret happens only with the explicit Remove action.
      server.secretKey = existing.secretKey
    }
    const next = structuredClone(config)
    next.vpnServers = [...(next.vpnServers ?? [])]
    const index = next.vpnServers.findIndex((item) => item.id === server.id)
    if (index >= 0) next.vpnServers[index] = server
    else next.vpnServers.push(server)
    await persistConfig(orca, next)
    return { ok: true, server }
  })
  registerPanel(orca, 'router.vpn.remove', async ({ id } = {}) => {
    const target = (config.vpnServers ?? []).find((item) => item.id === id)
    if (!target) return { ok: true }
    const next = structuredClone(config)
    next.vpnServers = (next.vpnServers ?? []).filter((item) => item.id !== id)
    // Routes that referenced this server keep the reference: their requests
    // fail instead of silently connecting direct until the route is repointed.
    await persistConfig(orca, next)
    if (target.secretKey) await orca.secrets.delete(target.secretKey).catch(() => {})
    return { ok: true }
  })

  // --- command palette ---
  orca.commands.register('router.status', async () => {
    await refreshSettings(orca)
    const status = sidecar.status()
    await hostCall(orca, 'notifications.show', {
      title: 'Orca LLM Router',
      body: status.running
        ? `Sidecar on ${status.host}:${status.port} — providers: ${status.providers.map((p) => p.name).join(', ') || 'none'}`
        : 'Sidecar is stopped. Open the Orca LLM Router panel to start it.'
    })
    return { running: status.running, port: status.port }
  })
  orca.commands.register('router.start', async () => {
    await refreshSettings(orca)
    await ensureRunning(orca)
    return { running: sidecar.status().running, port: sidecar.status().port }
  })
  orca.commands.register('router.stop', async () => {
    await stopSidecar(orca)
    return { running: false }
  })
  orca.commands.register('router.restart', async () => {
    await stopSidecar(orca)
    await refreshSettings(orca)
    await ensureRunning(orca)
    return { running: sidecar.status().running, port: sidecar.status().port }
  })
  orca.commands.register('router.test', async () => {
    const { results } = await testProviders()
    const down = results.filter((result) => !result.ok).map((result) => result.provider).join(', ')
    await hostCall(orca, 'notifications.show', {
      title: 'Orca LLM Router',
      body: down ? `Unreachable providers: ${down}` : `All ${results.length} providers reachable`
    })
    return { results }
  })

  // --- the routing hook: every enabled agent launch is pointed at the sidecar ---
  orca.hooks.on('agent.launch.before', (event, next) => {
    // Synchronous by design: settings and config are cached at activate time.
    // A slow host call here would stall every agent launch, so the hook only
    // reads the cache. `enabled` toggles in Settings apply at next router call.
    if (!settings.enabled || !sidecar?.status().running || !boundAddress) {
      return next(event)
    }
    const base = `http://${boundAddress.host}:${boundAddress.port}`
    const { env, model, routed, profile } = buildAgentLaunchEnv(config, event.agent, {
      base,
      token: config.token || 'orca-router',
      eventEnv: event.env ?? {}
    })
    if (routed === false) {
      orca.log(`skip ${event.agent}: disabled in Orca LLM Router`)
      return next(event)
    }
    const agentId = String(event.agent ?? '').toLowerCase()
    // OpenCode ignores OPENAI_BASE_URL and keeps its provider list in config.
    // Publish the gateway + models and, for the v2 CLI, force a private server
    // so the env (and therefore the generated config) is actually read.
    if (agentId === 'opencode' || agentId === 'opencode2') {
      const opencodeConfigPath = writeOpenCodeConfig(config, {
        base,
        token: config.token || 'orca-router',
        agentId
      })
      if (opencodeConfigPath) env.OPENCODE_CONFIG = opencodeConfigPath
    }
    const update = { ...event, env }
    // Codex also reads its provider and model list from on-disk config. The
    // per-launch overrides keep the user's file untouched while making this
    // session use the gateway and show the same model list as OpenCode.
    if (agentId === 'codex') {
      const catalog = writeCodexCatalog(config, { agentId })
      update.command = injectCodexProvider(event.command, {
        base,
        token: config.token || 'orca-router',
        catalogPath: catalog?.path,
        model: catalog?.model || model,
        reasoningEffort: profile?.reasoningEffort
      })
    }
    // Claude Code reads ~/.claude/settings.json over the process env, so a
    // stale provider there (for example another router) would win. Pin our env
    // with --settings, which takes CLI precedence but keeps other settings.
    if (agentId === 'claude') {
      const settingsPath = writeClaudeSettings(env)
      if (settingsPath) update.command = injectClaudeSettings(event.command, settingsPath)
    }
    if (agentId === 'opencode' && opencodeSupportsStandalone()) {
      update.command = injectOpenCodeStandalone(event.command)
    }
    // Pi reads its provider and full model catalog from the coding-agent dir
    // we generate, so point it there for this launch.
    if (agentId === 'pi') {
      try {
        writePiLaunchConfig(config, {
          base,
          token: config.token || 'orca-router',
          modelIds: routerModelIds(config)
        })
      } catch { /* the launch still works without the generated dir */ }
      Object.assign(env, piLaunchInfo(routerModelIds(config)).env)
    }
    // Kilo is an OpenCode fork: KILO_CONFIG points it at the generated provider
    // block so every router model appears in its picker.
    if (agentId === 'kilo') {
      if (!existsSync(KILO_CONFIG_FILE)) {
        try {
          writeKiloLaunchConfig(config, {
            base,
            token: config.token || 'orca-router',
            modelIds: routerModelIds(config)
          })
        } catch { /* the launch still works without the generated file */ }
      }
      env.KILO_CONFIG = KILO_CONFIG_FILE
    }
    const tabId = event.env?.ORCA_TAB_ID
    const tabContext = [
      event.terminalId ? `terminal=${event.terminalId}` : '',
      tabId ? `tab=${tabId}` : '',
      event.workspaceKind ? `workspace=${event.workspaceKind}` : ''
    ].filter(Boolean).join(' ')
    orca.log(`route ${event.agent} via ${base}${model ? ` as ${model}` : ''}${tabContext ? ` ${tabContext}` : ''}`)
    return next(update)
  })

  orca.events.on('agent.status.changed', async () => {
    await refreshSettings(orca)
    await announce(orca, sidecar.status().running, sidecar.status().port)
  })
}

// Probe the provider's model list (which validates the credential) and fall
// back to a reachability check when the endpoint is absent. URL joining is
// shared with the gateway so /v1 is never duplicated.
function providerProbe(provider, key) {
  const baseUrl = normalizeBaseUrlInput(provider.baseUrl ?? provider.endpoints?.[0]?.baseUrl ?? '')
  const protocols = (provider.protocols ?? provider.capabilities ?? []).map(String)
  // A preset base is the models.dev SDK base: its version is part of the URL,
  // so the models path is version-less.
  const preset = Boolean(provider.preset)
  const onlyGemini = protocols.includes('gemini') && !['openai', 'anthropic', 'responses', 'passthrough'].some((p) => protocols.includes(p))
  if (onlyGemini) {
    return { url: joinUpstreamUrl(baseUrl, preset ? '/models' : '/v1beta/models'), headers: key ? { 'x-goog-api-key': key } : {}, protocol: 'gemini' }
  }
  const onlyAnthropic = protocols.includes('anthropic') && !['openai', 'responses', 'passthrough'].some((p) => protocols.includes(p))
  if (onlyAnthropic) {
    return { url: joinUpstreamUrl(baseUrl, preset ? '/models' : '/v1/models'), headers: { ...(key ? { 'x-api-key': key } : {}), 'anthropic-version': '2023-06-01' }, protocol: 'anthropic' }
  }
  return { url: joinUpstreamUrl(baseUrl, preset ? '/models' : '/v1/models'), headers: key ? { authorization: `Bearer ${key}` } : {}, protocol: 'openai' }
}

// The display name a provider's /models response carries, separate from the
// request id. OpenAI-compatible gateways and OpenRouter use `name`; Gemini
// uses `displayName` (its `name` is the resource path / id), and some proxies
// use `display_name`. An id echoed as the name is not a display name.
export function extractModelName(model, id) {
  if (!model || typeof model !== 'object') return ''
  for (const field of ['display_name', 'displayName', 'name']) {
    const value = model[field]
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (!text || text === id || text === `models/${id}`) continue
    return text
  }
  return ''
}

function hasNames(names) {
  return Boolean(names && typeof names === 'object' && Object.keys(names).length)
}

// Ask an endpoint for its model list, using the probe that matches its
// protocol. Gemini lists under `models[].name` (strip the `models/` prefix),
// everyone else under `data[].id`. Besides bare model ids this keeps display
// names and context/output windows the provider happens to expose; OpenAI
// does not define them, but OpenRouter, Gemini, vLLM and most gateways do
// under one of the aliases handled by extractModelLimits().
export async function fetchModels({ baseUrl, protocols, key, preset } = {}) {
  const probe = providerProbe({ baseUrl, protocols: protocols ?? [], preset }, key)
  const res = await fetch(probe.url, { method: 'GET', headers: probe.headers, signal: AbortSignal.timeout(12000) })
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      res.status === 401
        ? 'invalid or missing API key - add this provider\'s key under Keys, then fetch models again'
        : 'access forbidden - check this provider\'s API key'
    )
  }
  if (!res.ok) throw new Error(`model list returned ${res.status}`)
  const json = await res.json().catch(() => ({}))
  const raw = json.data ?? json.models ?? []
  const models = []
  const names = {}
  const limits = {}
  const seen = new Set()
  for (const model of raw) {
    const id = String(model?.id ?? model?.name ?? model ?? '').replace(/^models\//, '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push(id)
    const displayName = extractModelName(model, id)
    if (displayName) names[id] = displayName
    const extracted = extractModelLimits(model)
    if (extracted) limits[id] = extracted
  }
  return { models: models.sort(), names, limits }
}

// Persist discovered windows and display names so launch-time catalogs
// (OpenCode, Codex) and the gateway's /v1/models can use them without another
// network call. Saved providers are keyed by name; every fetch is also keyed
// by URL so a custom provider form that is saved later still finds the
// metadata. Failures are non-fatal: discovery must still return the model list.
async function rememberModelDiscovery(orca, input) {
  const sources = (Array.isArray(input) ? input : [input]).filter(Boolean)
  const next = structuredClone(config)
  next.modelWindows = { ...(next.modelWindows ?? {}) }
  next.modelNames = { ...(next.modelNames ?? {}) }
  const at = Date.now()
  let changed = false
  for (const { provider, baseUrl, limits, names } of sources) {
    // Match the lower-cased URL key models.dev windows use (normalizeBaseUrl).
    const url = String(baseUrl ?? '').replace(/\/+$/, '').toLowerCase()
    for (const id of Object.keys(limits ?? {})) {
      const normalized = normalizeModelLimits(limits[id])
      if (!normalized) continue
      const entry = { ...normalized, source: 'discovery', at }
      if (provider) next.modelWindows[`${provider}\u0000${id}`] = entry
      if (url) next.modelWindows[`url:${url}\u0000${id}`] = entry
      changed = true
    }
    for (const [id, value] of Object.entries(names ?? {})) {
      const name = typeof value === 'string' ? value.trim() : ''
      if (!id || !name) continue
      if (provider) next.modelNames[`${provider}\u0000${id}`] = name
      if (url) next.modelNames[`url:${url}\u0000${id}`] = name
      changed = true
    }
  }
  if (!changed) return
  try {
    await persistConfig(orca, next)
  } catch (cause) {
    console.warn('[llm-router] could not cache model discovery metadata', cause?.message ?? cause)
  }
}

// --- models.dev catalog -----------------------------------------------------
// OpenCode and other agents read context windows from models.dev instead of
// provider /v1/models responses (the OpenAI-compatible endpoints usually only
// return ids). Fetch the same public catalog and match by the provider's API
// URL, so a configured provider gets real windows without a third-party file.
const MODELS_DEV_URL = 'https://models.dev/api.json'
const MODELS_DEV_SYNC_KEY = 'router.modelsDevSynced'
// OpenCode refreshes its models.dev catalog every hour in the background. One
// catalog now backs preset base URLs too, so a moved endpoint should not wait
// a whole day to land.
const MODELS_DEV_TTL_MS = 60 * 60 * 1000
const MODELS_DEV_TIMEOUT_MS = 20_000
const MODELS_DEV_ATTEMPTS = 3

function normalizeBaseUrl(value) {
  return String(value ?? '').trim().replace(/\/+$/, '').toLowerCase()
}

export function modelsDevCandidates(id) {
  const base = String(id ?? '').trim().toLowerCase()
  if (!base) return []
  const candidates = new Set([base])
  // A dated alias such as `deepseek-v4.1-flash-1017` maps to the catalog's
  // `deepseek-v4.1-flash` entry. Only 3–4 digit suffixes are treated as dates.
  const stripped = base.replace(/-\d{3,4}$/, '')
  if (stripped !== base) {
    candidates.add(stripped)
    candidates.add(stripped.split('/').pop())
  }
  candidates.add(base.split('/').pop())
  return [...candidates].filter(Boolean)
}

export function modelsDevLimits(model) {
  const limit = model?.limit ?? {}
  const contextWindow = Number(limit.context)
  const maxOutput = Number(limit.output)
  return {
    ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow: Math.floor(contextWindow) } : {}),
    ...(Number.isFinite(maxOutput) && maxOutput > 0 ? { maxOutput: Math.floor(maxOutput) } : {})
  }
}

function modelLimitsIndex(provider) {
  const index = new Map()
  for (const [id, model] of Object.entries(provider?.models ?? {})) {
    const limits = modelsDevLimits(model)
    if (!limits.contextWindow && !limits.maxOutput) continue
    const keys = [String(id).trim().toLowerCase()]
    const canonical = String(model?.canonical_model_id ?? model?.canonical_id ?? '').trim().toLowerCase()
    if (canonical) keys.push(canonical)
    for (const mode of Object.keys(model?.experimental?.modes ?? {})) {
      if (mode) keys.push(`${String(id)}-${mode}`.toLowerCase())
    }
    for (const key of keys) {
      if (key && !index.has(key)) index.set(key, limits)
    }
  }
  return index
}

// models.dev's `model.name` is the human display name (OpenCode reads it as
// `model.name`); `model.id` stays the request id.
export function modelsDevName(model) {
  const name = typeof model?.name === 'string' ? model.name.trim() : ''
  return name || null
}

function modelNameIndex(provider) {
  const index = new Map()
  for (const [id, model] of Object.entries(provider?.models ?? {})) {
    const name = modelsDevName(model)
    if (!name) continue
    index.set(String(id).trim().toLowerCase(), name)
    const canonical = String(model?.canonical_model_id ?? model?.canonical_id ?? '').trim().toLowerCase()
    if (canonical && !index.has(canonical)) index.set(canonical, name)
    for (const mode of Object.keys(model?.experimental?.modes ?? {})) {
      if (!mode) continue
      const modeId = `${String(id)}-${mode}`.toLowerCase()
      if (!index.has(modeId)) index.set(modeId, catalogModeName(name, mode))
    }
  }
  return index
}

function modelProtocolsIndex(provider) {
  const index = new Map()
  const defaultNpm = provider?.npm
  for (const [id, model] of Object.entries(provider?.models ?? {})) {
    const protocols = protocolsFromNpm(model?.provider?.npm ?? defaultNpm)
    if (!protocols.length) continue
    const keys = [String(id).trim().toLowerCase()]
    const canonical = String(model?.canonical_model_id ?? model?.canonical_id ?? '').trim().toLowerCase()
    if (canonical) keys.push(canonical)
    for (const mode of Object.keys(model?.experimental?.modes ?? {})) {
      if (mode) keys.push(`${String(id)}-${mode}`.toLowerCase())
    }
    for (const key of keys) {
      if (key && !index.has(key)) index.set(key, protocols)
    }
  }
  return index
}

// Experimental mode models share a base catalog model but may add request
// body fields or headers (`experimental.modes.<mode>.provider`). The synthetic
// model id is local; the upstream model id is the base model's id.
function modelRoutesIndex(provider) {
  const index = new Map()
  for (const [id, model] of Object.entries(provider?.models ?? {})) {
    for (const [mode, options] of Object.entries(model?.experimental?.modes ?? {})) {
      if (!mode) continue
      const headers = {}
      for (const [key, value] of Object.entries(options?.provider?.headers ?? {})) {
        if (typeof value === 'string' || typeof value === 'number') headers[key] = String(value)
      }
      const body = options?.provider?.body && typeof options.provider.body === 'object' && !Array.isArray(options.provider.body)
        ? structuredClone(options.provider.body)
        : {}
      const route = { upstreamId: String(model?.id ?? id), headers, body }
      index.set(`${String(id)}-${mode}`.toLowerCase(), route)
    }
  }
  return index
}

function modelsDevProviderIndex(catalog, build) {
  const result = new Map()
  for (const [providerId, provider] of Object.entries(catalog ?? {})) {
    const index = build(provider)
    if (!index.size) continue
    const id = String(providerId).trim().toLowerCase()
    if (id) result.set(id, index)
  }
  return result
}

function modelsDevNamesByIndex(catalog, key) {
  const result = new Map()
  for (const [providerId, provider] of Object.entries(catalog ?? {})) {
    const index = modelNameIndex(provider)
    if (!index.size) continue
    const id = key === 'api' ? normalizeBaseUrl(provider?.api) : String(providerId).trim().toLowerCase()
    if (id) result.set(id, index)
  }
  return result
}

// Index models.dev by the provider's API URL. A custom provider has no
// models.dev id, so its configured URL is what matches the catalog.
export function modelsDevIndex(catalog) {
  const byApi = new Map()
  for (const provider of Object.values(catalog ?? {})) {
    const api = normalizeBaseUrl(provider?.api)
    if (!api) continue
    const index = modelLimitsIndex(provider)
    if (index.size) byApi.set(api, index)
  }
  return byApi
}

// Index models.dev limits by provider id — the way OpenCode reads them
// (`fromModelsDevModel` copies `model.limit` from the catalog): the catalog
// entry is keyed by the provider id, so a provider whose row has no `api`
// (openai, anthropic, google, mistral) still has its context window.
export function modelsDevLimitsById(catalog) {
  const byId = new Map()
  for (const [id, provider] of Object.entries(catalog ?? {})) {
    const index = modelLimitsIndex(provider)
    if (index.size) byId.set(String(id).trim().toLowerCase(), index)
  }
  return byId
}

let modelsDevIndexesCache = null

// Building the two indexes walks every model in the catalog (~11k) and every
// resolved model asks for its limit, so the indexes are cached by catalog
// identity; the catalog object is replaced wholesale on each sync.
function modelsDevIndexes(catalog) {
  if (modelsDevIndexesCache?.catalog === catalog) return modelsDevIndexesCache
  modelsDevIndexesCache = {
    catalog,
    byApi: modelsDevIndex(catalog),
    byId: modelsDevLimitsById(catalog),
    namesByApi: modelsDevNamesByIndex(catalog, 'api'),
    namesById: modelsDevNamesByIndex(catalog, 'id'),
    protocolsById: modelsDevProviderIndex(catalog, modelProtocolsIndex),
    routesById: modelsDevProviderIndex(catalog, modelRoutesIndex)
  }
  return modelsDevIndexesCache
}

function modelsDevProviderModelIndex(provider, modelId, catalog, field) {
  if (!provider || !modelId || isWebChatTransport(provider)) return null
  const presetId = typeof provider.preset === 'string' ? provider.preset.trim().toLowerCase() : ''
  if (!presetId) return null
  const { [field]: byId } = modelsDevIndexes(catalog)
  const index = byId?.get(presetId)
  if (!index) return null
  for (const candidate of modelsDevCandidates(modelId)) {
    const hit = index.get(candidate)
    if (hit) return hit
  }
  return null
}

// The models.dev protocol package list for one preset model (including
// per-model SDK overrides such as opencode-go's Anthropic models).
export function modelsDevProtocolsForProvider(provider, modelId, catalog = modelsDevCatalog) {
  return modelsDevProviderModelIndex(provider, modelId, catalog, 'protocolsById')
}

// Request body/header overrides and upstream model id for a synthetic
// experimental-mode model (`<model>-<mode>`); null for ordinary models.
export function modelsDevRouteForProvider(provider, modelId, catalog = modelsDevCatalog) {
  return modelsDevProviderModelIndex(provider, modelId, catalog, 'routesById')
}

// The models.dev limit for one configured provider/model, read the way
// OpenCode reads `model.limit` from the catalog it caches: a preset looks the
// catalog up by its provider id, a custom provider by its API URL (a host
// models.dev renamed matches through the alias table). This is the `lookup`
// resolveModelLimits takes: limits are resolved from the catalog, never copied
// into config.modelWindows, so a preset added between two syncs has its window
// at once and the config carries no duplicate limits.
export function modelsDevLimitsForProvider(provider, modelId, catalog = modelsDevCatalog) {
  if (!provider || !modelId || isWebChatTransport(provider)) return null
  const { byApi, byId } = modelsDevIndexes(catalog)
  const presetId = typeof provider.preset === 'string' ? provider.preset.trim().toLowerCase() : ''
  const baseUrl = normalizeBaseUrl(provider.baseUrl ?? provider.endpoints?.[0]?.baseUrl)
  const index = (presetId ? byId.get(presetId) : null)
    ?? (baseUrl ? byApi.get(baseUrl) ?? byApi.get(MODELS_DEV_URL_ALIASES[baseUrl]) : null)
  if (!index) return null
  for (const candidate of modelsDevCandidates(modelId)) {
    const hit = index.get(candidate)
    if (hit) return hit
  }
  return null
}

// The models.dev display name for one configured provider/model, with the same
// preset-id / API-URL lookup as the limits. Returns null when the catalog has
// no name, so callers fall back to the model id.
export function modelsDevNameForProvider(provider, modelId, catalog = modelsDevCatalog) {
  if (!provider || !modelId || isWebChatTransport(provider)) return null
  const { namesByApi, namesById } = modelsDevIndexes(catalog)
  const presetId = typeof provider.preset === 'string' ? provider.preset.trim().toLowerCase() : ''
  const baseUrl = normalizeBaseUrl(provider.baseUrl ?? provider.endpoints?.[0]?.baseUrl)
  const index = (presetId ? namesById.get(presetId) : null)
    ?? (baseUrl ? namesByApi.get(baseUrl) ?? namesByApi.get(MODELS_DEV_URL_ALIASES[baseUrl]) : null)
  if (!index) return null
  for (const candidate of modelsDevCandidates(modelId)) {
    const hit = index.get(candidate)
    if (hit) return hit
  }
  return null
}

// Windows an older build copied out of models.dev (`source: 'models-dev'`)
// are resolved from the stored catalog now; drop those copies so the config
// does not keep ~200 KB of limits that can go stale.
function dropModelsDevWindows(input) {
  const source = input?.modelWindows
  if (!source || typeof source !== 'object') return input
  const modelWindows = {}
  let dropped = false
  for (const [key, value] of Object.entries(source)) {
    if (value?.source === 'models-dev') {
      dropped = true
      continue
    }
    modelWindows[key] = value
  }
  return dropped ? { ...input, modelWindows } : input
}

// models.dev is slow and occasionally flaky; retry transient failures the way
// OpenCode's models.dev client does (short exponential backoff).
async function fetchModelsDevData() {
  let lastError
  for (let attempt = 0; attempt < MODELS_DEV_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(MODELS_DEV_TIMEOUT_MS) })
      if (!response.ok) throw new Error(`models.dev returned ${response.status}`)
      const data = await response.json()
      // A 200 with an empty or malformed body must not wipe the stored catalog.
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('models.dev returned an empty catalog')
      }
      // {"message": "rate limited"} is a non-empty object too: require at
      // least one provider-shaped entry.
      const usable = Object.values(data).some(
        (provider) => provider && typeof provider === 'object' && provider.models && typeof provider.models === 'object'
      )
      if (!usable) throw new Error('models.dev returned no usable providers')
      return data
    } catch (cause) {
      lastError = cause
      if (attempt < MODELS_DEV_ATTEMPTS - 1) {
        await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt))
      }
    }
  }
  throw lastError
}

let modelsDevSync = null

// One sync at a time: the hourly timer, the manual Refresh button and model
// discovery all call this, and an older fetch must not land after a newer one.
function syncModelsDevWindows(orca, options = {}) {
  if (modelsDevSync) return modelsDevSync
  modelsDevSync = syncModelsDevWindowsNow(orca, options).finally(() => { modelsDevSync = null })
  return modelsDevSync
}

async function syncModelsDevWindowsNow(orca, { force = false } = {}) {
  const stored = await storageGet(orca, MODELS_DEV_SYNC_KEY)
  const last = Number(stored.value?.at ?? 0)
  // A recent sync stamp must not skip the first fetch that fills a missing
  // catalog (fresh install, or an upgrade from the window-only cache).
  if (!force && Date.now() - last < MODELS_DEV_TTL_MS && Object.keys(modelsDevCatalog).length) return { ok: true, changed: false }
  let data
  try {
    data = await fetchModelsDevData()
  } catch (cause) {
    console.warn('[llm-router] models.dev refresh failed', cause?.message ?? cause)
    // Keep the last successful `at` so the next tick retries instead of
    // treating the failure as a fresh sync for a whole TTL.
    await orca.storage.set(MODELS_DEV_SYNC_KEY, { ...(stored.value ?? {}), at: last, error: String(cause?.message ?? cause) }).catch(() => {})
    return { ok: false, changed: false }
  }
  const at = Date.now()
  // The catalog is kept whole, the way OpenCode caches api.json: it carries
  // preset base URLs, suggested models, prices and every model's limits.
  // Store it and resolve the preset providers against it; the limits are read
  // from the catalog when a model is resolved (modelsDevLimitsForProvider),
  // not copied into config.modelWindows.
  modelsDevCatalog = data
  priceCatalog = createPriceCatalog(priceEntriesFromModelsDev(modelsDevCatalog))
  await writeModelsDevCatalog(orca, modelsDevCatalog, at).catch((cause) => {
    console.warn('[llm-router] could not store the models.dev catalog', cause?.message ?? cause)
  })
  await orca.storage.set(MODELS_DEV_SYNC_KEY, { at, providers: Object.keys(modelsDevCatalog).length }).catch(() => {})
  // A panel save may have landed while we awaited: resolve the config as it is
  // now instead of overwriting it with the snapshot above. The sync always
  // republishes the agent catalogs: those embed the context windows read from
  // the catalog.
  const latest = normalizeConfig(applyPresetUrls(normalizeConfig(config), modelsDevCatalog))
  config = jsonSafe(dropModelsDevWindows(latest))
  await orca.storage.set(CONFIG_KEY, jsonSafe(stripPresetUrls(config))).catch(() => {})
  return { ok: true, changed: true }
}

// Refresh in the background: startup and Fetch models must not wait on a
// multi-megabyte download, but once it lands the published catalogs are
// rewritten so the next agent launch sees the values.
function refreshModelsDev(orca) {
  void syncModelsDevWindows(orca)
    .then(async (result) => {
      if (!result?.changed) return
      await syncGlobalAgentConfig(orca, config).catch(reportCodexConfigFailure('sync'))
    })
    .catch(() => {})
}

async function testProviders(only) {
  const results = []
  // "Test all" skips switched-off providers. A direct router.testProvider
  // call can still name one, but the collapsed provider row offers no Test
  // button: switch the provider back on to probe it from the panel.
  for (const provider of effectiveConfig().providers.filter((item) => (only ? item.name === only : item.enabled !== false))) {
    const started = Date.now()
    const key = (provider.keys ?? []).map((entry) => secretsCache.get(entry.secretKey)).find(Boolean)
    // Web-chat transports have no /v1/models endpoint, but we can still probe
    // the actual subscription with a cheap authenticated call. This surfaces
    // expired tokens/cookies as a failed test instead of a false green badge.
    if (isWebChatTransport(provider)) {
      if (!webchatConfigured(provider, key)) {
        results.push({
          provider: provider.name,
          ok: false, status: 401,
          message: 'missing auth secret (run the web-chat login)',
          latencyMs: Date.now() - started,
        })
      } else {
        const probe = await probeWebChat(provider.transport, key)
        results.push({
          provider: provider.name,
          ok: probe.ok,
          status: probe.ok ? 200 : 401,
          message: probe.ok ? undefined : probe.message,
          latencyMs: Date.now() - started,
        })
      }
      continue
    }
    const baseUrl = provider.baseUrl ?? provider.endpoints?.[0]?.baseUrl
    const probe = providerProbe(provider, key)
    try {
      const res = await fetch(probe.url, { method: 'GET', headers: probe.headers, signal: AbortSignal.timeout(8000) })
      if (res.status === 401 || res.status === 403) {
        results.push({ provider: provider.name, ok: false, status: res.status, message: res.status === 401 ? 'invalid API key' : 'access forbidden', latencyMs: Date.now() - started })
        continue
      }
      if (res.status < 400 || res.status === 429) {
        results.push({ provider: provider.name, ok: true, status: res.status, latencyMs: Date.now() - started })
        continue
      }
      // No model-list endpoint (404/405): fall back to a reachability probe.
      const health = await fetch(joinUpstreamUrl(baseUrl, '/health'), { method: 'GET', headers: probe.headers, signal: AbortSignal.timeout(5000) }).catch(() => null)
      if (health) {
        results.push({ provider: provider.name, ok: health.status < 500, status: health.status, latencyMs: Date.now() - started })
      } else {
        results.push({ provider: provider.name, ok: false, status: res.status, latencyMs: Date.now() - started })
      }
    } catch {
      results.push({ provider: provider.name, ok: false, status: null, message: 'no response', latencyMs: Date.now() - started })
    }
  }
  // Feed the same samples real traffic records, so a manual speed test can
  // prime health-aware failover for a provider that has been idle.
  sidecar?.recordProbes?.(results)
  return { results }
}

// Orca SIGKILLs a plugin worker that has not exited within 2s of shutdown.
// Every await in deactivate() is best-effort inside a shared budget: a hung
// socket or a slow storage RPC must not hold the exit past it.
async function shutdownStep(promise, ms) {
  let timer
  try {
    await Promise.race([
      Promise.resolve(promise).catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function deactivate() {
  const deadline = Date.now() + 1200
  const step = (promise) => shutdownStep(promise, Math.max(0, deadline - Date.now()))
  await step(restoreGlobalAgentConfig(activeOrca))
  if (storeOwnsConfig) restoreAgentConfigs()
  // Close any web-chat auth browser and remove its throwaway profiles.
  for (const [, session] of authSessions) {
    try { session?.cdp?.close?.() } catch { /* noop */ }
    if (session && session.mode !== 'attach' && session.port) {
      try { session.child?.kill?.('SIGTERM') } catch { /* already gone */ }
      if (session.profileDir) removeProfileSafely(session.profileDir)
    }
  }
  authSessions.clear()
  try { removeProfileSafely(join(tmpdir(), 'orca-router-webchat')) } catch { /* noop */ }
  sidecar?.flushRuntime?.()
  await step(runtimeWrite)
  if (logFlushTimer != null) {
    clearTimeout(logFlushTimer)
    logFlushTimer = null
  }
  if (logsDirty) persistSavedLogs()
  await step(logWrite)
  if (runtimeFlushTimer != null) {
    clearInterval(runtimeFlushTimer)
    runtimeFlushTimer = null
  }
  if (modelsDevTimer != null) {
    clearInterval(modelsDevTimer)
    modelsDevTimer = null
  }
  modelsDevSync = null
  modelsDevCatalog = {}
  modelsDevIndexesCache = null
  priceCatalog = createPriceCatalog([])
  await step(sidecar?.stop?.())
  boundAddress = null
  activeOrca = null
}
