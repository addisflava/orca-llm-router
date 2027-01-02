// LLM Router dashboard: gateway state, providers, routing rules, aliases,
// agent profiles, client keys, logs and usage. All edits flow through the
// worker's panel handlers (typed by protocol.ts).
//
// The panel is designed for Orca's narrow right sidebar: one column, wrapping
// action rows, disclosure forms and compact list rows instead of tables.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Code,
  Collapsible,
  derived,
  EmptyState,
  Grid,
  Heading,
  IconButton,
  Image,
  Input,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  secrets,
  Select,
  Separator,
  set,
  settings,
  Skeleton,
  Stack,
  Switch,
  Text,
  Textarea,
  update,
  type Atom,
  type PanelContext,
  type Tone,
  type WithChildren
} from 'orca'
import type { AgentRoute, CustomProviderTemplate, DetectedRouterInfo, FallbackPolicy, KeyProviderUsage, LogEntry, ModelRoute, ModelTarget, ProviderConfig, ProviderHealthView, ProviderKeyUsage, ProviderKeyUsageReport, ProviderPreset, ProviderUsageMeter, ProviderView, RouterConfig, UsageConnector, UsageMeterMapping, PolicyCondition, PolicyRewrite, RequestPolicy, VpnServerConfig } from './protocol'
import { currentLocale, t, translateWorkerMessage, type Locale, type MessageKey, type Params } from './i18n'

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
type KeyDraft = { name: string; value: string; priority: string; weight: string; limits: string; open: boolean }

function blankKeyDraft(): KeyDraft {
  return { name: '', value: '', priority: '', weight: '', limits: '', open: false }
}

const running = atom(false)
const host = atom('127.0.0.1')
const port = atom(18080)
const portDraft = atom('')
const editingPort = atom(false)
const savingPort = atom(false)
const tab = atom('tab', 'overview', { persist: 'plugin' })
const config = atom<RouterConfig | null>(null)
const providers = atom<ProviderView[]>([])
const policies = atom<RequestPolicy[]>([])
const aliases = atom<Record<string, string>>({})
const clientKeys = atom<{ id: string; name: string; expiresAt?: string; limits?: Record<string, unknown>; enabled: boolean }[]>([])
const agentList = atom<AgentRoute[]>([])
const presetList = atom<ProviderPreset[]>([])
const templateList = atom<CustomProviderTemplate[]>([])
const logs = atom<LogEntry[]>([])
const pendingLogs = atom<LogEntry[]>([])
const logLive = atom('logLive', true)
const logSearch = atom('logSearch', '')
const logErrorsOnly = atom('logErrorsOnly', false)
const logExpanded = atom('logExpanded', '')
const routeFailovers = atom<Record<string, number>>({})
const routeRequests = atom<Record<string, number>>({})
const keyQuotaReports = atom<ProviderKeyUsageReport[]>([])
// The provider whose usage is being fetched, and the last inline result for it.
// Transient UI state: plain (per-panel) atoms, never shared or persisted.
const usageBusy = atom('')
const usageNote = atom<{
  provider: string
  notice: Notice
  tone: 'neutral' | 'success' | 'danger'
  action?: 'configure'
} | null>(null)
const usageDraft = atom({ endpoint: '', method: 'GET', auth: 'provider-api-key', meters: '' })
const usageDetected = atom<{ provider: string; endpoint: string; connector: UsageConnector } | null>(null)
type UsageWindow = 'today' | '1h' | '7d' | '30d'
const usageTimeWindow = atom<UsageWindow>('usageTimeWindow', 'today', { persist: 'plugin' })
// Older builds persisted "24h"; fall back to Today rather than leaving no active window.
function currentUsageWindow(): UsageWindow {
  const value = read(usageTimeWindow)
  return value === '1h' || value === '7d' || value === '30d' ? value : 'today'
}
function usageWindowLabel(win: UsageWindow, locale: Locale): string {
  return t(locale, win === 'today' ? 'usage.windowToday' : win === '1h' ? 'usage.window1h' : win === '7d' ? 'usage.window7d' : 'usage.window30d')
}
const usageDimension = atom<'model' | 'agent' | 'route' | 'provider'>('usageDimension', 'model', { persist: 'plugin' })
const usageSearch = atom('usageSearch', '')
const usageRefreshing = atom(false)
const loaded = atom(false)
const usage = atom<{
  requests: number
  successRate: number
  errors: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cost: number
  unpricedRequests?: number
  cachedTokens?: number
  uncachedTokens?: number
  avgLatencyMs: number
  cacheHits?: number
  cacheSavedTokens?: number
  cacheSavedCost?: number
  compressionSavedChars?: number
  relayEvents?: number
  byProvider: { provider: string; count: number }[]
  byModel: { model: string; count: number }[]
  byRoute?: { route: string; requests: number; tokens?: number; cost: number; failovers: number }[]
  byAgent?: { agent: string; requests: number; tokens?: number; cost: number; failovers: number }[]
  byKey?: { credential: string; requests: number; tokens?: number; cost: number; failovers: number }[]
  byProviderSpend?: { provider: string; requests: number; tokens?: number; cost: number; failovers: number }[]
  daily?: DailyUsage[]
  modelUsage?: { model: string; requests: number; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; unpricedRequests?: number; priced?: boolean }[]
} | null>(null)
// Notices are stored as descriptors, not translated text: the panel renders
// them through `t()` at draw time, so they always draw in the current
// Orca language. `raw` is for upstream/runtime text that has no message key.
type Notice = { kind: 'key'; key: MessageKey; params?: Params } | { kind: 'raw'; text: string }
function noticeText(notice: Notice | null, locale: Locale): string {
  if (!notice) return ''
  if (notice.kind === 'raw') return notice.text
  return t(locale, notice.key, notice.params)
}
function noticeKey(key: MessageKey, params?: Params): Notice {
  return { kind: 'key', key, params }
}
function noticeRaw(text: string): Notice {
  return { kind: 'raw', text }
}
const message = atom<Notice | null>(null)
const error = atom<Notice | null>(null)
const createdKey = atom('')

// Success messages auto-dismiss like a toast would; errors stay until the next action.
let flashTimer: ReturnType<typeof setTimeout> | null = null
function flash(notice: Notice | null) {
  if (flashTimer) {
    clearTimeout(flashTimer)
    flashTimer = null
  }
  set(message, notice)
  if (!notice) return
  flashTimer = setTimeout(() => {
    set(message, null)
    flashTimer = null
  }, 4000)
}

// Web chat (native DeepSeek / Qwen web subscriptions) — Add provider dialog mode.
type WebChatLogin = { mode: string; port: number; secretKey: string; captured?: boolean }
const webchatBusy = atom('webchatBusy', '')
const webchatStatus = atom<Record<string, WebChatStatus>>('webchatStatus', {})
const webchatLogins = atom<Record<string, WebChatLogin>>('webchatLogins', {})
const webchatPasteFor = atom('webchatPasteFor', '')
const webchatPasteText = atom('webchatPasteText', '')
const webchatReconnectFor = atom('webchatReconnectFor', '')

// Add provider forms. Preset and custom are kept apart so switching between
// them never leaves one form's values in the other's fields.
const addProviderOpen = atom(false)
const addMode = atom<'preset' | 'custom' | 'webchat'>('preset')
const presetId = atom('')
const presetFilter = atom('')
const presetOpen = atom(false)
const presetKeys = atom<KeyDraft[]>([blankKeyDraft()])

const customName = atom('')
const customEnabled = atom(true)
const customEndpoints = atom<{ baseUrl: string; protocols: string[] }[]>([{ baseUrl: '', protocols: ['openai'] }])
const customModels = atom('')
const customKeys = atom<KeyDraft[]>([blankKeyDraft()])
const customUsageDraft = atom<{ endpoint: string; method: string; auth: string; meters: string }>({ endpoint: '', method: 'GET', auth: 'provider-api-key', meters: '' })
const customTemplate = atom('')

// `fetchingModels` disables the model-pull buttons while a list is in flight.
const fetchingModels = atom(false)

function presetLabel(item: ProviderPreset) {
  return `${item.name} — ${item.id}`
}

// The preset picker is one search field: choosing a preset puts its label in
// the field, and editing the text starts a new search (see AddProviderPage).
function choosePreset(item: ProviderPreset) {
  if (addedPresetIds().has(item.id)) return
  set(presetId, item.id)
  set(presetFilter, presetLabel(item))
  set(presetOpen, false)
}

// Model discovery picker. Fetching a provider's models no longer writes the
// whole endpoint list into the config: the fetched ids are offered with
// checkboxes, a name filter and bulk select, and only chosen models are kept.
// Display names reported by the endpoint or the catalog are shown, while the
// id stays the value that is saved.
type ModelChoice = { id: string; name?: string; checked: boolean; existing: boolean; missing?: boolean }
const modelPickerFor = atom('')
const modelPickerChoices = atom<ModelChoice[]>([])
const modelPickerFilter = atom('')
const modelPickerSaving = atom(false)

// The Agents tab's model-order editor. The choice list mirrors the worker's
// routerModelEntries (enabled providers' models, routes, aliases) in its
// effective order; reordering writes the whole list to config.modelOrder, and
// the first entry is the default startup model for agents that pick "first"
// (Codex priority 1, Pi defaultModel).
const agentModelOrderOpen = atom(false)
const agentModelOrderDraft = atom<string[]>('agentModelOrderDraft', [])
const agentModelOrderBaseline = atom<string[]>('agentModelOrderBaseline', [])
const agentModelOrderFilter = atom('')
type AgentModelChoice = { id: string; name: string }
const agentModelChoices = atom<AgentModelChoice[]>('agentModelChoices', [])

// Shared by the route target editor's "fetch all providers" action.
const globalModelsFetching = atom(false)

// A policy can carry several rewrites, each with its own operation
// (set/delete/array-*), so the add/edit form keeps them as a list of drafts.
type RewriteDraft = { key: string; operation: string; value: string; match: string }

function blankRewriteDraft(): RewriteDraft {
  return { key: 'request.body.model', operation: 'set', value: '', match: '' }
}

// Route targets are edited as provider/model rows behind a searchable
// multi-select. `ANY_PROVIDER` keeps entries that are aliases or bare model ids
// (the raw editor is the way to add those; the picker keeps existing ones).
type ChainRow = { key: string; provider: string; model: string; custom: boolean }
const ANY_PROVIDER = '__any__'

let chainRowSeq = 0
function newChainRow(provider = '', model = '', custom = false): ChainRow {
  chainRowSeq += 1
  return { key: `chain-${chainRowSeq}`, provider, model, custom }
}

const policyOpen = atom(false)
const policyName = atom('')
const policyMatchAll = atom(false)
const policySource = atom('request.body')
const policyField = atom('model')
const policyOperator = atom('starts-with')
const policyValue = atom('claude-')
const policyModel = atom('')
const policyRewrites = atom<RewriteDraft[]>([])
// A policy fallback is an ordered chain of entries appended after the primary
// target on failure. Each entry is a route name or a raw provider/model target.
const policyFallback = atom<string[]>('policyFallback', [])
const policyFallbackRaw = atom('policyFallbackRaw', false)
const policyFallbackText = atom('policyFallbackText', '')
const policyFallbackFilter = atom('policyFallbackFilter', '')

// Route editor. A route is the alias-like unit that owns failover:
// one name agents send, plus one or more provider/model targets.
const routeOpen = atom(false)
const routeName = atom('')
const routeTargets = atom<ChainRow[]>('routeTargets', [])
const routeTargetFilter = atom('routeTargetFilter', '')
const routeFastest = atom('routeFastest', true)
const routeRetries = atom('2')
const routeEditName = atom('')
// Route targets are a sub-page of the route form; the form stays open underneath.
const routeTargetsOpen = atom(false)
// Models pulled by "Fetch all models from all providers" in a route's target editor that are not saved to
// their provider yet. Picking one adds it as a target; saving the route also
// writes it into that provider's model list.
const routeFetchedModels = atom<ModelTarget[]>('routeFetchedModels', [])
// Display names reported when those models were fetched, keyed by targetIdentity.
const routeFetchedNames = atom<Record<string, string>>('routeFetchedNames', {})
// A route's optional VPN/proxy server id. Empty means direct.
const routeVpn = atom('')

// VPN / proxy server editor (Settings). Credentials are written through the
// worker to Orca's secret store; only their secret name is kept in config.
const vpnFormOpen = atom(false)
const vpnEditId = atom('')
const vpnName = atom('')
const vpnType = atom<'http' | 'socks5'>('socks5')
const vpnHost = atom('')
const vpnPort = atom('')
const vpnUsername = atom('')
const vpnPassword = atom('')

const agentsOtherOpen = atom(false)
const agentModelOrderCardOpen = atom(false)

const keyFormFor = atom('')
// The add-key form is a list of rows so a provider can take several pool
// entries at once; each row carries its own optional name, priority and limits.
const keyDrafts = atom<KeyDraft[]>([])
// Inline editor for an existing key's scheduling metadata.
const keyEditFor = atom('')
const keyEditName = atom('')
const keyEditValue = atom('')
const keyEditValueOpen = atom(false)
const keyEditValueLoading = atom(false)
const keyEditPriority = atom('')
const keyEditWeight = atom('')
const keyEditLimits = atom('')
// Which destructive action is awaiting confirmation, as a target token
// (`provider:<name>` or `key:<provider>:<secretKey>`).
const confirmTarget = atom('')
// Key values never live in the config (which stores secret names only), so
// copying reads the encrypted value from Orca's secret store on demand.
const clientKeyName = atom('')
const clientKeyExpires = atom('')
const clientKeyLimits = atom('')
const clientKeyOpen = atom(false)

const importJsonText = atom('')
const importPathText = atom('')
const importMerge = atom(true)
const detectedLocal = atom<{ ccr: DetectedRouterInfo | null; omniroute: DetectedRouterInfo | null } | null>(null)
const detectingLocal = atom(false)

// Info banners stay as a single title line once something is configured and
// expand on demand; with nothing configured they start open. `null` means
// "auto", so the banner opens or closes as the configuration appears.
const overviewInfoOpen = atom<boolean | null>(null)
const providersInfoOpen = atom<boolean | null>(null)
const routingInfoOpen = atom<boolean | null>(null)
const settingsInfoOpen = atom<boolean | null>(null)
const profilesInfoOpen = atom<boolean | null>(null)
const logsInfoOpen = atom<boolean | null>(null)

// Inline edit state. Each list card swaps its summary for an editor when it
// owns the edit slot; the shared add forms double as editors for rules/routes.
const providerEditFor = atom('')
const providerEditDisplayName = atom('')
const providerEditEnabled = atom(true)
const providerEditEndpoints = atom<{ baseUrl: string; protocols: string[] }[]>('providerEditEndpoints', [])
const providerEditModels = atom('')
// Which provider's full model list is expanded under its header, so long
// endpoint lists stay compact until someone asks for all of them.

const policyEditIndex = atom(-1)

const SECTIONS = [
  { value: 'overview', labelKey: 'nav.home' },
  { value: 'providers', labelKey: 'nav.providers' },
  { value: 'routing', labelKey: 'nav.routing' },
  { value: 'profiles', labelKey: 'nav.agents' },
  { value: 'usage', labelKey: 'nav.usage' },
  { value: 'logs', labelKey: 'nav.logs' },
  { value: 'settings', labelKey: 'nav.settings' }
] as const

// A full page replaces the tab navigation and the status banner; it renders
// its own fixed bar and scrolling body.
function pageOpen(): boolean {
  return Boolean(
    read(modelPickerFor) ||
      read(agentModelOrderOpen) ||
      read(providerEditFor) ||
      read(addProviderOpen) ||
      read(routeTargetsOpen) ||
      read(routeOpen) ||
      read(routeEditName) ||
      read(policyOpen) ||
      read(policyEditIndex) >= 0 ||
      read(clientKeyOpen) ||
      read(vpnFormOpen)
  )
}

const SOURCE_OPTIONS = [
  { value: 'request.body', labelKey: 'policy.sourceBody' },
  { value: 'request.header', labelKey: 'policy.sourceHeader' },
  { value: 'request.headers', labelKey: 'policy.sourceHeaders' }
]
// Operator values are the exact strings evaluateCondition() handles in the
// worker; keep this list in sync with its switch (worker/sidecar.mjs).
const OPERATOR_OPTIONS = [
  { value: 'equals', labelKey: 'op.equals' },
  { value: '==', labelKey: 'op.equalsLoose' },
  { value: '!=', labelKey: 'op.notEquals' },
  { value: 'starts-with', labelKey: 'op.startsWith' },
  { value: 'contains', labelKey: 'op.contains' },
  { value: 'contains-deep', labelKey: 'op.containsDeep' },
  { value: 'not-contains', labelKey: 'op.notContains' },
  { value: 'matches', labelKey: 'op.matches' },
  { value: '>', labelKey: 'op.gt' },
  { value: '>=', labelKey: 'op.gte' },
  { value: '<', labelKey: 'op.lt' },
  { value: '<=', labelKey: 'op.lte' }
]
// Operations accepted by applyRewrites() in the worker.
const REWRITE_OPERATIONS = [
  { value: 'set', labelKey: 'rewrite.set' },
  { value: 'delete', labelKey: 'rewrite.delete' },
  { value: 'array-append', labelKey: 'rewrite.append' },
  { value: 'array-prepend', labelKey: 'rewrite.prepend' },
  { value: 'array-remove', labelKey: 'rewrite.remove' },
  { value: 'array-replace', labelKey: 'rewrite.replace' }
]
// Keep an operator saved by an older panel visible in the Select even when it
// is no longer one of the current options (e.g. a legacy "not-equals" policy).

// Option arrays keep stable values and a message key; the label is resolved at
// render time so a language change re-draws them.
function localizedOptions<T extends { value: string; labelKey: string }>(list: readonly T[], locale: Locale) {
  return list.map((option) => ({ value: option.value, label: t(locale, option.labelKey as MessageKey) }))
}

function operatorOptions(locale: Locale) {
  const current = read(policyOperator)
  return OPERATOR_OPTIONS.some((option) => option.value === current)
    ? localizedOptions(OPERATOR_OPTIONS, locale)
    : [{ value: current, label: current }, ...localizedOptions(OPERATOR_OPTIONS, locale)]
}

function findPreset(id: string) {
  return read(presetList).find((item) => item.id === id)
}

function presetDescription(preset: ProviderPreset | undefined) {
  const locale = currentLocale()
  if (!preset) return t(locale, 'preset.pickHint')
  return `${preset.baseUrl} · ${preset.capabilities.map(friendlyProtocol).join(', ') || t(locale, 'preset.customProtocols')}`
}

function friendlyProtocol(capability: string) {
  if (capability === 'openai_chat_completions' || capability === 'openai') return 'OpenAI Chat'
  if (capability === 'openai_responses' || capability === 'responses') return 'OpenAI Responses'
  if (capability === 'anthropic_messages' || capability === 'anthropic') return 'Anthropic Messages'
  if (capability === 'gemini_generate_content' || capability === 'gemini_interactions') return 'Gemini'
  return capability
}

function configProvider(name: string) {
  return read(config)?.providers.find((provider) => provider.name === name)
}

// Resolve the display name of one provider model from the status metadata,
// the config's explicit model entry, or the discovery cache. Falls back to the
// model id so existing configs and mocks without names render unchanged.
function providerModelName(provider: ProviderView, modelId: string): string {
  const fromStatus = provider.modelNames?.[modelId]
  if (typeof fromStatus === 'string' && fromStatus.trim()) return fromStatus.trim()
  const cfg = configProvider(provider.name)
  const explicit = cfg?.models?.find((model) => model.id === modelId)?.name
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim()
  const cache = read(config)?.modelNames ?? {}
  const keys = [`${provider.name}\u0000${modelId}`]
  const baseUrl = String(provider.baseUrl ?? cfg?.baseUrl ?? '').replace(/\/+$/, '')
  if (baseUrl) {
    const lower = baseUrl.toLowerCase()
    if (baseUrl !== lower) keys.push(`url:${baseUrl}\u0000${modelId}`)
    keys.push(`url:${lower}\u0000${modelId}`)
  }
  for (const key of keys) {
    const hit = cache[key]
    if (typeof hit === 'string' && hit.trim()) return hit.trim()
  }
  return modelId
}

// Map a provider's model ids to resolved display names for pickers/tooltips.
function providerModelNames(provider: ProviderView): Record<string, string> {
  const names: Record<string, string> = {}
  for (const id of provider.models ?? []) {
    const name = providerModelName(provider, id)
    if (name && name !== id) names[id] = name
  }
  return names
}

// Cross-provider target label: `provider/model` stays recognizable while the
// model segment shows the resolved display name; unnamed models keep the id.
function providerModelLabel(provider: ProviderView, modelId: string, names?: Record<string, string>): string {
  const name = names?.[modelId]?.trim() || providerModelName(provider, modelId)
  return `${provider.name}/${name || modelId}`
}

// The worker slugs provider names on save (trim, lower-case, runs of other
// characters to '-'), so two names that slug alike are the same provider.
function providerNameKey(value: string) {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-')
}

// Naming for the add-key draft rows: resolve the name each row will be saved
// under, so the form shows the real value and fresh defaults step past names
// that already exist.
function existingProviderNames() {
  return new Set((read(config)?.providers ?? []).map((provider) => providerNameKey(provider.name)))
}

// Preset identity is the preset id a provider was created from, not its name:
// renaming a preset provider must not make that preset addable again.
function addedPresetIds() {
  return new Set(
    (read(config)?.providers ?? [])
      .map((provider) => provider.preset)
      .filter((preset): preset is string => typeof preset === 'string' && preset.length > 0)
  )
}

// A custom provider is identified by its name alone (the slug the worker
// stores), so it cannot take a name already in use or a preset id, the way
// OpenCode refuses a custom provider ID that already exists.
function customProviderNameProblem(name: string) {
  const locale = currentLocale()
  const key = providerNameKey(name)
  if (!key) return ''
  if (existingProviderNames().has(key)) return t(locale, 'provider.nameExists', { name: key })
  if (read(presetList).some((preset) => providerNameKey(preset.id) === key)) {
    return t(locale, 'provider.presetIdConflict', { name: key })
  }
  return ''
}

function existingSecretNames() {
  const names = new Set<string>()
  for (const provider of read(config)?.providers ?? []) {
    for (const key of provider.keys ?? []) names.add(key.secretKey)
  }
  return names
}

function uniqueProviderName(base: string, used: Set<string>) {
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base}-${index}`)) index++
  return `${base}-${index}`
}

// A preset provider's name is its preset id, fixed: that is the identity the
// picker and the one-provider-per-preset rule key on. It is still bumped past
// any provider that already uses the name, for a config written before the
// rule existed.
function presetProviderName() {
  return uniqueProviderName(read(presetId) || 'provider', existingProviderNames())
}

// Naming for the add-key draft rows: blank rows become `key-1`, `key-2`, ...
// skipping any name already taken and any name typed in another row.
function draftKeyNames(drafts: KeyDraft[], taken: Set<string>) {
  const used = new Set(taken)
  const blocked = new Set(taken)
  for (const draft of drafts) {
    const typed = draft.name.trim()
    if (typed) blocked.add(typed)
  }
  return drafts.map((draft) => {
    const typed = draft.name.trim()
    if (typed) return reserveName(typed, used)
    let index = 1
    let candidate = `key-${index}`
    while (used.has(candidate) || blocked.has(candidate)) {
      index += 1
      candidate = `key-${index}`
    }
    used.add(candidate)
    return candidate
  })
}

function reserveName(desired: string, used: Set<string>) {
  let candidate = desired
  let index = 1
  while (used.has(candidate)) {
    index += 1
    candidate = `${desired}-${index}`
  }
  used.add(candidate)
  return candidate
}

// ---------------------------------------------------------------------------
// Loading and mutations
// ---------------------------------------------------------------------------
let keyQuotaRefreshInFlight = false
let lastKeyQuotaRefresh = 0
async function refreshKeyQuotas(force = false) {
  if (keyQuotaRefreshInFlight) return
  if (!force && Date.now() - lastKeyQuotaRefresh < 20_000) return
  keyQuotaRefreshInFlight = true
  lastKeyQuotaRefresh = Date.now()
  try {
    const result = await plugin.request('router.keyUsage', force ? { refresh: true } : {})
    setIfChanged(keyQuotaReports, result.providers)
  } catch {
    // Provider usage is optional; keep the last successful snapshot.
  } finally {
    keyQuotaRefreshInFlight = false
  }
}

async function refreshUsage(targetWindow?: UsageWindow) {
  const win = targetWindow ?? currentUsageWindow()
  set(usageRefreshing, true)
  try {
    const metrics = await plugin.request('router.usage', { window: win })
    set(usage, metrics)
    if (targetWindow && targetWindow !== read(usageTimeWindow)) {
      set(usageTimeWindow, targetWindow)
    }
  } catch (cause) {
    set(error, noticeKey('errors.usageRefreshFailed', { reason: (cause as Error).message }))
  } finally {
    set(usageRefreshing, false)
  }
}

// The 5-second status poll usually reads the same values again; setting an
// atom with a fresh but equal object still re-renders the whole panel (and an
// open Select jumps back to the top). Only notify when the JSON differs.
function setIfChanged<T>(atom: Atom<T>, value: T) {
  if (JSON.stringify(read(atom)) === JSON.stringify(value)) return
  set(atom, value)
}

async function refresh({
  clearError = true,
  presets = false,
  config: withConfig = true
}: { clearError?: boolean; presets?: boolean; config?: boolean } = {}) {
  if (clearError) set(error, null)
  try {
    const activeWindow = currentUsageWindow()
    // The preset list is the whole models.dev catalog (~300 providers): fetch
    // it on the first load and after an explicit catalog refresh, not on
    // every 5-second status poll.
    const loadPresets = presets || read(presetList).length === 0
    const [status, loadedConfig, metrics, presetsResult] = await Promise.all([
      plugin.request('router.status', {}),
      withConfig ? plugin.request('router.config.get', {}) : Promise.resolve(null),
      plugin.request('router.usage', { window: activeWindow }).catch(() => null),
      loadPresets
        ? plugin.request('router.presets', {}).catch(() => ({ presets: [] as ProviderPreset[], templates: [] as CustomProviderTemplate[] }))
        : Promise.resolve(null)
    ])
    setIfChanged(running, status.running)
    setIfChanged(host, status.host)
    setIfChanged(port, status.port)
    setIfChanged(portDraft, String(status.port))
    setIfChanged(providers, status.providers)
    setIfChanged(policies, status.policies)
    setIfChanged(aliases, status.aliases)
    setIfChanged(clientKeys, status.clientKeys)
    setIfChanged(agentList, status.agents ?? [])
    setIfChanged(agentModelChoices, status.modelChoices ?? [])
    setIfChanged(routeFailovers, status.routeFailovers ?? {})
    setIfChanged(routeRequests, status.routeRequests ?? {})
    if (read(logLive)) setIfChanged(logs, status.logs)
    if (loadedConfig) setIfChanged(config, loadedConfig.config)
    setIfChanged(usage, metrics)
    if (presetsResult) {
      setIfChanged(presetList, presetsResult.presets)
      setIfChanged(templateList, presetsResult.templates ?? [])
    }
  } catch (cause) {
    set(error, noticeKey('errors.statusFailed', { reason: (cause as Error).message }))
  } finally {
    if (!read(loaded)) set(loaded, true)
    void refreshKeyQuotas()
  }
}

async function mutate(name: 'router.start' | 'router.stop' | 'router.restart') {
  set(error, null)
  flash(null)
  try {
    await plugin.request(name, {})
    flash(noticeKey(name === 'router.stop' ? 'flash.gatewayStopped' : 'flash.gatewayRunning'))
    await refresh()
  } catch (cause) {
    set(error, noticeKey(name === 'router.stop' ? 'errors.stopFailed' : name === 'router.start' ? 'errors.startFailed' : 'errors.restartFailed', { reason: (cause as Error).message }))
  }
}

// The port lives in Orca's plugin settings (retries and timeouts read it the
// same way). Changing it restarts a running gateway so the new address applies
// immediately; a stopped one picks it up on the next start.
async function saveGatewayPort() {
  const next = Number(read(portDraft).trim())
  if (!Number.isInteger(next) || next < 1024 || next > 65535) {
    set(error, noticeKey('errors.portRange'))
    return
  }
  const wasRunning = read(running)
  set(error, null)
  flash(null)
  set(savingPort, true)
  try {
    await settings.set('port', next)
    if (wasRunning) {
      const result = await plugin.request('router.restart', {})
      await refresh()
      if (!result.running) {
        set(error, noticeKey('errors.portInUse', { port: next }))
        return
      }
      flash(noticeKey('flash.gatewayRestarted', { port: next }))
    } else {
      await refresh()
      flash(noticeKey('flash.gatewayPortSet', { port: next }))
    }
    set(editingPort, false)
  } catch (cause) {
    set(error, noticeKey('errors.portChangeFailed', { reason: (cause as Error).message }))
  } finally {
    set(savingPort, false)
  }
}

async function testProviders() {
  set(error, null)
  flash(null)
  try {
    const { results } = await plugin.request('router.test', {})
    await refresh()
    const down = results.filter((result) => !result.ok)
    const fastest = results
      .filter((result) => result.ok && Number.isFinite(result.latencyMs))
      .sort((a, b) => a.latencyMs - b.latencyMs)[0]
    const fastestNote = fastest ? t(currentLocale(), 'flash.fastestNote', { provider: fastest.provider, latency: fastest.latencyMs ?? 0 }) : ''
    if (down.length) {
      set(
        error,
        noticeRaw(`Unreachable: ${down.map((result) => `${result.provider}${result.message ? ` (${result.message})` : ''}`).join(', ')}`)
      )
    } else {
      flash(noticeKey('flash.providersReachable', { count: results.length, fastest: fastestNote }))
    }
  } catch (cause) {
    set(error, noticeKey('errors.connectivityTestFailed', { reason: (cause as Error).message }))
  }
}

async function testProvider(name: string) {
  set(error, null)
  flash(null)
  try {
    const { results } = await plugin.request('router.testProvider', { provider: name })
    await refresh()
    const result = results[0]
    if (result?.ok) {
      flash(noticeKey('flash.providerReachable', { name, latency: result.latencyMs ?? '—' }))
    } else {
      set(error, noticeKey('errors.providerTestFailed', {
        name,
        status: result?.status ? t(currentLocale(), 'errors.httpStatusSuffix', { status: result.status }) : '',
        reason: result?.message ? t(currentLocale(), 'errors.reasonSuffix', { reason: result.message }) : ''
      }))
    }
  } catch (cause) {
    set(error, noticeKey('errors.testFailed', { reason: (cause as Error).message }))
  }
}

function parseMaybe(value: string) {
  const text = value.trim()
  if (!text) return ''
  try {
    return JSON.parse(text)
  } catch {
    return value
  }
}

// `modelWindows` and `modelNames` are populated by the worker (model discovery
// and the models.dev sync), never edited here, and re-merged from the worker's
// live copy on save. They grow with every discovered model, so round-tripping
// the whole cache through the panel can exceed Orca's panel-message size limit
// (64 KB) and make every save fail with "Message exceeds the size limit." Send
// everything the panel actually owns, but leave those caches out of the wire
// payload.
function configSavePayload(next: RouterConfig): RouterConfig {
  const payload = { ...next } as RouterConfig & { modelWindows?: unknown; modelNames?: unknown }
  delete payload.modelWindows
  delete payload.modelNames
  return payload
}

async function saveConfig(mutator: (next: RouterConfig) => void) {
  const snapshot = read(config)
  if (!snapshot) {
    set(error, noticeKey('errors.configNotLoaded'))
    return false
  }
  // The poll reads the config only once a minute (and not at all while the
  // panel is hidden); a whole-config save must start from what the worker has
  // now or it would clobber a change made elsewhere since the panel loaded.
  let current = snapshot
  try {
    const fresh = await plugin.request('router.config.get', {})
    if (fresh?.config) current = fresh.config
  } catch { /* keep the snapshot the panel has */ }
  const next = structuredClone(current)
  mutator(next)
  try {
    await plugin.request('router.config.save', { config: configSavePayload(next) })
    set(config, next)
    await refresh()
    return true
  } catch (cause) {
    set(error, noticeKey('errors.saveFailed', { reason: translateWorkerMessage((cause as Error).message, currentLocale()) }))
    return false
  }
}

async function dismissMigrationReport() {
  const saved = await saveConfig((next) => {
    next.migration = []
  })
  if (saved) flash(noticeKey('flash.migrationDismissed'))
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------
// Leaving the add-provider page abandons a web-chat login: stop its polling,
// cancel the browser session, and clear the transient paste/reconnect state.
async function closeWebchatFlows() {
  for (const service of WEBCHAT_SERVICES) {
    const transport = service.transport
    stopWebchatPoll(transport)
    if (read(webchatLogins)[transport]) {
      await plugin.request('router.webchat.auth.cancel', { provider: transport }).catch(() => {})
    }
  }
  set(webchatLogins, {})
  set(webchatPasteFor, '')
  set(webchatPasteText, '')
  set(webchatReconnectFor, '')
}

function resetAddProviderDraft() {
  set(addMode, 'preset')
  set(presetId, '')
  set(presetFilter, '')
  set(presetOpen, false)
  set(presetKeys, [blankKeyDraft()])
  set(customName, '')
  set(customEnabled, true)
  set(customEndpoints, [{ baseUrl: '', protocols: ['openai'] }])
  set(customModels, '')
  set(customKeys, [blankKeyDraft()])
  set(customUsageDraft, { endpoint: '', auth: 'provider-api-key', meters: '' })
  set(customTemplate, '')
}

// Prefill the Custom provider form from one of the third-party gateway
// templates. It is still a custom provider: everything stays editable.
function applyCustomTemplate(id: string) {
  set(customTemplate, id)
  const template = read(templateList).find((item) => item.id === id)
  if (!template) {
    if (!id) {
      set(customName, '')
      set(customEndpoints, [{ baseUrl: '', protocols: ['openai'] }])
      set(customModels, '')
      set(customUsageDraft, { endpoint: '', method: 'GET', auth: 'provider-api-key', meters: '' })
    }
    return
  }
  set(customName, template.id)
  set(customEndpoints, [{ baseUrl: template.baseUrl, protocols: [...template.protocols] }])
  set(customModels, (template.defaultModels ?? []).join('\n'))
  set(customUsageDraft, template.usage
    ? {
        endpoint: template.usage.endpoint,
        method: template.usage.method === 'POST' ? 'POST' : 'GET',
        auth: template.usage.auth === 'none' ? 'none' : 'provider-api-key',
        meters: JSON.stringify(template.usage.mapping?.meters ?? [])
      }
    : { endpoint: '', method: 'GET', auth: 'provider-api-key', meters: '' })
}

function openAddProvider() {
  resetAddProviderDraft()
  set(addProviderOpen, true)
}

function exitAddProvider() {
  closeModelPicker()
  void closeWebchatFlows()
  resetAddProviderDraft()
  set(addProviderOpen, false)
}

// Switching away from Web chat abandons the login the same way Back does:
// stop its poll, cancel the browser session, and clear the transient state.
function switchAddMode(next: 'preset' | 'custom' | 'webchat') {
  if (read(addMode) === 'webchat' && next !== 'webchat') void closeWebchatFlows()
  set(addMode, next)
}

async function addPresetProvider() {
  const id = read(presetId).trim()
  if (!id) {
    set(error, noticeKey('errors.choosePresetFirst'))
    return
  }
  if (addedPresetIds().has(id)) {
    set(error, noticeKey('errors.presetAlreadyAdded', { id }))
    return
  }
  set(error, null)
  flash(null)
  try {
    const result = await plugin.request('router.provider.addPreset', {
      presetId: id,
      name: presetProviderName()
    })
    let added = 0
    try {
      added = await addDraftKeys(result.provider, read(presetKeys), existingSecretNames())
    } catch (cause) {
      set(error, noticeKey('errors.keySaveFailedAfterProvider', { reason: (cause as Error).message }))
    }
    flash(added
      ? noticeKey(added === 1 ? 'flash.providerAddedOne' : 'flash.providerAddedMany', { name: result.provider, count: added })
      : noticeKey('flash.providerAdded', { name: result.provider }))
    set(presetId, '')
    set(presetKeys, [blankKeyDraft()])
    set(addProviderOpen, false)
    closeModelPicker()
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.addProviderFailed', { reason: (cause as Error).message }))
  }
}

async function addCustomProvider() {
  const name = read(customName).trim()
  const endpoints = read(customEndpoints)
    .map((endpoint) => ({
      baseUrl: endpoint.baseUrl.trim().replace(/\/+$/, ''),
      protocols: [...new Set(endpoint.protocols.filter(Boolean))]
    }))
    .filter((endpoint) => endpoint.baseUrl)
  if (!name || !endpoints.length) {
    set(error, noticeKey('errors.customProviderNeedsNameAndUrl'))
    return
  }
  const nameProblem = customProviderNameProblem(name)
  if (nameProblem) {
    set(error, noticeRaw(nameProblem))
    return
  }
  if (!endpoints.some((endpoint) => endpoint.protocols.length)) {
    set(error, noticeKey('errors.enableOneProtocol'))
    return
  }
  const protocols = [...new Set(endpoints.flatMap((endpoint) => endpoint.protocols))]
  const models = parseModelLines(read(customModels)).map(({ id, name, contextWindow, maxOutput, cost }) => ({
    id,
    ...(name ? { name } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutput ? { maxOutput } : {}),
    ...(cost ? { cost } : {})
  }))
  set(error, null)
  flash(null)
  const saved = await saveConfig((next) => {
    next.providers.push({ name, type: 'custom', baseUrl: endpoints[0].baseUrl, endpoints, protocols, models, keys: [], enabled: read(customEnabled) })
  })
  if (!saved) return
  let added = 0
  try {
    added = await addDraftKeys(name, read(customKeys), existingSecretNames())
  } catch (cause) {
    set(error, noticeKey('errors.keySaveFailedAfterProvider', { reason: (cause as Error).message }))
  }
  // The Edit form carries a Usage source group too, so save a connector here
  // when the user filled one in.
  const usage = read(customUsageDraft)
  const usageEndpoint = usage.endpoint.trim()
  if (/^https?:\/\//i.test(usageEndpoint)) {
    try {
      const meters: unknown = JSON.parse(usage.meters || '[]')
      if (Array.isArray(meters) && meters.length) {
        await plugin.request('router.provider.usage', {
          provider: name,
          usageFetch: {
            enabled: true,
            connectors: [{
              id: 'custom',
              type: 'http-json',
              endpoint: usageEndpoint,
              method: usage.method === 'POST' ? 'POST' : 'GET',
              auth: usage.auth === 'none' ? 'none' : 'provider-api-key',
              mapping: { meters: meters as UsageMeterMapping[] }
            }]
          }
        })
      }
    } catch {
      set(error, noticeKey('errors.usageSourceNotSaved'))
    }
  }
  flash(added
    ? noticeKey(added === 1 ? 'flash.providerAddedOne' : 'flash.providerAddedMany', { name, count: added })
    : noticeKey('flash.providerAdded', { name }))
  set(customName, '')
  set(customEnabled, true)
  set(customEndpoints, [{ baseUrl: '', protocols: ['openai'] }])
  set(customModels, '')
  set(customKeys, [blankKeyDraft()])
  set(customUsageDraft, { endpoint: '', method: 'GET', auth: 'provider-api-key', meters: '' })
  set(customTemplate, '')
  set(addProviderOpen, false)
  closeModelPicker()
  await refresh()
}

async function removeProvider(name: string) {
  closeModelPicker()
  await saveConfig((next) => {
    next.providers = next.providers.filter((provider) => provider.name !== name)
  })
}

// Add every filled draft row to a provider's key pool. Limits are validated up
// front so a bad row does not leave a partial batch behind. Returns how many
// keys were added.
async function addDraftKeys(providerName: string, drafts: KeyDraft[], taken: Set<string>) {
  const locale = currentLocale()
  const names = draftKeyNames(drafts, taken)
  const rows = drafts
    .map((draft, index) => ({ draft, name: names[index], position: index }))
    .filter((row) => row.draft.value.trim())
  if (!rows.length) return 0
  const parsedLimits: (Record<string, unknown> | undefined)[] = []
  for (let index = 0; index < rows.length; index++) {
    const text = rows[index].draft.limits.trim()
    if (!text) {
      parsedLimits.push(undefined)
      continue
    }
    try {
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected a JSON object')
      parsedLimits.push(parsed as Record<string, unknown>)
    } catch (cause) {
      throw new Error(
        t(locale, 'errors.keyLimitsIndexed', { index: rows[index].position + 1, reason: (cause as Error).message })
      )
    }
  }
  for (let index = 0; index < rows.length; index++) {
    const { draft, name } = rows[index]
    await plugin.request('router.key.add', {
      provider: providerName,
      secretKey: name,
      value: draft.value.trim(),
      ...(draft.priority.trim() ? { priority: Number(draft.priority) } : {}),
      ...(draft.weight.trim() ? { weight: Number(draft.weight) } : {}),
      ...(parsedLimits[index] ? { limits: parsedLimits[index] } : {})
    })
  }
  return rows.length
}

async function submitKeyDrafts(providerName: string) {
  const drafts = read(keyDrafts)
  const rows = drafts.filter((draft) => draft.value.trim())
  if (!rows.length) {
    set(error, noticeKey('errors.addOneApiKey'))
    return
  }
  set(error, null)
  flash(null)
  try {
    const added = await addDraftKeys(providerName, drafts, existingSecretNames())
    set(keyDrafts, [])
    set(keyFormFor, '')
    flash(noticeKey('flash.keysSaved', { count: added, name: providerName }))
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.keyFailed', { reason: (cause as Error).message }))
  }
}

function updateKeyDraft(index: number, patch: Partial<KeyDraft>) {
  set(
    keyDrafts,
    read(keyDrafts).map((draft, position) => (position === index ? { ...draft, ...patch } : draft))
  )
}

function removeKeyDraft(index: number) {
  set(
    keyDrafts,
    read(keyDrafts).filter((_, position) => position !== index)
  )
}

// Generic draft-row helpers for the add-provider forms, which keep their own
// key arrays rather than the card's shared `keyDrafts`.
function patchDraft(target: Atom<KeyDraft[]>, index: number, patch: Partial<KeyDraft>) {
  update(target, (list) => list.map((draft, position) => (position === index ? { ...draft, ...patch } : draft)))
}

function dropDraft(target: Atom<KeyDraft[]>, index: number) {
  update(target, (list) => list.filter((_, position) => position !== index))
}

function appendDraft(target: Atom<KeyDraft[]>) {
  update(target, (list) => [...list, blankKeyDraft()])
}

async function updateProviderKey(
  providerName: string,
  secretKey: string,
  patch: { enabled?: boolean; id?: string; value?: string; priority?: number; weight?: number; limits?: Record<string, unknown> }
) {
  set(error, null)
  flash(null)
  try {
    await plugin.request('router.key.update', { provider: providerName, secretKey, ...patch })
    await refresh()
    return true
  } catch (cause) {
    set(error, noticeKey('errors.keyUpdateFailed', { reason: (cause as Error).message }))
    return false
  }
}

async function removeProviderKey(providerName: string, secretKey: string) {
  set(error, null)
  flash(null)
  try {
    await plugin.request('router.key.remove', { provider: providerName, secretKey })
    flash(noticeKey('flash.keyRemoved', { name: providerName }))
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.removeKeyFailed', { reason: (cause as Error).message }))
  }
}

async function clearKeyBlock(providerName: string, key: { secretKey?: string; id?: string }) {
  set(error, null)
  flash(null)
  try {
    const result = await plugin.request('router.keyBlock.clear', {
      provider: providerName,
      secretKey: key.secretKey,
      id: key.id
    })
    if (result.cleared) flash(noticeKey('flash.markCleared', { key: key.id ?? key.secretKey ?? 'key' }))
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.clearMarkFailed', { reason: (cause as Error).message }))
  }
}

function startKeyEdit(providerName: string, key: { secretKey?: string; id?: string; priority?: number; weight?: number; limits?: Record<string, unknown> }) {
  const id = key.secretKey || key.id || ''
  set(keyEditFor, `key-edit:${providerName}:${id}`)
  set(keyEditName, key.id ?? '')
  set(keyEditValue, '')
  set(keyEditValueOpen, false)
  set(keyEditValueLoading, false)
  set(keyEditPriority, String(key.priority ?? 0))
  set(keyEditWeight, String(key.weight ?? 1))
  set(keyEditLimits, key.limits && Object.keys(key.limits).length ? JSON.stringify(key.limits) : '')
}

function closeKeyEdit() {
  set(keyEditFor, '')
  set(keyEditValue, '')
  set(keyEditValueOpen, false)
  set(keyEditValueLoading, false)
}

async function openKeyValueEdit(providerName: string, secretKey: string) {
  const token = `key-edit:${providerName}:${secretKey}`
  set(error, null)
  flash(null)
  set(keyEditValueLoading, true)
  try {
    const value = await providerKeyValue(secretKey)
    if (read(keyEditFor) !== token) return
    set(keyEditValue, value)
    set(keyEditValueOpen, true)
  } catch (cause) {
    if (read(keyEditFor) !== token) return
    set(error, noticeKey('errors.editKeyFailed', { reason: (cause as Error).message }))
  } finally {
    set(keyEditValueLoading, false)
  }
}

async function saveKeyEdit(providerName: string, secretKey: string) {
  let limits: Record<string, unknown> = {}
  const limitsText = read(keyEditLimits).trim()
  if (limitsText) {
    try {
      const parsed = JSON.parse(limitsText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected a JSON object')
      limits = parsed as Record<string, unknown>
    } catch (cause) {
      set(error, noticeKey('errors.keyLimitsJson', { reason: (cause as Error).message }))
      return
    }
  }
  set(error, null)
  const saved = await updateProviderKey(providerName, secretKey, {
    id: read(keyEditName).trim() || undefined,
    value: read(keyEditValue).trim() || undefined,
    priority: Number(read(keyEditPriority)) || 0,
    weight: Number(read(keyEditWeight)) || 1,
    limits
  })
  if (saved) {
    closeKeyEdit()
    flash(noticeKey('flash.keyOptionsSaved', { name: providerName }))
  }
}

async function saveKeyValueEdit(providerName: string, secretKey: string) {
  const value = read(keyEditValue).trim()
  if (!value) {
    set(error, noticeKey('errors.enterKeyValue'))
    return
  }
  set(error, null)
  const saved = await updateProviderKey(providerName, secretKey, { value })
  if (saved) {
    set(keyEditValue, '')
    set(keyEditValueOpen, false)
    flash(noticeKey('flash.apiKeyUpdated', { name: providerName }))
  }
}

// Key values never live in the config (which stores secret names only), so
// copying reads the encrypted value from Orca's secret store on demand.
async function providerKeyValue(secretKey: string) {
  const locale = currentLocale()
  const value = await secrets.get(secretKey)
  if (!value) throw new Error(t(locale, 'provider.noStoredValue', { key: secretKey }))
  return value
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    return
  } catch {
    // Older/embedded renderers can refuse the async clipboard API; the
    // selection-based path still works from the button's user gesture.
    const area = document.createElement('textarea')
    area.value = value
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    if (!copied) throw new Error('clipboard is unavailable')
  }
}

async function copyProviderKey(secretKey: string) {
  set(error, null)
  flash(null)
  try {
    const value = await providerKeyValue(secretKey)
    await copyText(value)
    flash(noticeKey('flash.copiedToClipboard', { what: secretKey }))
  } catch (cause) {
    set(error, noticeKey('errors.copyKeyFailed', { reason: (cause as Error).message }))
  }
}

// The picker is global so only one fetched list is open at a time: a list on
// another provider (or in the add/edit form) closes when a new fetch lands.
function openModelPicker(
  token: string,
  fetched: string[],
  existingIds: string[],
  names: Record<string, string> = {},
  options: { showMissing?: boolean } = {}
) {
  const known = new Set(existingIds)
  const seen = new Set<string>()
  const choices: ModelChoice[] = []
  for (const id of fetched) {
    const trimmed = id.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    const name = typeof names[trimmed] === 'string' ? names[trimmed].trim() : ''
    choices.push({
      id: trimmed,
      ...(name && name !== trimmed ? { name } : {}),
      checked: known.has(trimmed),
      existing: known.has(trimmed)
    })
  }
  // Keep locally configured models that the endpoint did not return visible,
  // so they can be deliberately removed. Default them to checked to preserve
  // the previous "keep unknown extras" behavior. Catalog browsing is additive,
  // so it does not mark saved models as missing.
  if (options.showMissing !== false) {
    for (const raw of existingIds) {
      const trimmed = raw.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      const name = typeof names[trimmed] === 'string' ? names[trimmed].trim() : ''
      choices.push({
        id: trimmed,
        ...(name && name !== trimmed ? { name } : {}),
        checked: true,
        existing: true,
        missing: true
      })
    }
  }
  set(modelPickerFor, token)
  set(modelPickerFilter, '')
  set(modelPickerChoices, choices)
}

function closeModelPicker() {
  set(modelPickerFor, '')
  set(modelPickerChoices, [])
  set(modelPickerFilter, '')
}

function toggleModelChoice(id: string, checked: boolean) {
  update(modelPickerChoices, (list) =>
    list.map((choice) => (choice.id === id ? { ...choice, checked } : choice))
  )
}

// Bulk actions take explicit ids, so callers can target every fetched model or
// only the rows left after filtering by name.
function setModelChoices(ids: string[], checked: boolean) {
  const target = new Set(ids)
  update(modelPickerChoices, (list) =>
    list.map((choice) => (target.has(choice.id) ? { ...choice, checked } : choice))
  )
}

function applyPickedModelsTo(target: Atom<string>, label: string) {
  const choices = read(modelPickerChoices)
  const selected = choices.filter((choice) => choice.checked).map((choice) => choice.id)
  const fetched = new Set(choices.map((choice) => choice.id))
  const selectedSet = new Set(selected)
  // Keep the full original line (`id | context | output`) for surviving models
  // so re-picking cannot drop a hand-written window override.
  const rawLines = read(target).split(/\n/).map((line) => line.trim()).filter(Boolean)
  const lineById = new Map(rawLines.map((line) => [line.split('|')[0].trim(), line]))
  const next = modelTextIds(read(target)).filter((id) => !fetched.has(id) || selectedSet.has(id))
  const seen = new Set(next)
  for (const id of selected) {
    if (seen.has(id)) continue
    seen.add(id)
    next.push(id)
  }
  set(error, null)
  set(target, next.map((id) => lineById.get(id) ?? id).join('\n'))
  closeModelPicker()
  flash(noticeKey('flash.labelModelCount', { label, count: next.length }))
}

// Save the selected fetched models as the provider's endpoint list. Models the
// endpoint did not return stay put, so hand-written extras are never dropped;
// unchecking a fetched model removes it. Known entries keep their
// description/pricing metadata.
async function savePickedModels(name: string) {
  const cfg = configProvider(name)
  if (!cfg) {
    set(error, noticeKey('errors.providerGone', { name }))
    return
  }
  const choices = read(modelPickerChoices)
  const selected = choices.filter((choice) => choice.checked).map((choice) => choice.id)
  const fetched = new Set(choices.map((choice) => choice.id))
  const selectedSet = new Set(selected)
  const known = new Map((cfg.models ?? []).map((model) => [model.id, model]))
  const ids = (cfg.models ?? [])
    .map((model) => model.id)
    .filter((id) => !fetched.has(id) || selectedSet.has(id))
  const seen = new Set(ids)
  for (const id of selected) {
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  set(error, null)
  flash(null)
  set(modelPickerSaving, true)
  try {
    const saved = await saveConfig((next) => {
      const provider = next.providers.find((item) => item.name === name)
      if (!provider) return
      provider.models = ids.map((id) => known.get(id) ?? { id })
    })
    if (!saved) return
    closeModelPicker()
    flash(noticeKey('flash.modelsSaved', { count: ids.length, name }))
  } finally {
    set(modelPickerSaving, false)
  }
}

// Route target editor variant of the cross-provider pull: fetch every provider,
// then offer the models that are not saved to their provider yet as extra target
// choices. Ticking one adds it as a target; saving the route also writes it into
// that provider's model list, so there is no second list to reconcile.
async function fetchRouteModels() {
  set(error, null)
  flash(null)
  set(globalModelsFetching, true)
  try {
    const result = await plugin.request('router.discoverAllModels', {})
    const existing = new Set<string>()
    for (const provider of read(providers)) {
      for (const model of provider.models ?? []) existing.add(`${provider.name}\u0000${model}`)
    }
    const fetched: ModelTarget[] = []
    const discoveredNames: Record<string, string> = {}
    const seen = new Set<string>()
    let total = 0
    let failed = 0
    for (const entry of result.providers) {
      if (entry.error) failed++
      for (const raw of entry.models) {
        const id = raw.trim()
        if (!id) continue
        const key = `${entry.provider}\u0000${id}`
        if (seen.has(key)) continue
        seen.add(key)
        total++
        const name = entry.names?.[id]
        if (typeof name === 'string' && name.trim()) discoveredNames[targetIdentity({ provider: entry.provider, model: id })] = name.trim()
        if (existing.has(key)) continue
        fetched.push({ provider: entry.provider, model: id })
      }
    }
    set(routeFetchedModels, fetched)
    set(routeFetchedNames, discoveredNames)
    flash(fetched.length
      ? noticeKey('flash.routeModelsFoundFresh', { total, fresh: fetched.length })
      : noticeKey('flash.routeModelsFoundAll', { total, failed }))
  } catch (cause) {
    set(error, noticeKey('errors.searchModelsFailed', { reason: (cause as Error).message }))
  } finally {
    set(globalModelsFetching, false)
  }
}

type ModelCost = { input?: number; output?: number; cache_read?: number; cache_write?: number; reasoning?: number }
type ParsedModelLine = { id: string; name?: string; contextWindow?: number; maxOutput?: number; cost?: ModelCost }

const MODEL_COST_COLUMNS = ['input', 'output', 'cache_read', 'cache_write'] as const

// Columns 4-7 of a model line: the models.dev `cost` shape, USD per 1M tokens.
function parseModelCost(parts: string[]): ModelCost | undefined {
  const cost: ModelCost = {}
  MODEL_COST_COLUMNS.forEach((field, index) => {
    const text = (parts[index] ?? '').trim()
    if (!text) return
    const value = Number(text)
    if (!Number.isFinite(value) || value < 0) return
    cost[field] = value
  })
  return Object.keys(cost).length ? cost : undefined
}

// A model line is `id`, or `id | contextWindow | maxOutput | input | output |
// cacheRead | cacheWrite` for providers whose /v1/models response does not
// expose limits and whose price models.dev does not carry. The extra columns
// are optional and stored on the model entry, which takes precedence over
// discovery data and the catalog.
function parseModelLines(text: string): ParsedModelLine[] {
  const entries: ParsedModelLine[] = []
  const seen = new Set<string>()
  for (const raw of text.split(/[\n,]/)) {
    const line = raw.trim()
    if (!line) continue
    const [idPart, contextPart, outputPart, ...costParts] = line.split('|').map((part) => part.trim())
    const id = idPart ?? ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const contextWindow = Number.parseInt(contextPart ?? '', 10)
    const maxOutput = Number.parseInt(outputPart ?? '', 10)
    const cost = parseModelCost(costParts)
    const name = (costParts[4] ?? '').trim()
    entries.push({
      id,
      ...(name ? { name } : {}),
      ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
      ...(Number.isFinite(maxOutput) && maxOutput > 0 ? { maxOutput } : {}),
      ...(cost ? { cost } : {})
    })
  }
  return entries
}

function modelTextIds(text: string) {
  return parseModelLines(text).map((entry) => entry.id)
}

function formatModelLines(
  models: { id: string; name?: string; contextWindow?: number; maxOutput?: number; cost?: ModelCost }[] | undefined
) {
  return (models ?? [])
    .map((model) => {
      const rates = model.cost ?? {}
      const cells: (string | number)[] = [
        model.id,
        model.contextWindow ?? '',
        model.maxOutput ?? '',
        rates.input ?? '',
        rates.output ?? '',
        rates.cache_read ?? '',
        rates.cache_write ?? '',
        model.name ?? ''
      ]
      while (cells.length > 1 && cells[cells.length - 1] === '') cells.pop()
      return cells.join(' | ')
    })
    .join('\n')
}

// The four columns are the UI's view of a model's cost; a `reasoning` rate a
// hand-edited config carries has no column and is kept as-is.
function mergeModelCost(cost: ModelCost | undefined, previous: ModelCost | undefined): ModelCost | undefined {
  if (!cost) return previous?.reasoning !== undefined ? { reasoning: previous.reasoning } : undefined
  return previous?.reasoning !== undefined ? { ...cost, reasoning: previous.reasoning } : cost
}

// Fill the custom provider's model textarea from its endpoint. The form is not
// saved yet, so the base URL, protocols and (optional) key come straight from
// the fields. The fetched list lands in the picker first.
async function fetchCustomModels() {
  const endpoint = read(customEndpoints)[0]
  const baseUrl = endpoint?.baseUrl.trim() ?? ''
  if (!baseUrl) {
    set(error, noticeKey('errors.baseUrlBeforeFetch'))
    return
  }
  const protocols = endpoint.protocols
  set(error, null)
  flash(null)
  set(fetchingModels, true)
  try {
    const keyValue = read(customKeys)
      .map((draft) => draft.value.trim())
      .find(Boolean)
    const result = await plugin.request('router.discoverModels', {
      baseUrl,
      protocols,
      ...(keyValue ? { value: keyValue } : {})
    })
    openModelPicker('custom', result.models, modelTextIds(read(customModels)), result.names ?? {})
    flash(noticeKey('flash.modelsFound', { count: result.models.length }))
  } catch (cause) {
    set(error, noticeKey('errors.fetchModelsFailed', { reason: (cause as Error).message }))
  } finally {
    set(fetchingModels, false)
  }
}

// Fill the provider edit model textarea from the saved provider (its endpoint
// and enabled key). Nothing is persisted until Save changes.
async function fetchEditModels(name: string) {
  set(error, null)
  flash(null)
  set(fetchingModels, true)
  try {
    const result = await plugin.request('router.discoverModels', { provider: name })
    openModelPicker(`edit:${name}`, result.models, modelTextIds(read(providerEditModels)), result.names ?? {})
    flash(noticeKey('flash.modelsFoundFor', { count: result.models.length, name }))
  } catch (cause) {
    set(error, noticeKey('errors.fetchModelsFailed', { reason: (cause as Error).message }))
  } finally {
    set(fetchingModels, false)
  }
}

// Preset providers keep a curated saved list; browsing the models.dev catalog
// lets the person search by display name or id and add individual models
// without importing the whole catalog.
async function fetchCatalogModels(name: string) {
  const cfg = configProvider(name)
  if (!cfg?.preset) {
    set(error, noticeKey('errors.providerNotPreset', { name }))
    return
  }
  set(error, null)
  flash(null)
  set(fetchingModels, true)
  try {
    const result = await plugin.request('router.presetModels', { preset: cfg.preset })
    openModelPicker(`catalog:${name}`, result.models, modelTextIds(read(providerEditModels)), result.names ?? {}, { showMissing: false })
    flash(noticeKey('flash.catalogModelsFound', { count: result.models.length, name }))
  } catch (cause) {
    set(error, noticeKey('errors.browseCatalogFailed', { reason: (cause as Error).message }))
  } finally {
    set(fetchingModels, false)
  }
}

// Open the provider's model picker from its row by fetching the provider's
// endpoint, same as the edit form's "Fetch models". Saved models missing from
// the endpoint stay visible (marked "not returned") so they can be removed.
// Applying saves the provider's model list immediately.
async function openProviderModelPicker(provider: ProviderView) {
  const models = provider.models ?? []
  const names = providerModelNames(provider)
  set(error, null)
  flash(null)
  set(fetchingModels, true)
  try {
    const result = await plugin.request('router.discoverModels', { provider: provider.name })
    const fetched = result.models ?? []
    openModelPicker(`provider:${provider.name}`, fetched, models, { ...names, ...(result.names ?? {}) })
    flash(noticeKey('flash.modelsFoundFor', { count: fetched.length, name: provider.name }))
  } catch (cause) {
    set(error, noticeKey('errors.fetchModelsFailed', { reason: (cause as Error).message }))
  } finally {
    set(fetchingModels, false)
  }
}

function usageMeterSummary(meters: ProviderUsageMeter[]) {
  return meters
    .map((meter) => {
      const value = meter.remaining ?? meter.used ?? meter.limit
      return t(currentLocale(), 'usage.meterLine', { label: meter.label ?? meter.id ?? t(currentLocale(), 'usage.meterFallback'), value: value ?? t(currentLocale(), 'usage.na'), unit: meter.unit ?? '' }).trim()
    })
    .join('; ')
}

async function fetchUsage(name: string) {
  set(error, null)
  flash(null)
  set(usageBusy, name)
  set(usageNote, null)
  set(usageDetected, null)
  try {
    const result = await plugin.request('router.keyUsage', { provider: name, refresh: true })
    const report = result.providers.find((item) => item.provider === name)
    if (report?.keys.length) {
      const current = read(keyQuotaReports)
      set(keyQuotaReports, [...current.filter((item) => item.provider !== name), report])
      lastKeyQuotaRefresh = Date.now()
      const summary = report.keys
      .map((key) => {
        const meters = usageMeterSummary(key.meters)
        if (!meters) return ''
        return report.keys.length > 1 ? `${key.id || key.secretKey}: ${meters}` : meters
      })
      .filter(Boolean)
      .join('; ')
    const errors = report.keys.flatMap((key) => key.errors)
      set(usageNote, {
        provider: name,
        notice: summary
          ? noticeRaw(summary) // meter summary is data-driven (labels/ids), keep raw
          : noticeKey(errors.length ? 'usageNote.failed' : 'usageNote.noMeters', { reason: errors[0]?.message ?? '' }),
        tone: summary ? 'success' : 'danger'
      })
      return
    }
    if (report?.reason === 'no-keys') {
      set(usageNote, { provider: name, notice: noticeKey('usageNote.addKeyFirst'), tone: 'neutral' })
      return
    }
    if (report?.reason === 'error') {
      set(usageNote, { provider: name, notice: noticeKey('usageNote.endpointUnreadable'), tone: 'danger' })
      return
    }
    // No saved connector: try a few well-known balance endpoints once, using
    // the provider key. Nothing is saved until the user accepts the result.
    const probe = await plugin.request('router.usageProbe', { provider: name })
    if (probe.ok && probe.meters?.length) {
      const secretKey = probe.secretKey ?? ''
      if (secretKey) {
        const current = read(keyQuotaReports).filter((item) => item.provider !== name)
        set(keyQuotaReports, [
          ...current,
          {
            provider: name,
            keys: [{
              id: 'detected',
              secretKey,
              enabled: true,
              status: 'ok',
              meters: probe.meters,
              errors: [] as { message: string }[],
              fetchedAt: Date.now()
            }]
          }
        ])
      }
      if (probe.connector) {
        set(usageDetected, { provider: name, endpoint: probe.endpoint ?? probe.connector.endpoint, connector: probe.connector })
      }
      // Keep the detected bars visible until the user saves or dismisses them;
      // the periodic quota refresh would otherwise replace the list.
      lastKeyQuotaRefresh = Date.now()
      set(usageNote, {
        provider: name,
        notice: noticeKey('usageNote.detected', { summary: usageMeterSummary(probe.meters), endpoint: probe.endpoint ?? '' }),
        tone: 'success'
      })
      return
    }
    const tried = probe.tried?.length ?? 0
    const triedNote = tried
      ? noticeKey(tried === 1 ? 'usageNote.triedOne' : 'usageNote.triedMany', { count: tried })
      : null
    set(usageNote, {
      provider: name,
      notice: probe.reason === 'no-keys'
        ? noticeKey('usageNote.addKeyFirst')
        : noticeKey('usageNote.noSourceFound', { tried: triedNote ? noticeText(triedNote, currentLocale()) : '' }),
      tone: 'neutral',
      action: probe.reason === 'no-keys' ? undefined : 'configure'
    })
  } catch (cause) {
    set(usageNote, { provider: name, notice: noticeKey('usageNote.failed', { reason: (cause as Error).message }), tone: 'danger' })
  } finally {
    set(usageBusy, '')
  }
}

// Protocols an edited provider can expose. Kept in sync with the outbound
// translation layer in worker/sidecar.mjs.
const EDIT_PROTOCOLS = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'responses', label: 'Responses' },
  { id: 'gemini', label: 'Gemini' }
]

// Shared section shell for the Add provider and Edit provider forms so both
// read the same way: bold title, small inline description, grouped fields.
function FormGroup({
  title,
  description,
  children
}: {
  title: string
  description?: string
  children: WithChildren['children']
}) {
  return (
    <Box background="muted" radius="md" padding="sm">
      <Stack gap="sm">
        <Row gap="xs" wrap align="center">
          <Text size="sm" weight="semibold">
            {title}
          </Text>
          {description ? (
            <Text size="xs" muted>
              {description}
            </Text>
          ) : null}
        </Row>
        {children}
      </Stack>
    </Box>
  )
}

function ProtocolChips({
  active,
  onToggle
}: {
  active: (id: string) => boolean
  onToggle: (id: string, next: boolean) => void
}) {
  return (
    <Row gap="none" wrap>
      {EDIT_PROTOCOLS.map((protocol) => {
        const on = active(protocol.id)
        return (
          <Button
            key={protocol.id}
            size="xs"
            variant="ghost"
            tone={on ? 'accent' : undefined}
            onPress={() => onToggle(protocol.id, !on)}
          >
            {on ? `✓ ${protocol.label}` : protocol.label}
          </Button>
        )
      })}
    </Row>
  )
}

// Endpoint rows shown in the provider editor. Imported configs often repeat the
// same base URL once per protocol, so group by URL and union the protocols to
// keep the form readable; saving writes one endpoint per URL.
function canonicalProtocol(protocol: string) {
  const normalized = protocol.toLowerCase().replace(/[-_]/g, '_')
  if (normalized.includes('anthropic')) return 'anthropic'
  if (normalized.includes('responses')) return 'responses'
  if (normalized.includes('gemini') || normalized.includes('google')) return 'gemini'
  if (normalized.includes('openai') || normalized.includes('chat')) return 'openai'
  return protocol
}

function editEndpointsFor(
  cfg: ProviderConfig | undefined,
  fallback: { baseUrl: string; protocols: string[] }
): { baseUrl: string; protocols: string[] }[] {
  const source = cfg?.endpoints?.length
    ? cfg.endpoints
    : [{ baseUrl: cfg?.baseUrl ?? fallback.baseUrl, protocols: cfg?.protocols ?? fallback.protocols }]
  const grouped = new Map<string, Set<string>>()
  for (const endpoint of source) {
    const baseUrl = (endpoint.baseUrl ?? '').trim()
    if (!baseUrl) continue
    const protocols = grouped.get(baseUrl) ?? new Set<string>()
    for (const protocol of endpoint.protocols ?? []) protocols.add(canonicalProtocol(protocol))
    grouped.set(baseUrl, protocols)
  }
  return [...grouped].map(([baseUrl, protocols]) => ({ baseUrl, protocols: [...protocols] }))
}

function updateCustomEndpoint(index: number, patch: Partial<{ baseUrl: string; protocols: string[] }>) {
  set(customEndpoints, read(customEndpoints).map((endpoint, position) => (position === index ? { ...endpoint, ...patch } : endpoint)))
}

function toggleCustomEndpointProtocol(index: number, protocol: string, checked: boolean) {
  const endpoint = read(customEndpoints)[index]
  if (!endpoint) return
  const protocols = checked
    ? [...endpoint.protocols.filter((item) => item !== protocol), protocol]
    : endpoint.protocols.filter((item) => item !== protocol)
  updateCustomEndpoint(index, { protocols })
}

function updateEditEndpoint(index: number, patch: Partial<{ baseUrl: string; protocols: string[] }>) {
  set(
    providerEditEndpoints,
    read(providerEditEndpoints).map((endpoint, position) => (position === index ? { ...endpoint, ...patch } : endpoint))
  )
}

function toggleEditEndpointProtocol(index: number, protocol: string, checked: boolean) {
  const endpoint = read(providerEditEndpoints)[index]
  if (!endpoint) return
  const protocols = checked
    ? [...endpoint.protocols.filter((item) => item !== protocol), protocol]
    : endpoint.protocols.filter((item) => item !== protocol)
  updateEditEndpoint(index, { protocols })
}

function startEditProvider(provider: ProviderView) {
  const cfg = configProvider(provider.name)
  const connector = cfg?.usageFetch?.connectors?.[0]
  closeModelPicker()
  set(providerEditFor, provider.name)
  set(providerEditDisplayName, cfg?.displayName ?? provider.displayName ?? '')
  set(providerEditEnabled, cfg?.enabled !== false)
  set(providerEditEndpoints, editEndpointsFor(cfg, provider))
  set(providerEditModels, formatModelLines(cfg?.models))
  set(usageDraft, {
    endpoint: connector?.endpoint ?? '',
    method: connector?.method?.toUpperCase() === 'POST' ? 'POST' : 'GET',
    auth: connector?.auth === 'none' ? 'none' : 'provider-api-key',
    meters: connector?.mapping?.meters?.length ? JSON.stringify(connector.mapping.meters, null, 2) : ''
  })
  set(usageDetected, null)
}

async function saveUsageSource(name: string) {
  const draft = read(usageDraft)
  const endpoint = draft.endpoint.trim()
  if (!/^https?:\/\//i.test(endpoint)) {
    set(error, noticeKey('errors.usageEndpointHttp'))
    return
  }
  let meters: unknown
  try {
    meters = JSON.parse(draft.meters || '[]')
  } catch {
    set(error, noticeKey('errors.metersJson'))
    return
  }
  if (!Array.isArray(meters) || !meters.length) {
    set(error, noticeKey('errors.addOneMeter'))
    return
  }
  set(error, null)
  try {
    await plugin.request('router.provider.usage', {
      provider: name,
      usageFetch: {
        enabled: true,
        connectors: [{
          id: 'custom',
          type: 'http-json',
          endpoint,
          method: draft.method === 'POST' ? 'POST' : 'GET',
          auth: draft.auth === 'none' ? 'none' : 'provider-api-key',
          mapping: { meters: meters as UsageMeterMapping[] }
        }]
      }
    })
    set(usageDetected, null)
    await refresh()
    await fetchUsage(name)
    flash(noticeKey('flash.usageSourceSaved'))
  } catch (cause) {
    set(error, noticeKey('errors.usageSourceFailed', { reason: (cause as Error).message }))
  }
}

async function clearUsageSource(name: string) {
  set(error, null)
  try {
    await plugin.request('router.provider.usage', { provider: name, usageFetch: null })
    set(keyQuotaReports, read(keyQuotaReports).filter((item) => item.provider !== name))
    set(usageDetected, null)
    await refresh()
    set(usageNote, { provider: name, notice: noticeKey('usageNote.removed'), tone: 'neutral' })
  } catch (cause) {
    set(error, noticeKey('errors.usageSourceFailed', { reason: (cause as Error).message }))
  }
}

async function saveDetectedUsage(name: string) {
  const detected = read(usageDetected)
  if (!detected || detected.provider !== name) return
  set(error, null)
  try {
    await plugin.request('router.provider.usage', {
      provider: name,
      usageFetch: { enabled: true, connectors: [detected.connector] }
    })
    set(usageDetected, null)
    await refresh()
    await fetchUsage(name)
    flash(noticeKey('flash.usageSourceSaved'))
  } catch (cause) {
    set(error, noticeKey('errors.usageSourceFailed', { reason: (cause as Error).message }))
  }
}

async function saveProviderEdit(name: string) {
  const cfg = configProvider(name)
  const endpoints = read(providerEditEndpoints)
    .map((endpoint) => ({
      baseUrl: endpoint.baseUrl.trim().replace(/\/+$/, ''),
      protocols: [...new Set(endpoint.protocols.filter(Boolean))]
    }))
    .filter((endpoint) => endpoint.baseUrl)
  if (!endpoints.length) {
    set(error, noticeKey('errors.providerNeedsBaseUrl'))
    return
  }
  if (!endpoints.some((endpoint) => endpoint.protocols.length)) {
    set(error, noticeKey('errors.enableOneProtocol'))
    return
  }
  // Keep description/name/pricing on models that survive the edit. The optional
  // `| context | output | input | output | cacheRead | cacheWrite | name`
  // columns override what discovery cached, what the catalog names/prices, and
  // omitting them clears a previous override.
  const known = new Map((cfg?.models ?? []).map((model) => [model.id, model]))
  const models = parseModelLines(read(providerEditModels)).map(({ id, name, contextWindow, maxOutput, cost }) => {
    const knownModel = known.get(id)
    const entry = { ...(knownModel ?? { id }), id }
    if (name) entry.name = name
    else delete entry.name
    if (contextWindow) entry.contextWindow = contextWindow
    else delete entry.contextWindow
    if (maxOutput) entry.maxOutput = maxOutput
    else delete entry.maxOutput
    const mergedCost = mergeModelCost(cost, knownModel?.cost)
    if (mergedCost) entry.cost = mergedCost
    else delete entry.cost
    return entry
  })
  const displayName = read(providerEditDisplayName).trim()
  const protocols = [...new Set(endpoints.flatMap((endpoint) => endpoint.protocols))]
  set(error, null)
  flash(null)
  const saved = await saveConfig((next) => {
    const provider = next.providers.find((item) => item.name === name)
    if (!provider) return
    provider.baseUrl = endpoints[0].baseUrl
    provider.endpoints = endpoints
    provider.protocols = protocols
    provider.models = models
    provider.enabled = read(providerEditEnabled)
    if (displayName) provider.displayName = displayName
    else delete provider.displayName
  })
  if (saved) {
    set(providerEditFor, '')
    flash(noticeKey('flash.providerUpdated', { name }))
  }
}

// ---------------------------------------------------------------------------
// Routing rules and aliases
// ---------------------------------------------------------------------------
function splitModelList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

// Filter text is a set of words that must all appear, in any order. So
// "deepseek 1017" matches both "deepseek/deepseek-1017" and
// "1017/deepseek-chat", which a single substring test would miss.
function matchesFilter(text: string, filter: string): boolean {
  const tokens = filter.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return true
  const haystack = text.toLowerCase()
  return tokens.every((token) => haystack.includes(token))
}

function providerNameSet(): Set<string> {
  return new Set(read(providers).map((provider) => provider.name))
}

function parseChainRows(models: string[] | undefined): ChainRow[] {
  const names = providerNameSet()
  return (models ?? [])
    .map((entry) => {
      const text = String(entry ?? '').trim()
      const slash = text.indexOf('/')
      if (slash > 0) {
        const provider = text.slice(0, slash)
        const model = text.slice(slash + 1)
        if (names.has(provider)) return newChainRow(provider, model)
        return newChainRow(ANY_PROVIDER, text)
      }
      if (names.has(text)) return newChainRow(text, '')
      return newChainRow(ANY_PROVIDER, text)
    })
    .filter((row) => (row.provider === ANY_PROVIDER ? row.model !== '' : row.provider !== ''))
}

function disabledProviderNames(): Set<string> {
  return new Set(
    (read(config)?.providers ?? [])
      .filter((provider) => provider.enabled === false)
      .map((provider) => provider.name)
  )
}

type ChainTarget = { provider: string; model: string; entry: string; duplicate: boolean }
type ChainWarning = { entry: string; message: string }
type ChainPreview = { targets: ChainTarget[]; warnings: ChainWarning[]; primaryKnown: boolean }

// Mirrors resolveRouteTarget() in worker/sidecar.mjs so the editor can show
// what the worker will do without a round trip on every keystroke. Resolution is
// strict: an unknown provider prefix or an unlisted bare model resolves to
// nothing instead of being sent to some default provider.
function resolveChainTarget(
  selector: string,
  fallbackModel: string,
  list: ProviderView[],
  aliasMap: Record<string, string>,
  disabled: Set<string>
): ChainTarget | null {
  if (!selector) return null
  const byName = new Map(list.map((provider) => [provider.name, provider]))
  const text = aliasMap[selector] ?? selector
  const slash = text.indexOf('/')
  if (slash > 0) {
    const provider = byName.get(text.slice(0, slash))
    if (!provider || disabled.has(provider.name)) return null
    return { provider: provider.name, model: text.slice(slash + 1), entry: selector, duplicate: false }
  }
  const owner = list.find((provider) => !disabled.has(provider.name) && (provider.models ?? []).includes(text))
  if (owner) return { provider: owner.name, model: text, entry: selector, duplicate: false }
  const named = byName.get(text)
  if (named && !disabled.has(named.name)) return { provider: named.name, model: fallbackModel, entry: selector, duplicate: false }
  return null
}

function previewChain(
  primaryModel: string,
  rows: ChainRow[],
  list: ProviderView[],
  aliasMap: Record<string, string>,
  disabled: Set<string>
): ChainPreview {
  const locale = currentLocale()
  const byName = new Map(list.map((provider) => [provider.name, provider]))
  const targets: ChainTarget[] = []
  const warnings: ChainWarning[] = []
  const seen = new Set<string>()

  const primary = resolveChainTarget(primaryModel, '', list, aliasMap, disabled)
  // A provider-only target reuses the first concrete model in the route, just
  // like the worker's chain builder.
  const bare = primary?.model ?? rows
    .map((row) => {
      const text = row.model.trim()
      if (!text) return ''
      const entry = row.provider === ANY_PROVIDER ? text : `${row.provider}/${text}`
      return resolveChainTarget(entry, '', list, aliasMap, disabled)?.model ?? ''
    })
    .find((model) => model)
    ?? primaryModel
  if (primary) {
  const locale = currentLocale()
    seen.add(`${primary.provider}/${primary.model}`)
    targets.push(primary)
    if (disabled.has(primary.provider)) {
      warnings.push({ entry: primaryModel, message: t(locale, 'provider.disabledWarning', { provider: primary.provider }) })
    }
  }

  for (const row of rows) {
    const model = row.model.trim()
    const entry = row.provider === ANY_PROVIDER ? model : model ? `${row.provider}/${model}` : row.provider
    if (!entry) {
      warnings.push({ entry: '(empty)', message: t(locale, 'route.emptyTarget') })
      continue
    }
    if (row.provider !== ANY_PROVIDER) {
      const provider = byName.get(row.provider)
      if (!provider) {
        warnings.push({ entry, message: t(locale, 'provider.notConfigured', { provider: row.provider }) })
        continue
      }
      if (disabled.has(row.provider)) {
        warnings.push({ entry, message: t(locale, 'provider.switchedOffWarning', { provider: provider.displayName || provider.name }) })
        continue
      }
      if (model && !(provider.models ?? []).includes(model)) {
        warnings.push({
          entry,
          message: t(locale, 'provider.modelNotInList', { model, provider: provider.displayName || provider.name })
        })
      }
    } else {
      const slash = model.indexOf('/')
      if (slash > 0) {
        const provider = byName.get(model.slice(0, slash))
        if (!provider) {
          warnings.push({
            entry,
            message: t(locale, 'provider.notConfigured', { provider: model.slice(0, slash) })
          })
          continue
        }
        if (disabled.has(provider.name)) {
          warnings.push({ entry, message: t(locale, 'provider.switchedOffWarning', { provider: provider.displayName || provider.name }) })
          continue
        }
      } else if (!aliasMap[model] && !list.some((provider) => !disabled.has(provider.name) && (provider.models ?? []).includes(model))) {
        warnings.push({ entry, message: t(locale, 'route.noProviderLists', { model }) })
      }
    }

    const target =
      row.provider !== ANY_PROVIDER && !model
        ? byName.get(row.provider)
          ? { provider: row.provider, model: bare, entry, duplicate: false }
          : null
        : resolveChainTarget(entry, bare, list, aliasMap, disabled)
    if (!target) {
      warnings.push({ entry, message: t(locale, 'route.unresolvedEntry') })
      continue
    }
    if (!target.model) {
      warnings.push({ entry, message: t(locale, 'route.noModelTarget') })
      continue
    }
    if (row.provider === ANY_PROVIDER && aliasMap[model]) {
      target.entry = `${model} → ${aliasMap[model]}`
    }
    const key = `${target.provider}/${target.model}`
    if (seen.has(key)) {
      targets.push({ ...target, duplicate: true })
      continue
    }
    seen.add(key)
    targets.push(target)
  }

  return { targets, warnings, primaryKnown: Boolean(primary) }
}

// Routes are the primary failover unit. Legacy `aliases` entries are
// shown as one-target routes so an existing config keeps working and
// migrates the first time it is edited.
function mergedRoutes(): ModelRoute[] {
  const routes = (read(config)?.routes ?? []).map((route) => ({
    ...route,
    targets: [...(route.targets ?? [])]
  }))
  const names = new Set(routes.map((route) => route.name))
  for (const [name, target] of Object.entries(read(aliases))) {
    if (names.has(name)) continue
    const row = parseChainRows([target])[0]
    const modelTarget: ModelTarget = row
      ? row.provider === ANY_PROVIDER
        ? { provider: '', model: row.model }
        : { provider: row.provider, model: row.model }
      : { provider: '', model: target }
    routes.push({ name, targets: [modelTarget], strategy: 'ordered', enabled: true })
    names.add(name)
  }
  return routes
}

// Reading a derived atom subscribes to the atoms mergedRoutes() reads, so the
// four panels that render the route list share one computation per change.
const mergedRoutesView = derived(() => mergedRoutes())

function routeTargetsToRows(targets: ModelTarget[]): ChainRow[] {
  return parseChainRows(targets.map((target) => (target.provider ? `${target.provider}/${target.model}` : target.model)))
}

function routeTargetsFromRows(rows: ChainRow[]): ModelTarget[] {
  const targets: ModelTarget[] = []
  for (const row of rows) {
    if (row.provider === ANY_PROVIDER) {
      const text = row.model.trim()
      if (!text) continue
      const slash = text.indexOf('/')
      targets.push(slash > 0
        ? { provider: text.slice(0, slash), model: text.slice(slash + 1) }
        : { provider: '', model: text })
      continue
    }
    const model = row.model.trim()
    if (row.provider && model) targets.push({ provider: row.provider, model })
  }
  return targets
}

function routeTargetWarnings(rows: ChainRow[]): string[] {
  const locale = currentLocale()
  return rows
    .filter((row) => row.provider !== ANY_PROVIDER && row.provider && !row.model.trim())
    .map((row) => t(locale, 'provider.noModelWarning', { provider: row.provider }))
}

function chainRowTarget(row: ChainRow): ModelTarget {
  if (row.provider === ANY_PROVIDER) {
    const text = row.model.trim()
    if (!text) return { provider: '', model: '' }
    const slash = text.indexOf('/')
    return slash > 0
      ? { provider: text.slice(0, slash), model: text.slice(slash + 1) }
      : { provider: '', model: text }
  }
  return { provider: row.provider, model: row.model.trim() }
}

function targetIdentity(target: ModelTarget): string {
  return `${target.provider}\u0000${target.model}`
}

type TargetChoice = { target: ModelTarget; checked: boolean; custom: boolean; fetched: boolean }

// Every provider/model pair, plus any freshly fetched models still to save, plus
// any custom target already in the route, so a route's targets can be picked from
// one searchable list instead of row by row.
function routeTargetChoices(rows: ChainRow[], list: ProviderView[], fetched: ModelTarget[] = []): TargetChoice[] {
  const choices: TargetChoice[] = []
  const index = new Map<string, TargetChoice>()
  const add = (target: ModelTarget, custom: boolean, fetchedFlag = false) => {
    if (!target.provider && !target.model) return
    const key = targetIdentity(target)
    const existing = index.get(key)
    if (existing) {
      if (!custom) existing.custom = false
      if (fetchedFlag) existing.fetched = true
      return
    }
    const choice: TargetChoice = { target, checked: false, custom, fetched: fetchedFlag }
    index.set(key, choice)
    choices.push(choice)
  }
  for (const target of fetched) add(target, false, true)
  for (const provider of list) {
    for (const model of provider.models ?? []) add({ provider: provider.name, model }, false)
  }
  for (const row of rows) add(chainRowTarget(row), true)
  const checked = new Set(rows.map((row) => targetIdentity(chainRowTarget(row))))
  for (const choice of choices) choice.checked = checked.has(targetIdentity(choice.target))
  return choices
}

function routeTargetSummary(route: ModelRoute): string {
  const locale = currentLocale()
  const labels = (route.targets ?? [])
    .map((target) => (target.provider ? `${target.provider}/${target.model || '…'}` : target.model))
    .filter(Boolean)
  // Keep the list-row summary short so the row actions (edit/delete) stay visible.
  const MAX_SHOWN = 2
  if (labels.length <= MAX_SHOWN) return labels.join(' → ')
  const rest = labels.length - MAX_SHOWN
  return t(locale, 'route.moreCount', { shown: labels.slice(0, MAX_SHOWN).join(' → '), count: rest })
}

async function saveRoute() {
  const locale = currentLocale()
  const name = read(routeName).trim()
  if (!name) {
    set(error, noticeKey('errors.routeNeedsName'))
    return
  }
  const rows = read(routeTargets)
  if (routeTargetWarnings(rows).length) {
    set(error, noticeRaw(routeTargetWarnings(rows).join(' ') || t(locale, 'route.chooseModelEveryTarget')))
    return
  }
  const targets = routeTargetsFromRows(rows)
  if (!targets.length) {
    set(error, noticeKey('errors.addOneTarget'))
    return
  }
  const previous = read(routeEditName)
  const existing = mergedRoutes().find((route) => route.name === (previous || name))
  const retriesInput = Number(read(routeRetries))
  const retries = Number.isFinite(retriesInput) ? Math.max(0, Math.min(20, Math.floor(retriesInput))) : 2
  // Targets pulled from an endpoint in this form that aren't saved to their
  // provider yet: picking one also makes it available under Providers.
  const fetchedKeys = new Set(read(routeFetchedModels).map(targetIdentity))
  const route: ModelRoute = {
    name,
    targets,
    strategy: read(routeFastest) ? 'fastest' : 'ordered',
    enabled: existing?.enabled ?? true,
    retries,
    ...(read(routeVpn) ? { vpn: read(routeVpn) } : {})
  }
  const saved = await saveConfig((next) => {
    next.routes = [...(next.routes ?? [])]
    if (previous && previous !== name) {
      next.routes = next.routes.filter((entry) => entry.name !== previous)
    }
    const index = next.routes.findIndex((entry) => entry.name === name)
    if (index >= 0) next.routes[index] = route
    else next.routes.push(route)
    if (next.aliases) {
      delete next.aliases[name]
      if (previous && previous !== name) delete next.aliases[previous]
    }
    if (fetchedKeys.size) {
      for (const target of targets) {
        if (!target.provider || !target.model || !fetchedKeys.has(targetIdentity(target))) continue
        const provider = next.providers.find((item) => item.name === target.provider)
        if (!provider) continue
        const models = [...(provider.models ?? [])]
        if (!models.some((model) => model.id === target.model)) models.push({ id: target.model })
        provider.models = models
      }
    }
  })
  if (saved) {
    resetRouteForm()
    flash(noticeKey('flash.routeSaved', { name }))
  }
}

function startEditRoute(route: ModelRoute) {
  set(routeEditName, route.name)
  set(routeName, route.name)
  set(routeTargets, routeTargetsToRows(route.targets))
  set(routeFetchedModels, [])
  set(routeFetchedNames, {})
  set(routeTargetFilter, '')
  set(routeFastest, route.strategy !== 'ordered')
  set(routeRetries, String(route.retries ?? 2))
  set(routeVpn, route.vpn ?? '')
  set(routeTargetsOpen, false)
  set(routeOpen, true)
}

function resetRouteForm() {
  set(routeOpen, false)
  set(routeTargetsOpen, false)
  set(routeName, '')
  set(routeTargets, [])
  set(routeFetchedModels, [])
  set(routeFetchedNames, {})
  set(routeTargetFilter, '')
  set(routeFastest, true)
  set(routeRetries, '2')
  set(routeVpn, '')
  set(routeEditName, '')
}

async function removeRoute(name: string) {
  const saved = await saveConfig((next) => {
    next.routes = (next.routes ?? []).filter((route) => route.name !== name)
    if (next.aliases) delete next.aliases[name]
  })
  if (!saved) return
  if (read(routeEditName) === name) resetRouteForm()
  flash(noticeKey('flash.routeDeleted', { name }))
}

async function addPolicy() {
  const name = read(policyName).trim()
  const matchAll = read(policyMatchAll)
  const field = read(policyField).trim()
  const value = read(policyValue)
  if (!matchAll && (!field || !value)) {
    set(error, noticeKey('errors.policyNeedsCondition'))
    return
  }

  // Build the rewrite list. A row with no path is ignored unless it was
  // partially filled; operations other than delete need a value, and
  // array-replace also needs the element to match.
  const rewrites: PolicyRewrite[] = []
  const drafts = read(policyRewrites)
  for (let index = 0; index < drafts.length; index++) {
    const draft = drafts[index]
    const key = draft.key.trim()
    const operation = draft.operation || 'set'
    if (!key) {
      if (draft.value.trim() || draft.match.trim()) {
        set(error, noticeKey('errors.rewriteNeedsPath', { index: index + 1 }))
        return
      }
      continue
    }
    const needsValue = operation !== 'delete'
    if (needsValue && !draft.value.trim()) {
      set(error, noticeKey('errors.rewriteNeedsValue', { index: index + 1 }))
      return
    }
    const rewrite: PolicyRewrite = { key, operation: operation as PolicyRewrite['operation'] }
    if (needsValue) rewrite.value = parseMaybe(draft.value)
    if (operation === 'array-replace') {
      if (!draft.match.trim()) {
        set(error, noticeKey('errors.rewriteNeedsMatch', { index: index + 1 }))
        return
      }
      rewrite.match = parseMaybe(draft.match)
    }
    rewrites.push(rewrite)
  }

  const model = read(policyModel).trim()
  const fallbackEntries = read(policyFallbackRaw)
    ? splitModelList(read(policyFallbackText))
    : read(policyFallback).map((entry) => entry.trim()).filter(Boolean)
  const fallback: FallbackPolicy = fallbackEntries.length
    ? { mode: 'provider-chain', models: fallbackEntries }
    : { mode: 'off' }
  const editIndex = read(policyEditIndex)
  const existing = editIndex >= 0 ? read(policies)[editIndex] : undefined
  const policy: RequestPolicy = {
    id: existing?.id ?? `policy-${Date.now().toString(36)}`,
    name: name || existing?.name || `Policy ${read(policies).length + 1}`,
    enabled: existing?.enabled ?? true,
    condition: matchAll
      ? null
      : { source: read(policySource) as PolicyCondition['source'], field, operator: read(policyOperator), value },
    ...(rewrites.length ? { rewrites } : {}),
    ...(model ? { model } : {}),
    fallback
  }
  const saved = await saveConfig((next) => {
    if (editIndex >= 0) next.policies[editIndex] = policy
    else next.policies.push(policy)
  })
  if (saved) {
    resetPolicyForm()
    flash(noticeKey(editIndex >= 0 ? 'flash.policySaved' : 'flash.policyAdded', { name: policy.name }))
  }
}

function resetPolicyForm() {
  set(policyEditIndex, -1)
  set(policyOpen, false)
  set(policyName, '')
  set(policyMatchAll, false)
  set(policySource, 'request.body')
  set(policyField, 'model')
  set(policyOperator, 'starts-with')
  set(policyValue, 'claude-')
  set(policyModel, '')
  set(policyRewrites, [])
  set(policyFallback, [])
  set(policyFallbackRaw, false)
  set(policyFallbackText, '')
  set(policyFallbackFilter, '')
}

function addRewriteDraft() {
  set(policyRewrites, [...read(policyRewrites), blankRewriteDraft()])
}

function updateRewriteDraft(index: number, patch: Partial<RewriteDraft>) {
  update(policyRewrites, (drafts) => drafts.map((draft, position) => (position === index ? { ...draft, ...patch } : draft)))
}

function removeRewriteDraft(index: number) {
  update(policyRewrites, (drafts) => drafts.filter((_, position) => position !== index))
}

function startEditPolicy(index: number) {
  const policy = read(policies)[index]
  if (!policy) return
  set(policyEditIndex, index)
  set(policyName, policy.name)
  set(policyMatchAll, !policy.condition)
  set(policySource, policy.condition?.source ?? 'request.body')
  set(policyField, policy.condition?.field ?? 'model')
  set(policyOperator, policy.condition?.operator ?? 'starts-with')
  set(policyValue, policy.condition?.value ?? '')
  set(policyModel, policy.model ?? '')
  set(
    policyRewrites,
    (policy.rewrites ?? []).map((rewrite) => ({
      key: rewrite.key,
      operation: rewrite.operation ?? 'set',
      value: rewrite.value === undefined ? '' : typeof rewrite.value === 'string' ? rewrite.value : JSON.stringify(rewrite.value),
      match: rewrite.match === undefined ? '' : typeof rewrite.match === 'string' ? rewrite.match : JSON.stringify(rewrite.match)
    }))
  )
  const models = policy.fallback?.mode && policy.fallback.mode !== 'off' ? (policy.fallback.models ?? []) : []
  set(policyFallback, models)
  set(policyFallbackText, models.join(', '))
  set(policyFallbackRaw, false)
  set(policyFallbackFilter, '')
  set(policyOpen, true)
}

function cancelPolicyEdit() {
  resetPolicyForm()
}

async function removePolicy(index: number) {
  const saved = await saveConfig((next) => {
    next.policies.splice(index, 1)
  })
  if (!saved) return
  const editing = read(policyEditIndex)
  if (editing === index) set(policyEditIndex, -1)
  else if (editing > index) set(policyEditIndex, editing - 1)
}

async function togglePolicy(index: number, enabled: boolean) {
  await saveConfig((next) => {
    const policy = next.policies[index]
    if (policy) policy.enabled = enabled
  })
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------
// An entry exists only when a person turns an agent off. Everything else routes
// by default, so enabling the gateway covers every agent Orca launches.
function canonicalAgentId(value: string): string {
  const id = String(value ?? '').toLowerCase().replace(/^.*[:/]/, '')
  if (id === 'claude-code' || id === 'claude-design') return 'claude'
  if (id === 'qwen') return 'qwen-code'
  return id
}

async function toggleAgent(route: AgentRoute, enabled: boolean) {
  await saveConfig((next) => {
    const index = next.agentProfiles.findIndex((profile) => canonicalAgentId(profile.agent) === route.agent)
    if (index >= 0) {
      const profile = next.agentProfiles[index]
      // The launch switch only controls Orca launches; the global publish
      // choice (scope) is the separate switch below.
      profile.enabled = enabled
      profile.name = profile.name || route.name
      return
    }
    next.agentProfiles.push({ agent: route.agent, name: route.name, model: '', enabled, scope: 'router-only' })
  })
}

// The launch switch above controls Orca launches only. Publishing the provider
// into an agent's own global config is a separate, explicit opt-in.
async function toggleAgentGlobal(route: AgentRoute, enabled: boolean) {
  await saveConfig((next) => {
    const index = next.agentProfiles.findIndex((profile) => canonicalAgentId(profile.agent) === route.agent)
    if (index >= 0) {
      next.agentProfiles[index].scope = enabled ? 'system-default' : 'router-only'
      next.agentProfiles[index].name = next.agentProfiles[index].name || route.name
      return
    }
    if (!enabled) return
    next.agentProfiles.push({ agent: route.agent, name: route.name, model: '', enabled: true, scope: 'system-default' })
  })
}

// The agent-facing model order. The editor opens with the whole effective
// order (configured order first, then the provider order the worker appends
// after it), so every router model can be moved in one list. The first entry
// is the default startup model for agents that pick "first" (Codex priority
// 1, Pi defaultModel). The worker drops stale selectors at normalize time, so
// removing a provider or model cannot leave a dead pin at the top.
function openAgentModelOrder() {
  const choices = read(agentModelChoices)
  const initial = choices.length
    ? choices.map((choice) => choice.id)
    : [...(read(config)?.modelOrder ?? [])]
  set(agentModelOrderBaseline, initial)
  set(agentModelOrderDraft, [...initial])
  set(agentModelOrderFilter, '')
  set(agentModelOrderOpen, true)
}

function closeAgentModelOrder() {
  set(agentModelOrderOpen, false)
  set(agentModelOrderDraft, [])
  set(agentModelOrderBaseline, [])
  set(agentModelOrderFilter, '')
}

function moveAgentModelOrder(index: number, delta: number) {
  const draft = read(agentModelOrderDraft)
  const target = index + delta
  if (target < 0 || target >= draft.length) return
  const next = [...draft]
  const current = next[index]
  next[index] = next[target]
  next[target] = current
  set(agentModelOrderDraft, next)
}

// Move one row straight to the top: the first row is the agent default, so
// this is the one-click way to pick a default without stepping up many times.
function pinAgentModelOrder(index: number) {
  const draft = read(agentModelOrderDraft)
  if (index <= 0 || index >= draft.length) return
  const next = [draft[index], ...draft.slice(0, index), ...draft.slice(index + 1)]
  set(agentModelOrderDraft, next)
}

async function saveAgentModelOrder() {
  set(error, null)
  flash(null)
  const draft = read(agentModelOrderDraft)
  const baseline = read(agentModelOrderBaseline)
  const saved = await saveConfig((next) => {
    // Opening the editor and pressing Save without moving anything should not
    // freeze provider order into an explicit list.
    next.modelOrder = draft.length && draft.join('\u0000') !== baseline.join('\u0000')
      ? draft
      : (next.modelOrder ?? [])
  })
  if (saved) {
    flash(noticeKey('flash.agentModelOrderSaved'))
    closeAgentModelOrder()
  }
}

// ---------------------------------------------------------------------------
// Gateway client keys
// ---------------------------------------------------------------------------
async function createClientKey() {
  const name = read(clientKeyName).trim()
  const expires = read(clientKeyExpires).trim()
  const limitsText = read(clientKeyLimits).trim()
  set(error, null)
  flash(null)
  set(createdKey, '')
  try {
    const result = await plugin.request('router.clientKeys.create', {
      ...(name ? { name } : {}),
      ...(expires ? { expiresAt: expires } : {}),
      ...(limitsText ? { limits: parseMaybe(limitsText) as Record<string, unknown> } : {})
    })
    set(createdKey, result.key)
    flash(noticeKey('flash.gatewayKeyCreated', { id: result.id }))
    set(clientKeyName, '')
    set(clientKeyExpires, '')
    set(clientKeyLimits, '')
    set(clientKeyOpen, false)
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.createKeyFailed', { reason: (cause as Error).message }))
  }
}

async function revokeClientKey(id: string) {
  set(createdKey, '')
  try {
    await plugin.request('router.clientKeys.revoke', { id })
    flash(noticeKey('flash.gatewayKeyRevoked', { id }))
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.revokeFailed', { reason: (cause as Error).message }))
  }
}

async function clearLogs() {
  set(error, null)
  flash(null)
  try {
    await plugin.request('router.clearLogs', {})
    set(logs, [])
    set(pendingLogs, [])
    set(logExpanded, '')
    flash(noticeKey('flash.requestLogCleared'))
  } catch (cause) {
    set(error, noticeKey('errors.clearFailed', { reason: (cause as Error).message }))
  }
}

// ---------------------------------------------------------------------------
// Import and export
// ---------------------------------------------------------------------------
async function exportConfig() {
  set(error, null)
  flash(null)
  try {
    const result = await plugin.request('router.config.export', {})
    flash(noticeKey('flash.configExported', { file: result.file, bytes: result.json.length }))
  } catch (cause) {
    set(error, noticeKey('errors.exportFailed', { reason: (cause as Error).message }))
  }
}

async function refreshModelsDevCatalog() {
  set(error, null)
  flash(null)
  try {
    const result = await plugin.request('router.modelsDev.refresh', {})
    flash(noticeKey('flash.catalogRefreshed', { count: result.providers }))
    await refresh({ presets: true })
  } catch (cause) {
    set(error, noticeKey('errors.modelsDevRefreshFailed', { reason: (cause as Error).message }))
  }
}

async function checkLocalRouters() {
  set(detectingLocal, true)
  try {
    const res = await plugin.request('router.config.detectLocal', {})
    set(detectedLocal, res)
  } catch {
    /* non-fatal */
  } finally {
    set(detectingLocal, false)
  }
}

async function importLocal(source: 'ccr' | 'omni' | 'both') {
  set(error, null)
  flash(null)
  try {
    const result = await plugin.request('router.config.importLocal', { source, merge: read(importMerge) })
    const sourceLabel = source === 'both' ? 'both Claude Code Router and OmniRoute' : source === 'ccr' ? 'Claude Code Router' : 'OmniRoute'
    flash(noticeKey('flash.importedSummary', { source: sourceLabel, providers: result.providers, aliases: result.aliases, merged: result.merged ? t(currentLocale(), 'flash.importMerged') : '' }))
    await refresh()
    await checkLocalRouters()
  } catch (cause) {
    set(error, noticeKey('errors.importFailed', { reason: translateWorkerMessage((cause as Error).message, currentLocale()) }))
  }
}

async function importPath() {
  const path = read(importPathText).trim()
  if (!path) {
    set(error, noticeKey('errors.enterImportPath'))
    return
  }
  set(error, null)
  flash(null)
  try {
    const result = await plugin.request('router.config.import', { path, merge: read(importMerge) })
    flash(noticeKey('flash.importedConfig', { source: result.importedFrom, providers: result.providers, aliases: result.aliases, merged: result.merged ? t(currentLocale(), 'flash.importMerged') : '' }))
    set(importPathText, '')
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.importFailed', { reason: translateWorkerMessage((cause as Error).message, currentLocale()) }))
  }
}

async function importJson() {
  const json = read(importJsonText).trim()
  if (!json) {
    set(error, noticeKey('errors.pasteConfigJson'))
    return
  }
  set(error, null)
  flash(null)
  try {
    const result = await plugin.request('router.config.import', { json, merge: read(importMerge) })
    flash(noticeKey('flash.importedConfig', { source: result.importedFrom, providers: result.providers, aliases: result.aliases, merged: result.merged ? t(currentLocale(), 'flash.importMerged') : '' }))
    set(importJsonText, '')
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.importFailed', { reason: translateWorkerMessage((cause as Error).message, currentLocale()) }))
  }
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
function conditionSummary(policy: RequestPolicy) {
  const locale = currentLocale()
  const condition = policy.condition
  if (!condition) return t(locale, 'policy.alwaysMatches')
  return `${condition.source.replace('request.', '')} · ${condition.field} ${condition.operator.replace(/-/g, ' ')} ${condition.value}`
}

function rewriteSummary(policy: RequestPolicy) {
  const locale = currentLocale()
  const rewrites = policy.rewrites ?? []
  if (!rewrites.length) return t(locale, 'policy.passThrough')
  return rewrites
    .map((rewrite) => {
      const operation = rewrite.operation ?? 'set'
      const value =
        rewrite.value === undefined ? '(empty)' : typeof rewrite.value === 'string' ? rewrite.value : JSON.stringify(rewrite.value)
      if (operation === 'delete') return `${rewrite.key} → delete`
      if (operation === 'set') return `${rewrite.key} = ${value}`
      if (operation === 'array-replace') {
        const match =
          rewrite.match === undefined ? '(any)' : typeof rewrite.match === 'string' ? rewrite.match : JSON.stringify(rewrite.match)
        return `${rewrite.key}: replace ${match} → ${value}`
      }
      return `${rewrite.key}: ${operation} ${value}`
    })
    .join(', ')
}

function fallbackSummary(policy: RequestPolicy) {
  const locale = currentLocale()
  const fallback = policy.fallback
  if (!fallback || fallback.mode === 'off') return t(locale, 'policy.noFallback')
  if (fallback.mode === 'retry') return t(locale, 'policy.retriesSameTarget')
  return (fallback.models ?? []).join(' → ') || t(locale, 'policy.noFallbackSet')
}

function formatNumber(value: number) {
  return value >= 1_000_000 ? `${(value / 1_000_000).toFixed(2)}M` : value >= 1_000 ? `${(value / 1_000).toFixed(1)}K` : String(value)
}

function formatUsd(value: number) {
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`
}

function tokenCount(entry: LogEntry) {
  if (!entry.tokens) return '—'
  return formatNumber(entry.tokens.input + entry.tokens.output)
}

function usageTone(utilization: number): Tone {
  if (utilization >= 1) return 'danger'
  if (utilization >= 0.8) return 'warning'
  return 'success'
}

function usagePercent(utilization: number) {
  return Math.round(Math.min(1, Math.max(0, utilization)) * 100)
}

function usageWindow(windowMs: number) {
  if (windowMs <= 60_000) return 'minute'
  if (windowMs <= 3_600_000) return 'hour'
  if (windowMs <= 86_400_000) return 'day'
  return `${Math.round(windowMs / 3_600_000)}h`
}

function usageField(field: string) {
  return field === 'maxRequests' ? 'requests' : field === 'maxTokens' ? 'tokens' : field
}

function formatUsageValue(value: number, unit?: string) {
  const normalized = unit?.toUpperCase()
  if (normalized === '%') return `${Number.isInteger(value) ? value : value.toFixed(1)}%`
  if (normalized === 'USD') return `$${value.toFixed(value < 0.01 ? 4 : 2)}`
  if (normalized === 'EUR') return `€${value.toFixed(value < 0.01 ? 4 : 2)}`
  if (normalized === 'CNY' || normalized === 'RMB') return `¥${value.toFixed(value < 0.01 ? 4 : 2)}`
  return unit ? `${formatNumber(value)} ${unit}` : formatNumber(value)
}

function providerMeterProgress(meter: ProviderUsageMeter) {
  const limit = typeof meter.limit === 'number' && Number.isFinite(meter.limit) && meter.limit > 0
    ? meter.limit
    : null
  if (limit == null) return null
  const used = typeof meter.used === 'number' && Number.isFinite(meter.used)
    ? meter.used
    : typeof meter.remaining === 'number' && Number.isFinite(meter.remaining)
      ? Math.max(0, limit - meter.remaining)
      : null
  if (used == null) return null
  return { used, limit, percent: usagePercent(used / limit) }
}

// Compact rate lines shown beside a key. The detailed bars stay below, but
// the header gets a single scan-friendly summary: local rolling usage first,
// then every provider window that has a usable used/limit pair. Returning them
// as a list keeps the header stacked when a provider reports several windows.
function keyRateLines(usage?: ProviderKeyUsage, quota?: KeyProviderUsage) {
  const locale = currentLocale()
  const lines: string[] = []
  if (usage) {
    const images = usage.images.day ? t(locale, 'usage.keyRateImages', { count: formatNumber(usage.images.day) }) : ''
    lines.push(t(locale, 'usage.keyRate24h', { requests: formatNumber(usage.requests.day), tokens: formatNumber(usage.tokens.day), images }))
  }
  const meters = (quota?.meters ?? [])
    .map((meter) => ({ meter, progress: providerMeterProgress(meter) }))
    .filter((entry) => entry.progress)
    .sort((a, b) => (b.progress!.used / b.progress!.limit) - (a.progress!.used / a.progress!.limit))
  for (const { meter, progress } of meters) {
    if (!progress) continue
    const label = meter.label ?? meter.id ?? t(locale, 'usage.defaultQuota')
    lines.push(`${label}: ${progress.percent}%`)
  }
  return lines
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
/** Runs once before the first render; what it pushes to `subscriptions` ends with the panel. */
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('router.log', ({ entry }) => {
      if (read(logLive)) update(logs, (list) => [...list.slice(-99), entry])
      else update(pendingLogs, (list) => [...list.slice(-99), entry])
    })
  )
  // Poll status occasionally so a worker-side restart while the panel is open
  // doesn't leave the badge stale. Avoid heavy filesystem detection on every poll.
  let refreshInFlight = false
  const runRefresh = async (clearError = true, options: { config?: boolean } = {}) => {
    if (refreshInFlight) return
    refreshInFlight = true
    try { await refresh({ clearError, ...options }) } finally { refreshInFlight = false }
  }
  // The periodic poll must not clear an error the person is still reading:
  // only an explicit refresh or the next user action starts a clean slate.
  let pollTick = 0
  let pollVisible = false
  const poll = setInterval(() => {
    // A hidden panel (sidebar switched away, window minimised) does not poll;
    // the first tick after it is back reads the config too.
    if (!read(ctx.visible)) {
      pollVisible = false
      return
    }
    pollTick += 1
    const becameVisible = !pollVisible
    pollVisible = true
    // The config only changes on this panel's saves or on the models.dev sync;
    // the poll reads it once a minute instead of every 5 seconds — and right
    // away when the panel comes back into view.
    void runRefresh(false, { config: becameVisible || pollTick % 12 === 0 })
  }, 5000)
  ctx.subscriptions.push({ dispose: () => clearInterval(poll) })
  ctx.subscriptions.push({
    dispose: () => {
      for (const timer of webchatPollTimers.values()) clearTimeout(timer)
      webchatPollTimers.clear()
      if (flashTimer) {
        clearTimeout(flashTimer)
        flashTimer = null
      }
    }
  })
  lastKeyQuotaRefresh = 0
  void runRefresh()
  void refreshWebchat()
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------
function SectionHeading({ title, description }: { title: string; description?: string }) {
  return (
    <Stack gap="xs">
      <Heading level={2}>{title}</Heading>
      {description ? (
        <Text muted size="sm">
          {description}
        </Text>
      ) : null}
    </Stack>
  )
}

function EndpointTile({ label, value }: { label: string; value: string }) {
  return (
    <Box background="muted" radius="md" padding="sm">
      <Stack gap="xs">
        <Text muted size="xs">
          {label}
        </Text>
        <Text size="sm" weight="medium" truncate>
          {value}
        </Text>
      </Stack>
    </Box>
  )
}

// A repeatable key row for the add-provider forms. Mirrors the provider card's
// pool editor: paste a key, see what it will be saved as, and open Options to
// name it or set priority/limits.
function KeyDraftRows({
  drafts,
  taken,
  onChange,
  onRemove
}: {
  drafts: KeyDraft[]
  taken: Set<string>
  onChange: (index: number, patch: Partial<KeyDraft>) => void
  onRemove: (index: number) => void
}) {
  const locale = currentLocale()
  const names = draftKeyNames(drafts, taken)
  return (
    <>
      {drafts.map((draft, index) => (
        <Box key={index} background="muted" radius="md" padding="sm">
          <Stack gap="sm">
            <Input
              label={t(locale, 'common.apiKey')}
              type="password"
              placeholder="sk-..."
              value={draft.value}
              onChange={(value) => onChange(index, { value })}
            />
            <Row justify="between" align="center" gap="sm" wrap>
              <Text muted size="xs" truncate>
                Saved as: {names[index]}
              </Text>
              <Row gap="xs" align="center">
                <Button size="xs" variant="ghost" onPress={() => onChange(index, { open: !draft.open })}>
                  {t(locale, draft.open ? 'common.hideOptions' : 'common.options')}
                </Button>
                {drafts.length > 1 ? (
                  <IconButton
                    size="xs"
                    icon="delete"
                    label={t(locale, 'provider.removeKeyNamed', { index: index + 1 })}
                    tooltip={t(locale, 'tip.removeKey')}
                    onPress={() => onRemove(index)}
                  />
                ) : null}
              </Row>
            </Row>
            {draft.open ? (
              <Stack gap="sm">
                <Input
                  label={t(locale, 'common.keyName')}
                  placeholder={names[index]}
                  value={draft.name}
                  onChange={(value) => onChange(index, { name: value })}
                />
                <Input
                  label={t(locale, 'common.priority')}
                  placeholder="0"
                  value={draft.priority}
                  onChange={(value) => onChange(index, { priority: value })}
                />
                <Input
                  label={t(locale, 'common.weight')}
                  placeholder="1"
                  value={draft.weight}
                  onChange={(value) => onChange(index, { weight: value })}
                />
                <Input
                  label={t(locale, 'common.limitsJson')}
                  placeholder='{"rpm":60,"rpd":1000}'
                  value={draft.limits}
                  onChange={(value) => onChange(index, { limits: value })}
                />
              </Stack>
            ) : null}
          </Stack>
        </Box>
      ))}
    </>
  )
}

function modelChoiceLabel(choice: ModelChoice) {
  const locale = currentLocale()
  const base = choice.name && choice.name !== choice.id ? choice.name : choice.id
  return choice.missing ? t(locale, 'route.notReturned', { base }) : base
}

// The fetched-model checklist as a full page. Saved models start checked, new
// ones start unchecked, and configured models missing from the upstream list
// are shown so they can be removed deliberately. Selected rows sort to the
// top so what is kept stays easy to scan.
function ModelPickerPage({ token }: { token: string }) {
  const locale = currentLocale()
  const providerName = token.startsWith('edit:')
    ? token.slice('edit:'.length)
    : token.startsWith('provider:')
      ? token.slice('provider:'.length)
      : token.startsWith('catalog:')
        ? token.slice('catalog:'.length)
        : ''
  const catalogToken = token.startsWith('catalog:')
  const title = token === 'custom'
    ? t(locale, 'models.fetchedCustomTitle')
    : catalogToken
      ? t(locale, 'models.catalogTitle', { name: providerName || t(locale, 'models.preset') })
      : (providerName || t(locale, 'models.providerFallback'))
  const saving = token.startsWith('provider:') ? read(modelPickerSaving) : false
  const saveLabel = token.startsWith('provider:') || catalogToken ? t(locale, 'models.add') : t(locale, 'models.use')
  const onSave =
    token === 'custom'
      ? () => applyPickedModelsTo(customModels, t(locale, 'models.listUpdated'))
      : token.startsWith('edit:') || catalogToken
        ? () => applyPickedModelsTo(providerEditModels, t(locale, 'models.listUpdated'))
        : () => void savePickedModels(providerName)
  const contextNote = catalogToken
    ? t(locale, 'models.catalogHint')
    : token.startsWith('provider:')
      ? 'Fetched from the provider endpoint. Applying saves this provider\'s model list immediately.'
      : t(locale, 'models.endpointHint')
  const choices = read(modelPickerChoices)
  const filter = read(modelPickerFilter)
  const needle = filter.trim().toLowerCase()
  const shown = (needle
    ? choices.filter((choice) => matchesFilter(`${choice.id} ${choice.name ?? ''}`, filter))
    : choices).slice().sort(
    (a, b) => Number(b.checked) - Number(a.checked) || Number(Boolean(a.missing)) - Number(Boolean(b.missing))
  )
  const shownIds = shown.map((choice) => choice.id)
  const allIds = choices.map((choice) => choice.id)
  const selected = choices.filter((choice) => choice.checked).length
  const added = choices.filter((choice) => choice.checked && !choice.existing).length
  const removed = choices.filter((choice) => !choice.checked && choice.existing).length
  const allShownChecked = shown.length > 0 && shown.every((choice) => choice.checked)
  const bulkIds = needle ? shownIds : allIds
  const bulkLabel = needle
    ? allShownChecked
      ? t(locale, 'models.deselectShown')
      : t(locale, 'models.selectShown')
    : allShownChecked
      ? t(locale, 'models.deselectAll')
      : t(locale, 'models.selectAll')
  const actionLabel =
    added && !removed
      ? t(locale, added === 1 ? 'models.addCount' : 'models.addCount_other', { action: saveLabel, count: added })
      : removed && !added
        ? t(locale, removed === 1 ? 'models.removeShown' : 'models.removeShown_other', { count: removed })
        : t(locale, 'common.applyChanges')
  return (
    <FullPage
      title={title}
      onBack={closeModelPicker}
      actions={
        <PagePrimary
          icon="check"
          label={saving ? t(locale, 'common.saving') : actionLabel}
          short={saving ? t(locale, 'common.saving') : t(locale, 'common.apply')}
          disabled={saving || (!added && !removed)}
          onPress={onSave}
        />
      }
    >
      <Input
        label={t(locale, 'routes.filterModels')}
        labelHidden
        type="search"
        placeholder={t(locale, 'ph.filterModelsName')}
        value={filter}
        onChange={(value) => set(modelPickerFilter, value)}
      />
      <Row gap="xs" wrap align="center">
        <Button
          size="xs"
          variant="outline"
          disabled={!shown.length}
          onPress={() => setModelChoices(bulkIds, !allShownChecked)}
        >
          {bulkLabel}
        </Button>
      </Row>
      <Text muted size="xs">
        {contextNote}
      </Text>
      <Text muted size="xs">
        {choices.length ? (
          <>
            {selected} of {choices.length} selected
            {added ? t(locale, 'models.newCountSuffix', { count: added }) : ''}
            {removed ? t(locale, 'models.removedSuffix', { count: removed }) : ''}
            {choices.some((choice) => choice.missing) ? ' · some saved models were not returned by the endpoint' : ''}
            {needle ? t(locale, 'models.showingSuffix', { count: shown.length }) : ''}
          </>
        ) : (
          t(locale, 'models.endpointEmpty')
        )}
      </Text>
      {shown.length ? (
        <Stack gap="xs">
          {shown.map((choice) => (
            <Stack key={choice.id} gap="none">
              <Checkbox
                label={modelChoiceLabel(choice)}
                checked={choice.checked}
                onChange={(checked) => toggleModelChoice(choice.id, checked)}
              />
              {choice.missing ? (
                <Text muted size="xs">{t(locale, 'help.missingModel')}</Text>
              ) : null}
            </Stack>
          ))}
        </Stack>
      ) : (
        <Text muted size="xs">
          {needle ? t(locale, 'models.noMatch') : t(locale, 'models.endpointEmpty')}
        </Text>
      )}
    </FullPage>
  )
}

// A danger confirmation shown inline in place of the action it guards. Orca has
// no dialog primitive, so destructive deletes expand a Callout here instead.
function ConfirmDelete({
  message,
  confirmLabel,
  onConfirm,
  onCancel
}: {
  message: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const locale = currentLocale()
  return (
    <Callout tone="danger">
      <Stack gap="sm">
        <Text size="sm">{message}</Text>
        <Row gap="xs" wrap>
          <Button size="xs" variant="solid" tone="danger" icon="delete" onPress={onConfirm}>
            {confirmLabel ?? t(locale, 'common.delete')}
          </Button>
          <Button size="xs" variant="ghost" onPress={onCancel}>
            {t(locale, 'common.cancel')}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

// Shared full-page shell: a fixed bar (Back, title, icon actions), one reserved
// status line, and one scrolling body. components panels cannot float a toast
// or detect their own width, so the bar is intentionally compact.
function FullPage({
  title,
  onBack,
  actions,
  children
}: WithChildren & {
  title: string
  onBack: () => void
  actions?: WithChildren['children']
}) {
  const locale = currentLocale()
  const problem = read(error)
  const notice = problem || read(message)
  return (
    <Box height="100%" direction="column" gap="sm">
      <Box shrink={false}>
        <Stack gap="xs">
          <Box direction="row" justify="between" align="center" gap="sm" wrap>
            <Box direction="row" align="center" gap="xs" grow minWidth={0}>
              <Box shrink={false}>
                <Button size="xs" variant="ghost" tooltip={t(locale, 'tip.back')} onPress={onBack}>
                  {t(locale, 'banner.back')}
                </Button>
              </Box>
              <Box grow minWidth={0}>
                <Text size="sm" weight="semibold" truncate>
                  {title}
                </Text>
              </Box>
            </Box>
            {actions ? (
              <Box direction="row" gap="xs" align="center" shrink={false}>
                {actions}
              </Box>
            ) : null}
          </Box>
          <Box minHeight={16}>
            {notice ? (
              <Text size="xs" tone={problem ? 'danger' : 'success'}>
                {noticeText(notice, locale)}
              </Text>
            ) : null}
          </Box>
        </Stack>
      </Box>
      <Separator />
      <Box grow minHeight={0} scroll="y">
        <Stack gap="md">{children}</Stack>
      </Box>
    </Box>
  )
}

// The primary page action. A short text label keeps it shaped like the Back
// button instead of a floating filled square; the full label lives in the
// tooltip.
function PagePrimary({
  icon,
  label,
  short,
  onPress,
  disabled
}: {
  icon: 'check' | 'add'
  label: string
  short: string
  onPress: () => void
  disabled?: boolean
}) {
  return (
    <Button
      size="xs"
      variant="solid"
      tone="accent"
      icon={icon}
      tooltip={label}
      disabled={disabled}
      onPress={onPress}
    >
      {short}
    </Button>
  )
}

// A compact blue explainer: the title stays visible and the body expands on
// demand. A Callout gives the thin blue rule and blue title without the boxy
// background. Tabs pass the "auto" state so an empty config starts open.
function InfoBanner({
  title,
  open,
  onOpenChange,
  children
}: WithChildren & {
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const locale = currentLocale()
  return (
    <Row gap="xs" align="start">
      <Box grow>
        <Callout tone="neutral" title={title}>
          {open ? children : null}
        </Callout>
      </Box>
      <IconButton
        size="xs"
        variant="ghost"
        icon={open ? 'collapse' : 'expand'}
        label={open ? t(locale, 'common.collapseDetails') : t(locale, 'common.expandDetails')}
        tooltip={open ? t(locale, 'common.collapse') : t(locale, 'common.expand')}
        onPress={() => onOpenChange(!open)}
      />
    </Row>
  )
}

type DailyUsage = {
  day: string
  requests: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
  cacheHits: number
  failovers: number
}

// Orca panels cannot render DOM/SVG, so charts use the same Box bar pattern
// Orca's own usage meters use. Boxes carry theme tones and scale with the panel.
// A label-less bar only conveys relative magnitude; the caller shows the exact value.
function barPercent(value: number, max: number) {
  return max > 0 ? Math.round(Math.min(100, Math.max(0, (value / max) * 100))) : 0
}
function TrendBar({ label, value, max, display, tone = 'accent' }: { label?: string; value: number; max: number; display?: string; tone?: Tone }) {
  const percent = barPercent(value, max)
  return (
    <Box direction="row" align="center" gap="xs">
      {label ? (
        <Box width={52} shrink={false}>
          <Text size="xs" muted truncate>{label}</Text>
        </Box>
      ) : null}
      <Box grow background="muted" radius="full" height={8}>
        {percent > 0 ? <Box background={tone} radius="full" height={8} width={`${percent}%`} /> : null}
      </Box>
      {display ? (
        <Box width={64} shrink={false}>
          <Text size="xs" muted truncate>{display}</Text>
        </Box>
      ) : null}
    </Box>
  )
}

function StatChip({ label, value, tone, hint }: { label: string; value: string; tone?: Tone; hint?: string }) {
  return (
    <Box background="muted" radius="md" padding="xs">
      <Stack gap="xs">
        <Text size="xs" muted truncate>{label}</Text>
        <Row justify="between" align="center" gap="xs">
          <Text size="sm" weight="semibold" tone={tone} truncate>{value}</Text>
          {hint ? <Text size="xs" muted truncate>{hint}</Text> : null}
        </Row>
      </Stack>
    </Box>
  )
}

function UsageRankList({
  title,
  items,
  tone
}: {
  title: string
  items: { label: string; count: number }[]
  tone: Tone
}) {
  return (
    <Stack gap="xs">
      <Text size="xs" weight="semibold" muted>{title}</Text>
      {items.map((item) => (
        <Row key={item.label} justify="between" align="center" gap="sm">
          <Text size="xs" truncate>{item.label}</Text>
          <Badge tone={tone}>{formatNumber(item.count)}</Badge>
        </Row>
      ))}
    </Stack>
  )
}

function Metric({ label, value, tone, hint }: { label: string; value: string; tone?: Tone; hint?: string }) {
  return (
    <Stack gap="xs">
      <Text muted size="xs">
        {label}
      </Text>
      <Text size="md" weight="semibold" tone={tone} truncate>
        {value}
      </Text>
      {hint ? (
        <Text muted size="xs" truncate>
          {hint}
        </Text>
      ) : null}
    </Stack>
  )
}

// --- Request log building blocks ------------------------------------------
function formatLogTimestamp(at: number) {
  try { return new Date(at).toLocaleString() } catch { return String(at) }
}

function formatLatency(ms: number | null | undefined) {
  if (ms == null) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
}

function tokenParts(entry: LogEntry) {
  if (!entry.tokens) return null
  const input = entry.tokens.input ?? 0
  const output = entry.tokens.output ?? 0
  return { input, output, total: input + output, cache: entry.tokens.cache ?? 0 }
}

function logTarget(entry: LogEntry) {
  const provider = entry.resolvedProvider ?? entry.upstream ?? '—'
  const model = entry.resolvedModel ?? entry.model ?? '—'
  return `${provider}/${model}`
}

function logStatusTone(entry: LogEntry): Tone {
  if (entry.status >= 500) return 'danger'
  if (entry.status >= 400) return 'warning'
  return 'success'
}

function logStatusLabel(entry: LogEntry, locale: Locale) {
  if (entry.status < 400) return t(locale, 'log.status.success')
  if (entry.errorCode) return entry.errorCode.replaceAll('_', ' ')
  // Without a router code the provider's own reason is the useful label; a
  // bare "HTTP 429" hides whether it was a throttle or an empty balance.
  if (entry.upstreamCode) return entry.upstreamCode
  return `HTTP ${entry.status}`
}

function logSearchText(entry: LogEntry) {
  return [
    entry.route, entry.requestModel, entry.resolvedModel, entry.model,
    entry.resolvedProvider, entry.upstream, entry.credential,
    entry.protocol, entry.errorCode, entry.upstreamCode, entry.error, entry.policyId,
    entry.status ? String(entry.status) : null
  ].filter(Boolean).join(' ').toLowerCase()
}

// Search syntax: bare terms plus field filters (`provider=openai`, `error:429`,
// `status=4xx`, `error=` for "has an error"). Both `=` and `:` work; unknown
// `name:value` tokens stay as plain text since model ids contain colons.
// Boolean operators: AND / OR / NOT (or && / || / !), parentheses for grouping.
// AND binds tighter than OR, and adjacent terms imply AND. Quoted values allow
// spaces, e.g. error="all keys exhausted". Numeric fields accept >, >=, <, <=.
const LOG_QUERY_FIELDS = new Set([
  'provider', 'route', 'agent', 'model', 'request', 'requestmodel', 'target', 'resolved',
  'key', 'credential', 'status', 'error', 'code', 'errorcode', 'policy', 'protocol', 'stream',
  'latency', 'tokens', 'input', 'output', 'cost', 'bytes', 'attempts', 'cache'
])
const LOG_NUMERIC_FIELDS = new Set(['status', 'latency', 'tokens', 'input', 'output', 'cost', 'bytes', 'attempts'])

type LogQueryTerm = { fields: { field: string; value: string }[]; text: string[] }
type LogQueryNode =
  | { type: 'term'; term: LogQueryTerm }
  | { type: 'and' | 'or'; a: LogQueryNode; b: LogQueryNode }
  | { type: 'not'; a: LogQueryNode }

function tokenizeLogQuery(input: string) {
  const tokens: string[] = []
  const re = /\s*(\(|\)|&&|\|\||!|(?:[^\s"'()|&!]+|"[^"]*"|'[^']*')+)\s*/y
  let index = 0
  while (index < input.length) {
    re.lastIndex = index
    const match = re.exec(input)
    if (match) {
      tokens.push(match[1])
      index = re.lastIndex
    } else {
      index++
    }
  }
  return tokens
}

function isLogOperator(token: string) {
  return token === '&&' || token === '||' || token === '!' || token === '(' || token === ')'
    || ['and', 'or', 'not'].includes(token.toLowerCase())
}

function logQueryTerm(token: string): LogQueryTerm {
  const cmp = token.match(/^([a-z][a-z0-9_]*)\s*(>=|<=|>|<)\s*(.+)$/i)
  if (cmp && LOG_NUMERIC_FIELDS.has(cmp[1].toLowerCase())) {
    return { fields: [{ field: cmp[1].toLowerCase(), value: `${cmp[2]}${cmp[3].trim()}` }], text: [] }
  }
  const match = token.match(/^([a-z][a-z0-9_]*)\s*[:=]\s*(.*)$/i)
  const field = match?.[1].toLowerCase() ?? ''
  const raw = match?.[2] ?? token
  const value = raw.replace(/^['"]|['"]$/g, '').toLowerCase()
  if (match && LOG_QUERY_FIELDS.has(field)) return { fields: [{ field, value }], text: [] }
  if (value) return { fields: [], text: [value] }
  return { fields: [], text: [] }
}

function parseLogQuery(input: string): LogQueryNode | null {
  const tokens = tokenizeLogQuery(input)
  let pos = 0
  const peek = () => tokens[pos]
  const take = () => tokens[pos++]

  function primary(): LogQueryNode | null {
    const token = peek()
    if (token == null) return null
    if (token === '(') {
      take()
      const inner = orExpr()
      if (peek() === ')') take()
      return inner
    }
    if (token === '!' || token.toLowerCase() === 'not') {
      take()
      const inner = primary()
      return inner ? { type: 'not', a: inner } : null
    }
    if (isLogOperator(token)) return null
    return { type: 'term', term: logQueryTerm(take()) }
  }

  function andExpr(): LogQueryNode | null {
    let left = primary()
    while (left) {
      const token = peek()
      if (token && (token === '&&' || token.toLowerCase() === 'and')) take()
      else if (token && !isLogOperator(token) && token !== ')') { /* implicit AND */ }
      else break
      const right = primary()
      if (!right) break
      left = { type: 'and', a: left, b: right }
    }
    return left
  }

  function orExpr(): LogQueryNode | null {
    let left = andExpr()
    while (left) {
      const token = peek()
      if (!token || (token !== '||' && token.toLowerCase() !== 'or')) break
      take()
      const right = andExpr()
      if (!right) break
      left = { type: 'or', a: left, b: right }
    }
    return left
  }

  return orExpr()
}

function logFieldValue(entry: LogEntry, field: string) {
  switch (field) {
    case 'provider': return entry.resolvedProvider ?? entry.upstream ?? ''
    case 'route': return entry.route ?? ''
    case 'agent': return entry.agent ?? ''
    case 'model': return [entry.resolvedModel, entry.model, entry.requestModel].filter(Boolean).join(' ')
    case 'request':
    case 'requestmodel': return entry.requestModel ?? ''
    case 'target':
    case 'resolved': return logTarget(entry)
    case 'key':
    case 'credential': return entry.credential ?? ''
    case 'status': return String(entry.status)
    case 'error': return entry.error ?? ''
    case 'code':
    case 'errorcode': return entry.errorCode ?? ''
    case 'policy': return entry.policyId ?? ''
    case 'protocol': return entry.protocol ?? ''
    case 'stream': return entry.stream ? 'stream true yes' : 'buffered false no'
  }
  return ''
}

function numericLogFieldValue(entry: LogEntry, field: string) {
  switch (field) {
    case 'status': return entry.status
    case 'latency': return entry.latencyMs ?? 0
    case 'tokens': return (entry.tokens?.input ?? 0) + (entry.tokens?.output ?? 0)
    case 'input': return entry.tokens?.input ?? 0
    case 'output': return entry.tokens?.output ?? 0
    case 'cost': return entry.cost ?? 0
    case 'bytes': return entry.bytes ?? 0
    case 'attempts': return entry.attempts.length
  }
  return 0
}

function matchesLogQuery(entry: LogEntry, node: LogQueryNode | null): boolean {
  if (!node) return true
  if (node.type === 'and') return matchesLogQuery(entry, node.a) && matchesLogQuery(entry, node.b)
  if (node.type === 'or') return matchesLogQuery(entry, node.a) || matchesLogQuery(entry, node.b)
  if (node.type === 'not') return !matchesLogQuery(entry, node.a)
  for (const { field, value } of node.term.fields) {
    const comparison = value.match(/^(>=|<=|>|<)(-?\d+(?:\.\d+)?)$/)
    if (comparison && LOG_NUMERIC_FIELDS.has(field)) {
      const actual = numericLogFieldValue(entry, field)
      const expected = Number(comparison[2])
      const ok = comparison[1] === '>' ? actual > expected
        : comparison[1] === '>=' ? actual >= expected
          : comparison[1] === '<' ? actual < expected : actual <= expected
      if (!ok) return false
      continue
    }
    let haystack = logFieldValue(entry, field)
    if (field === 'status' && /^[1-5]xx$/.test(value)) haystack = `${Math.floor(entry.status / 100)}xx`
    if (!value) {
      if (!haystack) return false // `error=` means "has an error"
    } else if (!haystack.toLowerCase().includes(value)) {
      return false
    }
  }
  const text = logSearchText(entry)
  for (const term of node.term.text) {
    if (!text.includes(term)) return false
  }
  return true
}

function visibleLogs() {
  const query = parseLogQuery(read(logSearch))
  const errorsOnly = read(logErrorsOnly)
  return read(logs)
    .filter((entry) => {
      if (errorsOnly && entry.status < 400) return false
      return matchesLogQuery(entry, query)
    })
    .reverse()
}

function csvCell(value: unknown) {
  const text = value == null ? '' : String(value)
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function exportLogsCsv() {
  const rows = [...read(logs)].reverse()
  if (!rows.length) return
  const header = ['time', 'status', 'errorCode', 'route', 'agent', 'vpn', 'requestModel', 'provider', 'resolvedModel', 'credential', 'protocol', 'stream', 'latencyMs', 'tokensIn', 'tokensOut', 'cost', 'cache', 'policyId', 'error']
  const lines = [header.join(',')]
  for (const entry of rows) {
    const parts = tokenParts(entry)
    lines.push([
      new Date(entry.at).toISOString(), entry.status, entry.errorCode, entry.route, entry.agent, entry.vpn, entry.requestModel,
      entry.resolvedProvider ?? entry.upstream, entry.resolvedModel ?? entry.model, entry.credential,
      entry.protocol, entry.stream ? 'yes' : 'no', entry.latencyMs, parts?.input, parts?.output,
      entry.cost, entry.cache, entry.policyId, entry.error
    ].map(csvCell).join(','))
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `orca-router-requests-${new Date().toISOString().slice(0, 10)}.csv`
  anchor.click()
  URL.revokeObjectURL(url)
}

function exportUsageCsv() {
  const metric = read(usage)
  if (!metric) return
  const win = currentUsageWindow()
  const lines: string[] = [
    `# Orca LLM Router Usage Export (${win}) - ${new Date().toISOString()}`,
    `# Spend: ${formatUsd(metric.cost)} | Tokens: ${metric.totalTokens} | Requests: ${metric.requests} | Cache Saved: ${formatUsd(metric.cacheSavedCost ?? 0)}`,
    'dimension,item,requests,inputTokens,outputTokens,cacheTokens,costUsd,failovers,notes'
  ]
  for (const m of metric.modelUsage ?? []) {
    lines.push(['model', m.model, m.requests, m.input, m.output, m.cacheRead + m.cacheWrite, m.cost, '', m.priced === false ? 'unpriced' : ''].map(csvCell).join(','))
  }
  for (const a of metric.byAgent ?? []) {
    lines.push(['agent', a.agent, a.requests, '', '', '', a.cost, a.failovers ?? '', ''].map(csvCell).join(','))
  }
  for (const r of metric.byRoute ?? []) {
    lines.push(['route', r.route, r.requests, '', '', '', r.cost, r.failovers ?? '', ''].map(csvCell).join(','))
  }
  for (const p of metric.byProviderSpend ?? []) {
    lines.push(['provider', p.provider, p.requests, '', '', '', p.cost, p.failovers ?? '', ''].map(csvCell).join(','))
  }
  for (const d of metric.daily ?? []) {
    lines.push(['daily', d.day, d.requests, d.input, d.output, d.cacheRead + d.cacheWrite, d.cost, d.failovers ?? '', ''].map(csvCell).join(','))
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `orca-router-usage-${win}-${new Date().toISOString().slice(0, 10)}.csv`
  anchor.click()
  URL.revokeObjectURL(url)
}

async function copyUsageSummary() {
  const locale = currentLocale()
  const metric = read(usage)
  if (!metric) return
  const win = currentUsageWindow()
  const summary = [
    t(locale, 'usage.exportTitle', { window: usageWindowLabel(win, locale) }),
    t(locale, 'usage.copy.spend', { cost: formatUsd(metric.cost), unpriced: metric.unpricedRequests ? t(locale, 'usage.copy.unpricedReqs', { count: metric.unpricedRequests }) : '' }),
    t(locale, 'usage.copy.tokens', { total: formatNumber(metric.totalTokens), input: formatNumber(metric.inputTokens), output: formatNumber(metric.outputTokens), cached: formatNumber(metric.cachedTokens ?? 0) }),
    t(locale, 'usage.clipboard.success', { requests: formatNumber(metric.requests), success: (metric.successRate * 100).toFixed(1), latency: formatLatency(metric.avgLatencyMs) }),
    (metric.cacheSavedCost ?? 0) > 0 ? t(locale, 'usage.copy.cacheSavings', { cost: formatUsd(metric.cacheSavedCost ?? 0), hits: formatNumber(metric.cacheHits ?? 0), tokens: formatNumber(metric.cacheSavedTokens ?? 0) }) : '',
    (metric.compressionSavedChars ?? 0) > 0 ? t(locale, 'usage.copy.compressionSavings', { chars: formatNumber(metric.compressionSavedChars ?? 0) }) : ''
  ].filter(Boolean).join('\n')
  try {
    await copyText(summary)
    flash(noticeKey('flash.copiedUsageSummary'))
  } catch (cause) {
    set(error, noticeKey('errors.copySummaryFailed', { reason: (cause as Error).message }))
  }
}

function toggleLogLive(checked: boolean) {
  set(logLive, checked)
  if (checked) {
    const pending = read(pendingLogs)
    if (pending.length) {
      update(logs, (list) => [...list, ...pending].slice(-100))
      set(pendingLogs, [])
    }
  }
}

function LogDetail({ entry }: { entry: LogEntry }) {
  const locale = currentLocale()
  const parts = tokenParts(entry)
  const summary = [
    { label: t(locale, 'log.time'), value: formatLogTimestamp(entry.at) },
    { label: t(locale, 'log.requested'), value: entry.requestModel ?? entry.model ?? '—' },
    { label: t(locale, 'log.route'), value: entry.route ?? '—' },
    ...(entry.vpn ? [{ label: 'VPN', value: entry.vpn }] : []),
    { label: t(locale, 'log.selectedTarget'), value: logTarget(entry) },
    { label: t(locale, 'log.credential'), value: entry.credential ?? '—' },
    { label: t(locale, 'common.protocol'), value: `${entry.protocol}${entry.stream ? t(locale, 'log.streamSuffix') : ''}` },
    ...(entry.policyId ? [{ label: t(locale, 'log.policy'), value: entry.policyId }] : []),
    { label: t(locale, 'log.status'), value: `${entry.status} · ${logStatusLabel(entry, locale)}` },
    ...(entry.failedOver ? [{ label: t(locale, 'log.recoveredLabel'), value: t(locale, 'log.recovered'), tone: 'warning' as Tone }] : []),
    { label: t(locale, 'log.latency'), value: formatLatency(entry.latencyMs) },
    { label: t(locale, 'log.tokens'), value: parts
      ? t(locale, 'usage.tokensBreakdown', { input: formatNumber(parts.input), output: formatNumber(parts.output), cached: parts.cache ? t(locale, 'usage.tokensCached', { cached: formatNumber(parts.cache) }) : '' })
      : '—' },
    ...(entry.cost != null ? [{ label: t(locale, 'log.cost'), value: formatUsd(entry.cost) }] : []),
    ...(entry.bytes != null ? [{ label: t(locale, 'log.upstreamBytes'), value: formatNumber(entry.bytes) }] : []),
    ...(entry.cache ? [{ label: t(locale, 'log.cache'), value: entry.cache }] : []),
    ...(entry.compression ? [{ label: t(locale, 'log.compression'), value: t(locale, 'log.compressionDetail', { mode: entry.compression.mode, count: entry.compression.saved }) }] : []),
    ...(entry.relay ? [{ label: t(locale, 'log.contextRelay'), value: t(locale, 'log.relayDetail', { digests: entry.relay.relayed, chars: entry.relay.before - entry.relay.after }) }] : []),
    ...(entry.delaysMs?.length ? [{ label: t(locale, 'log.retryDelays'), value: `${entry.delaysMs.join(', ')} ms` }] : [])
  ]
  return (
    <Stack gap="xs">
      <KeyValue items={summary} />
      {entry.attempts.length ? (
        <Stack gap="xs">
          <Text muted size="xs" weight="semibold">{t(locale, 'log.failoverTrail')}</Text>
          {entry.attempts.map((hop, index) => {
            const split = hop.indexOf('#')
            const target = split >= 0 ? hop.slice(0, split) : hop
            const status = split >= 0 ? hop.slice(split + 1) : ''
            const failure = entry.failures?.[index]
            return (
              <Text key={index} size="xs" tone={status ? 'danger' : 'success'} truncate>
                {`${index + 1}. ${target}${status ? ` · ${status}` : ''}${failure?.error ? ` · ${failure.error}` : ''}`}
              </Text>
            )
          })}
        </Stack>
      ) : null}
      {entry.error ? <Text size="xs" tone="danger">{entry.error}</Text> : null}
    </Stack>
  )
}

function LogRow({ entry, compact = false }: { entry: LogEntry; compact?: boolean }) {
  const locale = currentLocale()
  const rowKey = `${entry.at}-${entry.credential ?? ''}-${entry.resolvedModel ?? entry.model ?? ''}`
  const expanded = !compact && read(logExpanded) === rowKey
  const target = logTarget(entry)
  const parts = tokenParts(entry)
  // The final failed hop is recorded in `failures` for the durable log line, but
  // it is the response itself, not a failover.
  const failedHops = entry.failures?.filter((failure) => !failure.terminal).length
  const failoverCount = failedHops ?? Math.max(0, entry.attempts.length - 1)
  const meta = [
    entry.credential ?? t(locale, 'log.noKey'),
    parts ? t(locale, 'log.tokenMeta', { count: tokenCount(entry) }) + (parts.output ? t(locale, 'log.tokenMetaOutput', { output: formatNumber(parts.output) }) : '') : null,
    entry.cost != null ? formatUsd(entry.cost) : null
  ].filter(Boolean).join(' · ')
  return (
    <Box background="muted" radius="md" padding="xs">
      <Row gap="xs" align="center">
        <Box width={52} shrink={false}>
          <Stack gap="xs" align="center">
            <Text muted size="xs" truncate><RelativeTime at={entry.at} format="duration" /></Text>
            <Text muted size="xs">{t(locale, 'common.ago')}</Text>
          </Stack>
        </Box>
        <Box width={84} shrink={false}>
          <Stack gap="xs" align="center">
            <Badge tone={logStatusTone(entry)}>{String(entry.status)}</Badge>
            {entry.failedOver ? (
              <Row gap="xs" align="center">
                <Text size="xs" weight="semibold" tone="warning">{failoverCount}</Text>
                <Text size="xs" muted>{t(locale, 'log.failoversWord')}</Text>
              </Row>
            ) : null}
          </Stack>
        </Box>
        <Box grow minWidth={0}>
          <Text size="sm" weight="medium" truncate>{entry.route ?? entry.requestModel ?? target}</Text>
          <Text muted size="xs" truncate>{entry.route ? `→ ${target}` : target}{compact && meta ? ` · ${meta}` : ''}</Text>
          {compact || !meta ? null : <Text muted size="xs" truncate>{meta}</Text>}
        </Box>
        <Box width={48} shrink={false}>
          <Text muted size="xs">{formatLatency(entry.latencyMs)}</Text>
        </Box>
        {compact ? null : (
          <IconButton
            size="xs"
            variant="ghost"
            icon={expanded ? 'collapse' : 'expand'}
            label={expanded ? t(locale, 'logs.collapseRequest') : t(locale, 'logs.expandRequest')}
            tooltip={expanded ? t(locale, 'common.collapse') : t(locale, 'common.details')}
            onPress={() => set(logExpanded, expanded ? '' : rowKey)}
          />
        )}
      </Row>
      {!compact && (entry.cache || entry.compression || entry.relay) ? (
        <Row gap="xs" wrap>
          {entry.cache ? (
            <Badge tone={entry.cache === 'hit' || entry.cache === 'semantic-hit' ? 'success' : 'neutral'}>{entry.cache}</Badge>
          ) : null}
          {entry.compression ? <Badge tone="neutral">{t(locale, 'log.compressedBadge', { count: entry.compression.saved })}</Badge> : null}
          {entry.relay ? <Badge tone="neutral">{t(locale, 'log.relayBadge', { count: entry.relay.relayed })}</Badge> : null}
        </Row>
      ) : null}
      {expanded ? (
        <Box padding="xs">
          <LogDetail entry={entry} />
        </Box>
      ) : null}
    </Box>
  )
}

function logSummary(entries: LogEntry[], locale: Locale) {
  if (!entries.length) return ''
  const errors = entries.filter((entry) => entry.status >= 400).length
  const latency = entries.map((entry) => entry.latencyMs).filter((value): value is number => value != null)
  const avg = latency.length ? latency.reduce((sum, value) => sum + value, 0) / latency.length : null
  const tokens = entries.reduce((sum, entry) => sum + (entry.tokens?.input ?? 0) + (entry.tokens?.output ?? 0), 0)
  const parts = [
    t(locale, 'log.summary.requests', { count: entries.length }),
    t(locale, 'log.summary.errors', { count: errors }),
    formatLatency(avg),
    t(locale, 'log.summary.tokens', { count: formatNumber(tokens) })
  ]
  return parts.join(' · ')
}

function Navigation() {
  const locale = currentLocale()
  const raw = read(tab)
  const active = raw === 'keys' ? 'overview' : raw === 'routes' ? 'routing' : raw
  return (
    <Box background="muted" radius="md" padding="xs">
      <Row gap="xs" wrap>
        {SECTIONS.map((section) => (
          <Button
            key={section.value}
            size="xs"
            variant={active === section.value ? 'solid' : 'ghost'}
            tone={active === section.value ? 'accent' : undefined}
            onPress={() => set(tab, section.value)}
          >
            {t(locale, section.labelKey)}
          </Button>
        ))}
      </Row>
    </Box>
  )
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------
function StatusBanner() {
  const locale = currentLocale()
  const isRunning = read(running)
  const providerCount = read(providers).length
  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="sm" wrap>
        <Heading>Orca LLM Router</Heading>
        <Row gap="xs" align="center">
          <IconButton
            icon={isRunning ? 'stop' : 'play'}
            label={isRunning ? t(locale, 'banner.stopGateway') : t(locale, 'banner.startGateway')}
            tooltip={isRunning ? t(locale, 'banner.stopGateway') : t(locale, 'banner.startGateway')}
            variant={isRunning ? 'outline' : 'solid'}
            tone={isRunning ? undefined : 'accent'}
            onPress={() => void mutate(isRunning ? 'router.stop' : 'router.start')}
          />
          <IconButton
            icon="zap"
            label={t(locale, 'banner.restartGateway')}
            tooltip={t(locale, 'tip.restartGateway')}
            onPress={() => void mutate('router.restart')}
          />
          <IconButton
            icon="activity"
            label={t(locale, 'banner.testProviders')}
            tooltip={providerCount ? t(locale, 'banner.testEveryProvider') : t(locale, 'banner.addProviderFirst')}
            disabled={!providerCount}
            onPress={() => void testProviders()}
          />
          <IconButton icon="refresh" label={t(locale, 'banner.refreshStatus')} tooltip={t(locale, 'tip.refreshStatus')} onPress={() => void refresh()} />
        </Row>
      </Row>
      <Row gap="xs" align="center" wrap>
        <Badge tone={isRunning ? 'success' : 'warning'}>{isRunning ? t(locale, 'banner.running') : t(locale, 'banner.stopped')}</Badge>
        <Text muted size="xs" truncate>
          {isRunning ? `${read(host)}:${read(port)}` : t(locale, 'banner.notListening')}
        </Text>
      </Row>

      {read(message) ? (
        <Callout tone="success" title={t(locale, 'common.done')} icon="check">
          <Text size="sm">{noticeText(read(message), locale)}</Text>
        </Callout>
      ) : null}
      {read(error) ? (
        <Callout tone="danger" title={t(locale, 'banner.errorTitle')} icon="error">
          <Text size="sm">{noticeText(read(error), locale)}</Text>
        </Callout>
      ) : null}
    </Stack>
  )
}

function Loading() {
  const locale = currentLocale()
  return (
    <Stack gap="md">
      <Card title={t(locale, 'loading.cardGateway')}>
        <Skeleton lines={4} label={t(locale, 'loading.gatewayStatus')} />
      </Card>
      <Card title={t(locale, 'loading.cardUsage')}>
        <Skeleton lines={3} label={t(locale, 'loading.usage')} />
      </Card>
    </Stack>
  )
}

function Overview() {
  const locale = currentLocale()
  const ups = read(providers)
  const metric = read(usage)
  const mixInput = Math.max(0, (metric?.uncachedTokens ?? 0) - (metric?.outputTokens ?? 0))
  const mixOutput = metric?.outputTokens ?? 0
  const mixCached = metric?.cachedTokens ?? 0
  const mixTotal = mixInput + mixOutput + mixCached || 1
  const mixSegments: { key: string; label: string; value: number; tone: Tone }[] = [
    { key: 'input', label: t(locale, 'usage.mixInput'), value: mixInput, tone: 'warning' },
    { key: 'output', label: t(locale, 'usage.mixOutput'), value: mixOutput, tone: 'success' },
    { key: 'cached', label: t(locale, 'usage.mixCached'), value: mixCached, tone: 'danger' }
  ]
  const hasMix = mixInput + mixOutput + mixCached > 0
  const mixPercentages = mixSegments.map((segment) => hasMix ? Math.round((segment.value / mixTotal) * 100) : 0)
  const mixRemainder = hasMix ? 100 - mixPercentages.reduce((sum, percent) => sum + percent, 0) : 0
  if (mixRemainder) {
    const largest = mixPercentages.indexOf(Math.max(...mixPercentages))
    mixPercentages[largest] = Math.max(0, mixPercentages[largest] + mixRemainder)
  }
  // A tiny slice (for example a 4% input share) should still be visible.
  // Give every non-zero slice a minimum width and scale the rest to fill 100%.
  const mixMinWidth = 6
  const visibleMixCount = mixPercentages.filter((percent) => percent > 0).length
  const mixBarPercentages = visibleMixCount && visibleMixCount * mixMinWidth <= 100
    ? mixPercentages.map((percent) => percent > 0
      ? Math.round(mixMinWidth + (percent / 100) * (100 - visibleMixCount * mixMinWidth))
      : 0)
    : mixPercentages
  const barRemainder = hasMix ? 100 - mixBarPercentages.reduce((sum, percent) => sum + percent, 0) : 0
  if (barRemainder) {
    const largest = mixBarPercentages.indexOf(Math.max(...mixBarPercentages))
    mixBarPercentages[largest] = Math.max(0, mixBarPercentages[largest] + barRemainder)
  }
  const hasTraffic = metric != null && metric.requests > 0
  const totalFailovers = (metric?.byRoute ?? []).reduce((sum, row) => sum + row.failovers, 0)
  const topProviders = [...(metric?.byProvider ?? [])]
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((item) => ({ label: item.provider, count: item.count }))
  const topModels = [...(metric?.byModel ?? [])]
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((item) => ({ label: item.model, count: item.count }))
  const successTone: Tone | undefined = metric && hasTraffic
    ? metric.successRate >= 0.95
      ? 'success'
      : metric.successRate >= 0.8
        ? 'warning'
        : 'danger'
    : undefined
  const gateway = `http://${read(host)}:${read(port)}`
  const routeCount = read(mergedRoutesView).length
  const routedAgents = read(agentList).filter((agent) => agent.enabled).length
  const policyCount = read(policies).length
  const modelCount = ups.reduce((total, provider) => total + (provider.models?.length ?? 0), 0)
  const recent = read(logs).slice(-4).reverse()

  return (
    <Stack gap="md">
      <InfoBanner
        title={t(locale, 'overview.cardIntro')}
        open={read(overviewInfoOpen) ?? ups.length === 0}
        onOpenChange={(open) => set(overviewInfoOpen, open)}
      >
        <Stack gap="sm">
          <Text size="sm">
            {t(locale, 'overview.introGateway')}
          </Text>
          <Text size="sm">
            {t(locale, 'overview.introRouting')}<Code>{t(locale, 'nav.providers')}</Code>{t(locale, 'overview.introRoutingAfter')}
          </Text>
          <Row gap="xs" wrap>
            <Button
              variant="solid"
              tone="accent"
              onPress={() => {
                set(tab, 'providers')
                openAddProvider()
              }}
            >
              {t(locale, 'overview.addProvider')}
            </Button>
            <Button variant="ghost" onPress={() => set(tab, 'settings')}>
              {t(locale, 'overview.importConfig')}
            </Button>
          </Row>
        </Stack>
      </InfoBanner>

      <Card>
        <Stack gap="sm">
          <Grid columns={3} gap="xs">
            <StatChip label={t(locale, 'overview.labelProviders')} value={String(ups.length)} tone={ups.length ? 'success' : 'warning'} />
            <StatChip label={t(locale, 'stats.models')} value={String(modelCount)} tone={modelCount ? undefined : 'warning'} />
            <StatChip label={t(locale, 'stats.agents')} value={String(routedAgents)} />
            <StatChip label={t(locale, 'stats.policies')} value={String(policyCount)} />
            <StatChip label={t(locale, 'stats.routes')} value={String(routeCount)} />
          </Grid>

          <Grid columns={3} gap="xs">
            <StatChip label={t(locale, 'stats.requests')} value={metric ? formatNumber(metric.requests) : '—'} />
            <StatChip
              label={t(locale, 'stats.success')}
              value={metric && hasTraffic ? `${(metric.successRate * 100).toFixed(1)}%` : '—'}
              tone={successTone}
            />
            <StatChip
              label={t(locale, 'stats.errors')}
              value={metric ? formatNumber(metric.errors) : '—'}
              tone={metric && hasTraffic ? (metric.errors ? 'danger' : 'success') : undefined}
            />
            <StatChip
              label={t(locale, 'stats.failovers')}
              value={metric ? formatNumber(totalFailovers) : '—'}
              tone={totalFailovers ? 'warning' : undefined}
            />
            <StatChip label={t(locale, 'overview.avgLatency')} value={metric && hasTraffic ? formatLatency(metric.avgLatencyMs) : '—'} />
          </Grid>
        </Stack>
      </Card>

      {metric ? (
        <Card>
          <Stack gap="sm">
            <Text size="sm" weight="semibold">{t(locale, 'overview.tokenUsage')}</Text>
            <Grid columns={3} gap="xs">
              <StatChip label={t(locale, 'overview.totalTokens')} value={formatNumber(metric.totalTokens)} />
              <StatChip label={t(locale, 'overview.estimatedCost')} value={formatUsd(metric.cost)} tone="success" />
            </Grid>

            <Stack gap="xs">
              <Box direction="row" gap="md" wrap>
                {mixSegments.map((segment, index) => (
                  <Row key={segment.key} align="center" gap="xs">
                    <Box background={segment.tone} radius="full" height={10} width={10} />
                    <Text size="xs" muted>{segment.label}</Text>
                    <Text size="xs" weight="semibold">{formatNumber(segment.value)}</Text>
                    <Text size="xs" muted>{mixPercentages[index]}%</Text>
                  </Row>
                ))}
              </Box>
              <Box direction="row" height={14} width="100%" background="muted" radius="full">
                {mixSegments.map((segment, index) => mixBarPercentages[index] > 0 ? (
                  <Box key={segment.key} background={segment.tone} height={14} width={`${mixBarPercentages[index]}%`} />
                ) : null)}
              </Box>
            </Stack>

            {topProviders.length || topModels.length ? (
              <Grid columns={2} gap="md">
                {topProviders.length ? <UsageRankList title={t(locale, 'overview.topProviders')} items={topProviders} tone="accent" /> : null}
                {topModels.length ? <UsageRankList title={t(locale, 'overview.topModels')} items={topModels} tone="success" /> : null}
              </Grid>
            ) : null}

            {(metric.unpricedRequests ?? 0) > 0 ? (
              <Text size="xs" muted>
                {formatNumber(metric.unpricedRequests ?? 0)} requests unpriced — cost is a lower bound.
              </Text>
            ) : null}
          </Stack>
        </Card>
      ) : null}

      {!metric ? (
        <Text muted size="sm">
          {t(locale, 'overview.noUsage')}
        </Text>
      ) : null}

      <Card>
        <Stack gap="sm">
          <Row align="center" gap="xs">
            <Heading level={2}>{t(locale, 'overview.gateway')}</Heading>
            <Text muted size="xs">
              {t(locale, 'common.port')}
            </Text>
            {!read(editingPort) ? (
              <>
                <Text size="sm" weight="semibold">
                  {read(port)}
                </Text>
                <IconButton
                  size="xs"
                  icon="edit"
                  label={t(locale, 'overview.editGatewayPort')}
                  tooltip={t(locale, 'tip.changePort')}
                  onPress={() => {
                    set(portDraft, String(read(port)))
                    set(editingPort, true)
                  }}
                />
              </>
            ) : null}
          </Row>
          <Text muted size="sm">
            {t(locale, 'overview.pointAgents')}
          </Text>
          {read(editingPort) ? (
            <Stack gap="xs">
              <Row gap="xs" align="center">
                <Box grow>
                  <Input
                    label={t(locale, 'overview.gatewayPort')}
                    labelHidden
                    placeholder="18080"
                    value={read(portDraft)}
                    onChange={(value) => set(portDraft, value)}
                    onSubmit={() => void saveGatewayPort()}
                  />
                </Box>
                <Button
                  size="xs"
                  variant="solid"
                  tone="accent"
                  disabled={read(savingPort) || !read(portDraft).trim()}
                  onPress={() => void saveGatewayPort()}
                >
                  {read(savingPort) ? t(locale, 'common.saving') : t(locale, 'common.save')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onPress={() => {
                    set(portDraft, String(read(port)))
                    set(editingPort, false)
                  }}
                >
                  {t(locale, 'common.cancel')}
                </Button>
              </Row>
              <Text muted size="xs">
                {t(locale, 'overview.portNote')}
              </Text>
            </Stack>
          ) : null}
          <EndpointTile label={t(locale, 'overview.openaiBaseUrl')} value={`${gateway}/v1`} />
          <EndpointTile label={t(locale, 'overview.anthropicBaseUrl')} value={gateway} />
        </Stack>
      </Card>

      <Card title={t(locale, 'overview.recentActivity')} description={t(locale, 'desc.latestRequests')}>
        {recent.length ? (
          <Stack gap="xs">
            {recent.map((entry, index) => (
              <LogRow key={`${entry.at}-${index}`} entry={entry} compact />
            ))}
          </Stack>
        ) : (
          <Text muted size="sm">
            {t(locale, 'overview.noRequests')}
          </Text>
        )}
        <Button variant="ghost" onPress={() => set(tab, 'logs')}>
          {t(locale, 'logs.open')}
        </Button>
      </Card>

    </Stack>
  )
}

function QuotaBar({ caption, percent, tone }: { caption: string; percent: number; tone: Tone }) {
  return (
    <Stack gap="xs">
      <Box background="muted" radius="full" height={6} width="100%">
        <Box background={tone} radius="full" height={6} width={`${percent}%`} />
      </Box>
      <Row justify="between" align="center" gap="sm" wrap>
        <Text muted size="xs">
          {caption}
        </Text>
        <Text size="xs" tone={tone === 'success' ? undefined : tone} weight="medium">
          {percent}%
        </Text>
      </Row>
    </Stack>
  )
}

function QuotaValueRow({ label, value, suffix }: { label: string; value: string; suffix?: string }) {
  return (
    <Row justify="between" align="center" gap="sm" wrap>
      <Text muted size="xs">
        {label}
      </Text>
      <Text size="xs">
        {value}
        {suffix ?? ''}
      </Text>
    </Row>
  )
}

function keyProviderItems(quota?: KeyProviderUsage) {
  return (quota?.meters ?? [])
    .map((meter) => ({ meter, progress: providerMeterProgress(meter) }))
    .filter(({ meter, progress }) => progress || meter.limit != null || meter.remaining != null || meter.used != null)
}

// A held credential comes back on its own; the badge says when, so nobody has
// to guess whether it needs a manual clear.
function formatBlockUntil(until: number | null | undefined, locale: Locale) {
  if (until == null) return t(locale, 'key.untilEdited')
  const remaining = until - Date.now()
  if (remaining <= 0) return t(locale, 'key.retryingNow')
  if (remaining < 60_000) return t(locale, 'key.retrySeconds', { count: Math.ceil(remaining / 1000) })
  if (remaining < 3_600_000) return t(locale, 'key.retryMinutes', { count: Math.ceil(remaining / 60_000) })
  if (remaining < 86_400_000) return t(locale, 'key.retryHours', { count: Math.round(remaining / 3_600_000) })
  return t(locale, 'key.retryDays', { count: Math.round(remaining / 86_400_000) })
}

function KeyBadges({ usage, quota }: { usage?: ProviderKeyUsage; quota?: KeyProviderUsage }) {
  const locale = currentLocale()
  const block = usage?.block
  const limited = usage?.state === 'limited'
  const quotaUnavailable = Boolean(quota) && !keyProviderItems(quota).length
  if (!block && !limited && !quotaUnavailable) return null
  const reason = block
    ? t(locale, block.reason === 'quota' ? 'key.reasonQuota' : block.reason === 'window' ? 'key.reasonWindow' : 'key.reasonRejected')
    : ''
  const markLabel = block ? reason : ''
  const markDetail = block ? `${markLabel} · ${formatBlockUntil(block.until, locale)}` : ''
  return (
    <Row gap="xs" align="center" wrap>
      {block ? (
        <IconButton
          size="xs"
          icon={block.reason === 'quota' ? 'error' : block.reason === 'window' ? 'warning' : 'plug'}
          label={markLabel}
          tooltip={markDetail}
          variant="ghost"
          tone={block.reason === 'window' ? 'warning' : 'danger'}
        />
      ) : null}
      {limited ? (
        <IconButton size="xs" icon="warning" label={t(locale, 'tip.atLimit')} tooltip={t(locale, 'tip.atLimit')} variant="ghost" tone="danger" />
      ) : null}
      {quotaUnavailable ? (
        <IconButton
          size="xs"
          icon="info"
          label={t(locale, 'tip.quotaUnavailable')}
          tooltip={t(locale, 'tip.quotaUnavailable')}
          variant="ghost"
        />
      ) : null}
    </Row>
  )
}

function KeyUsageBar({ usage, quota }: { usage?: ProviderKeyUsage; quota?: KeyProviderUsage }) {
  const locale = currentLocale()
  if (!usage && !quota) return null
  const localMeters = usage ? [...usage.meters].sort((a, b) => b.utilization - a.utilization) : []
  const providerItems = keyProviderItems(quota)
  const providerBars = providerItems
    .flatMap(({ meter, progress }) => progress ? [{ meter, progress }] : [])
    .sort((a, b) => (b.progress.used / b.progress.limit) - (a.progress.used / a.progress.limit))
  const providerTexts = providerItems.filter(({ progress }) => !progress)
  return (
    <Stack gap="xs">
      {providerItems.length ? (
        <Stack gap="xs">
          <Text muted size="xs" weight="medium">
            {t(locale, 'usage.providerQuota')}
          </Text>
          {providerBars.map(({ meter, progress }, index) => (
            <QuotaBar
              key={`bar-${meter.id ?? meter.label ?? index}`}
              caption={`${meter.label ?? meter.id ?? t(locale, 'usage.defaultQuota')} · ${formatUsageValue(progress.used, meter.unit)} / ${formatUsageValue(progress.limit, meter.unit)}`}
              percent={progress.percent}
              tone={usageTone(progress.used / progress.limit)}
            />
          ))}
          {providerTexts.map(({ meter }, index) => {
            const value = meter.remaining ?? meter.limit ?? meter.used
            if (value == null) return null
            return (
              <QuotaValueRow
                key={`text-${meter.id ?? meter.label ?? index}`}
                label={meter.label ?? meter.id ?? t(locale, 'usage.defaultQuota')}
                value={formatUsageValue(value, meter.unit)}
                suffix={meter.remaining != null ? ' left' : ''}
              />
            )
          })}
        </Stack>
      ) : null}
      {localMeters.length ? (
        <Stack gap="xs">
          {providerItems.length ? (
            <Text muted size="xs" weight="medium">
              {t(locale, 'usage.localLimits')}
            </Text>
          ) : null}
          {localMeters.map((meter) => (
            <QuotaBar
              key={meter.field}
              caption={t(locale, 'usage.perWindow', { field: usageField(meter.field), used: formatNumber(meter.used), limit: formatNumber(meter.limit), window: usageWindow(meter.windowMs) })}
              percent={usagePercent(meter.utilization)}
              tone={usageTone(meter.utilization)}
            />
          ))}
        </Stack>
      ) : null}
    </Stack>
  )
}

function ProviderEditPage({ name }: { name: string }) {
  const locale = currentLocale()
  const provider = read(providers).find((item) => item.name === name)
  const cfg = configProvider(name)
  // A preset provider's base URL comes from models.dev (or the preset's local
  // fallback) and cannot be edited here; only custom providers own their URL.
  const presetOwned = cfg?.type === 'preset' && Boolean(cfg?.preset)
  const usageNoteFor = read(usageNote)
  const note = usageNoteFor?.provider === name ? usageNoteFor : null
  if (!provider) {
    return (
      <FullPage title={t(locale, 'provider.editProvider')} onBack={() => set(providerEditFor, '')}>
        <Text muted size="sm">
          Provider {name} is no longer configured.
        </Text>
      </FullPage>
    )
  }
  return (
    <FullPage
      title={provider.displayName || provider.name}
      onBack={() => {
        closeModelPicker()
        set(providerEditFor, '')
      }}
      actions={
        <PagePrimary
          icon="check"
          label={t(locale, 'common.saveChanges')}
          short={t(locale, 'common.save')}
          onPress={() => void saveProviderEdit(name)}
        />
      }
    >
          <Stack gap="xs">
            <Switch
              label={t(locale, 'common.enabled')}
              checked={read(providerEditEnabled)}
              onChange={(checked) => set(providerEditEnabled, checked)}
            />
            <Text muted size="xs">{t(locale, 'help.providerOff')}</Text>
            <Row gap="xs" align="center">
              <Text size="xs" muted>
                {t(locale, 'common.displayName')}
              </Text>
              <Box grow>
                <Input
                  label={t(locale, 'common.displayName')}
                  labelHidden
                  placeholder={provider.name}
                  value={read(providerEditDisplayName)}
                  onChange={(value) => set(providerEditDisplayName, value)}
                />
              </Box>
            </Row>
            <FormGroup
              title={read(providerEditEndpoints).length > 1 ? t(locale, 'common.endpoints') : t(locale, 'common.endpoint')}
              description={presetOwned
                ? t(locale, 'provider.presetBaseUrl')
                : t(locale, 'provider.baseUrlsHint')}
            >
                {read(providerEditEndpoints).map((endpoint, index) => (
              <Stack key={index} gap="xs">
                <Row gap="xs" align="center">
                  <Text size="xs" muted>
                    {read(providerEditEndpoints).length > 1 ? t(locale, 'provider.baseUrlNamed', { index: index + 1 }) : t(locale, 'provider.baseUrl')}
                  </Text>
                  <Box grow>
                    <Input
                      label={read(providerEditEndpoints).length > 1 ? t(locale, 'provider.baseUrlNamed', { index: index + 1 }) : t(locale, 'provider.baseUrl')}
                      labelHidden
                      placeholder="https://api.example.com/v1"
                      value={endpoint.baseUrl}
                      disabled={presetOwned}
                      onChange={(value) => updateEditEndpoint(index, { baseUrl: value })}
                    />
                  </Box>
                  {read(providerEditEndpoints).length > 1 && !presetOwned ? (
                    <IconButton
                      size="xs"
                      icon="delete"
                      label={t(locale, 'provider.removeEndpointNamed', { index: index + 1 })}
                      tooltip={t(locale, 'tip.removeEndpoint')}
                      onPress={() =>
                        set(
                          providerEditEndpoints,
                          read(providerEditEndpoints).filter((_, position) => position !== index)
                        )
                      }
                    />
                  ) : null}
                </Row>
                <Text muted size="xs">
                  {t(locale, 'common.protocol')}
                </Text>
                <ProtocolChips
                  active={(id) => endpoint.protocols.includes(id)}
                  onToggle={(id, next) => toggleEditEndpointProtocol(index, id, next)}
                />
                </Stack>
              ))}
                {presetOwned ? null : (
                  <Row gap="xs" wrap align="center">
                    <Button
                      size="xs"
                      variant="outline"
                      icon="add"
                      onPress={() =>
                        set(providerEditEndpoints, [
                          ...read(providerEditEndpoints),
                          { baseUrl: '', protocols: [] }
                        ])
                      }
                    >
                      {t(locale, 'provider.addEndpoint')}
                    </Button>
                  </Row>
                )}
              </FormGroup>
              <FormGroup title={t(locale, 'common.models')} description={t(locale, 'desc.modelIds')}>
                <Textarea
                label={t(locale, 'common.modelIds')}
                labelHidden
                placeholder={'gpt-4o | 128000 | 16384\ndeepseek-v4.1-flash-1214 | 1000000 | 384000 | 1 | 2 | 0.5 | 0.5'}
                rows={4}
                value={read(providerEditModels)}
                onChange={(value) => set(providerEditModels, value)}
              />
                <Text muted size="xs">{t(locale, 'help.pricesCatalogName')}</Text>
                <Row gap="xs" wrap align="center">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="search"
                    disabled={read(fetchingModels)}
                    onPress={() => void fetchEditModels(provider.name)}
                  >
                    {read(fetchingModels) ? t(locale, 'models.fetching') : t(locale, 'models.fetch')}
                  </Button>
                  {presetOwned ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={read(fetchingModels)}
                      onPress={() => void fetchCatalogModels(provider.name)}
                    >
                      {t(locale, 'provider.browseCatalog')}
                    </Button>
                  ) : null}
                </Row>
              </FormGroup>
            <FormGroup title={t(locale, 'common.usageSource')}>
                <Input
                  label={t(locale, 'common.usageEndpoint')}
              placeholder="https://api.example.com/v1/credits"
              value={read(usageDraft).endpoint}
              onChange={(value) => set(usageDraft, { ...read(usageDraft), endpoint: value })}
            />
            <Select
              label={t(locale, 'common.method')}
              value={read(usageDraft).method}
              options={[
                { value: 'GET', label: 'GET' },
                { value: 'POST', label: 'POST' }
              ]}
              onChange={(value) => set(usageDraft, { ...read(usageDraft), method: value })}
            />
            <Select
              label={t(locale, 'common.auth')}
              value={read(usageDraft).auth}
              options={[
                { value: 'provider-api-key', label: t(locale, 'opt.bearerKey') },
                { value: 'none', label: t(locale, 'opt.noAuth') }
              ]}
              onChange={(value) => set(usageDraft, { ...read(usageDraft), auth: value })}
            />
            <Textarea
              label={t(locale, 'common.metersJson')}
              placeholder={'[{"id":"balance","kind":"balance","label":"Balance","remaining":"$.data.balance","unit":"USD"}]'}
              rows={5}
              value={read(usageDraft).meters}
              onChange={(value) => set(usageDraft, { ...read(usageDraft), meters: value })}
            />
            <Text muted size="xs">{t(locale, 'help.mapJsonFields')}</Text>
                <Row gap="xs" wrap>
                  <Button size="xs" variant="outline" onPress={() => void saveUsageSource(provider.name)}>
                    {t(locale, 'usage.saveSource')}
                  </Button>
                  {cfg?.usageFetch?.connectors?.length ? (
                    <Button size="xs" variant="ghost" onPress={() => void clearUsageSource(name)}>
                      {t(locale, 'usage.removeSource')}
                    </Button>
                  ) : null}
                </Row>
                {note ? (
                  <Text size="xs" tone={note.tone} muted={note.tone === 'neutral'}>
                    {noticeText(note.notice, currentLocale())}
                  </Text>
                ) : null}
              </FormGroup>
          </Stack>
    </FullPage>
  )
}

function ProviderRow({ provider, divided }: { provider: ProviderView; divided?: boolean }) {
  const locale = currentLocale()
  const cfg = configProvider(provider.name)
  const enabled = cfg?.enabled !== false
  const models = provider.models ?? []
  const modelNames = providerModelNames(provider)
  const displayNameFor = (id: string) => modelNames[id] ?? id
  const health = provider.health
  // An unknown provider still shows a grey "no data" badge, so the row does
  // not silently lose the slot when it has only failures or no samples yet.
  const showHealthBadge = Boolean(health)
  const showHealthMetrics = Boolean(health && health.samples > 0)
  // The trailing status should describe the most recent outcome. A success long
  // ago followed by a failure must not keep reading "ok" - show when it failed.
  const lastOutcomeFailed = Boolean(health?.lastFailureAt && health.lastFailureAt > (health.lastSuccessAt ?? 0))
  const lastOutcomeAt = lastOutcomeFailed ? health?.lastFailureAt : health?.lastSuccessAt
  const pool = cfg?.keys ?? []
  const keyCount = cfg ? pool.length : provider.keyCount
  const keyUsage = new Map((provider.keyUsage ?? []).map((entry) => [entry.secretKey, entry]))
  const quotaReport = read(keyQuotaReports).find((report) => report.provider === provider.name)
  const keyQuota = new Map((quotaReport?.keys ?? []).map((entry) => [entry.secretKey, entry]))
  const note = read(usageNote)
  const detected = read(usageDetected)
  const formOpen = read(keyFormFor) === provider.name
  const drafts = read(keyDrafts)
  const filledDrafts = drafts.filter((draft) => draft.value.trim()).length
  const draftNames = draftKeyNames(drafts, existingSecretNames())
  function addAnotherKey() {
    set(keyDrafts, [...drafts, blankKeyDraft()])
  }
  return (
    <ListItem>
      <Stack gap="sm">
        <Stack gap="xs">
          <Row gap="sm" align="center" justify="between">
            <Box grow minWidth={0}>
              <Row gap="xs" align="center">
                <Box minWidth={0}>
                  <Text size="sm" weight="semibold" truncate>
                    {provider.displayName || provider.name}
                  </Text>
                </Box>
                {enabled ? null : <Badge tone="neutral">{t(locale, 'provider.off')}</Badge>}
                {provider.baseUrl ? (
                  <IconButton
                    size="xs"
                    icon="globe"
                    label={t(locale, 'common.apiBaseUrl')}
                    tooltip={provider.baseUrl}
                  />
                ) : null}
              </Row>
            </Box>
            <Box shrink={false}>
              <Row gap="xs" align="center">
                {enabled ? (
                  <IconButton
                    size="xs"
                    icon="activity"
                    label={t(locale, 'provider.testProviderNamed', { name: provider.name })}
                    tooltip={t(locale, 'tip.testProvider')}
                    onPress={() => void testProvider(provider.name)}
                  />
                ) : null}
                <IconButton
                  size="xs"
                  icon="edit"
                  label={t(locale, 'provider.editProviderNamed', { name: provider.name })}
                  tooltip={t(locale, 'provider.editProvider')}
                  onPress={() => startEditProvider(provider)}
                />
                <IconButton
                  size="xs"
                  icon="delete"
                  label={t(locale, 'provider.removeProviderNamed', { name: provider.name })}
                  tooltip={t(locale, 'provider.removeProviderNamed', { name: provider.displayName || provider.name })}
                  onPress={() => set(confirmTarget, `provider:${provider.name}`)}
                />
              </Row>
            </Box>
          </Row>
          {enabled ? (
            <>
              <Row gap="xs" align="center" wrap justify="end">
                <Badge tone="neutral">
                  {keyCount ? t(locale, keyCount === 1 ? 'provider.keyCount' : 'provider.keyCount_other', { count: keyCount }) : t(locale, 'provider.noKey')}
                </Badge>
                {models.length ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={read(fetchingModels)}
                    tooltip={`${models.slice(0, 12).map(displayNameFor).join(', ')}${models.length > 12 ? t(locale, 'provider.moreModels', { count: models.length - 12 }) : ''}${t(locale, 'provider.clickToFetch')}`}
                    onPress={() => void openProviderModelPicker(provider)}
                  >
                    {t(locale, models.length === 1 ? 'provider.modelCount' : 'provider.modelCount_other', { count: models.length })}
                  </Button>
                ) : cfg?.type === 'preset' && cfg?.preset ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={read(fetchingModels)}
                    tooltip={t(locale, 'tip.fetchModels')}
                    onPress={() => void openProviderModelPicker(provider)}
                  >
                    {t(locale, 'provider.noModels')}
                  </Button>
                ) : (
                  <Badge tone="warning">{t(locale, 'provider.noModels')}</Badge>
                )}
                {showHealthBadge ? (
                  health?.state === 'unknown' ? (
                    <Box border="neutral" radius="full" paddingX="sm" paddingY="xs">
                      <Row gap="xs" align="center">
                        <Box width={6} height={6} radius="full" background="muted" />
                        <Text size="xs">{t(locale, 'common.unknown')}</Text>
                      </Row>
                    </Box>
                  ) : (
                    <Badge tone={healthTone(health?.state)}>{healthLabel(health?.state)}</Badge>
                  )
                ) : null}
              </Row>
              {showHealthMetrics && health?.latencyMs != null ? (
                <Row gap="xs" align="center" wrap>
                  <Text muted size="xs">
                    {t(locale, health.samples === 1 ? 'provider.responseAvg' : 'provider.responseAvg_other', { latency: health.latencyMs, count: health.samples })}
                  </Text>
                  {lastOutcomeAt ? (
                    <>
                      <Text muted size="xs">
                        {' · '}
                      </Text>
                      {lastOutcomeFailed ? (
                        <Text tone="warning" size="xs">
                          {'failed '}
                          <RelativeTime at={lastOutcomeAt} format="short" />
                        </Text>
                      ) : (
                        <Text tone="success" size="xs">
                          {'ok '}
                          <RelativeTime at={lastOutcomeAt} format="short" />
                        </Text>
                      )}
                    </>
                  ) : null}
                </Row>
              ) : null}
            </>
          ) : null}
        </Stack>

        {enabled && note?.provider === provider.name ? (
          <Row gap="xs" align="center" wrap>
            <Text size="xs" tone={note.tone} muted={note.tone === 'neutral'}>
              {noticeText(note.notice, currentLocale())}
            </Text>
            {detected?.provider === provider.name ? (
              <Button size="xs" variant="ghost" onPress={() => void saveDetectedUsage(provider.name)}>
                {t(locale, 'usage.saveSource')}
              </Button>
            ) : null}
            {note.action === 'configure' ? (
              <Button size="xs" variant="ghost" onPress={() => startEditProvider(provider)}>
                {t(locale, 'usage.setUp')}
              </Button>
            ) : null}
          </Row>
        ) : null}

        {read(confirmTarget) === `provider:${provider.name}` ? (
          <ConfirmDelete
            confirmLabel={t(locale, 'provider.delete')}
            message={keyCount
              ? t(locale, keyCount === 1 ? 'provider.deleteConfirmKeys' : 'provider.deleteConfirmKeys_other', { name: provider.displayName || provider.name, count: keyCount })
              : t(locale, 'provider.deleteConfirm', { name: provider.displayName || provider.name })}
            onConfirm={() => {
              set(confirmTarget, '')
              void removeProvider(provider.name)
            }}
            onCancel={() => set(confirmTarget, '')}
          />
        ) : null}

        {enabled ? (
          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm" wrap>
              <Text size="sm" weight="semibold">
                {t(locale, 'add.titleKeys')}
              </Text>
              <Row gap="xs" wrap align="center">
                <Button
                  size="xs"
                  variant="ghost"
                  icon="bar-chart-3"
                  disabled={read(usageBusy) === provider.name}
                  tooltip={provider.usageSource ? 'Fetch the provider\'s reported usage' : t(locale, 'usage.probeSource')}
                  onPress={() => void fetchUsage(provider.name)}
                >
                  {read(usageBusy) === provider.name ? t(locale, 'common.checking') : t(locale, 'usage.fetch')}
                </Button>
                {formOpen ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    icon="add"
                    onPress={() => {
                      set(keyDrafts, [blankKeyDraft()])
                      set(keyFormFor, provider.name)
                    }}
                  >
                    {t(locale, 'provider.addKey')}
                  </Button>
                )}
              </Row>
            </Row>

            {formOpen ? (
              <Card title={t(locale, 'provider.addKey')}>
              <Stack gap="sm">
                {drafts.map((draft, index) => (
                  <Box key={index} background="muted" radius="md" padding="sm">
                    <Stack gap="sm">
                      <Row justify="between" align="center" gap="sm">
                        <Text size="sm" weight="semibold">
                          Key {index + 1}
                        </Text>
                        {drafts.length > 1 ? (
                          <IconButton
                            size="xs"
                            icon="delete"
                            label={t(locale, 'provider.removeKeyNamed', { index: index + 1 })}
                            tooltip={t(locale, 'tip.removeKey')}
                            onPress={() => removeKeyDraft(index)}
                          />
                        ) : null}
                      </Row>
                      <Input
                        label={t(locale, 'common.apiKey')}
                        type="password"
                        placeholder="sk-..."
                        value={draft.value}
                        onChange={(value) => updateKeyDraft(index, { value })}
                      />
                      <Row justify="between" align="center" gap="sm" wrap>
                        <Text muted size="xs" truncate>
                          Saved as: {draftNames[index]}
                        </Text>
                        <Button size="xs" variant="ghost" onPress={() => updateKeyDraft(index, { open: !draft.open })}>
                          {t(locale, draft.open ? 'common.hideOptions' : 'common.options')}
                        </Button>
                      </Row>
                      {draft.open ? (
                        <Stack gap="sm">
                          <Input
                            label={t(locale, 'common.keyName')}
                            placeholder={draftNames[index]}
                            value={draft.name}
                            onChange={(value) => updateKeyDraft(index, { name: value })}
                          />
                          <Input
                            label={t(locale, 'common.priority')}
                            placeholder="0"
                            value={draft.priority}
                            onChange={(value) => updateKeyDraft(index, { priority: value })}
                          />
                          <Input
                            label={t(locale, 'common.weight')}
                            placeholder="1"
                            value={draft.weight}
                            onChange={(value) => updateKeyDraft(index, { weight: value })}
                          />
                          <Input
                            label={t(locale, 'common.limitsJson')}
                            placeholder='{"rpm":60,"rpd":1000}'
                            value={draft.limits}
                            onChange={(value) => updateKeyDraft(index, { limits: value })}
                          />
                        </Stack>
                      ) : null}
                    </Stack>
                  </Box>
                ))}
                <Button size="xs" variant="outline" icon="add" onPress={addAnotherKey}>
                  {t(locale, 'provider.addAnotherKey')}
                </Button>
                <Row gap="xs" wrap>
                  <Button size="xs" variant="solid" tone="accent" onPress={() => void submitKeyDrafts(provider.name)}>
                    {filledDrafts > 1 ? t(locale, 'provider.addKeysNamed', { count: filledDrafts }) : t(locale, 'provider.addKey')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onPress={() => {
                      set(keyFormFor, '')
                      set(keyDrafts, [])
                    }}
                  >
                    {t(locale, 'common.cancel')}
                  </Button>
                </Row>
                <Text muted size="xs">{t(locale, 'help.keyLimits')}</Text>
              </Stack>
              </Card>
            ) : null}

            {pool.map((key) => {
              const token = `key:${provider.name}:${key.secretKey}`
              const editToken = `key-edit:${provider.name}:${key.secretKey || key.id || ''}`
              const editingKey = read(keyEditFor) === editToken
              const keyUsageEntry = keyUsage.get(key.secretKey)
              const keyQuotaEntry = keyQuota.get(key.secretKey)
              const rateLines = keyRateLines(keyUsageEntry, keyQuotaEntry)
              const keyMeta = [
                (key.priority ?? 0) !== 0 ? t(locale, 'provider.priorityNamed', { priority: key.priority ?? 0 }) : '',
                (key.weight ?? 1) !== 1 ? t(locale, 'provider.weightNamed', { weight: key.weight ?? 1 }) : '',
                key.limits && Object.keys(key.limits).length ? t(locale, 'provider.limitsBadge', { limits: JSON.stringify(key.limits) }) : ''
              ].filter(Boolean).join(' · ')
              return (
                <Stack key={key.secretKey || key.id} gap="sm">
                  <Row justify="between" align="center" gap="sm">
                    <Box grow minWidth={0}>
                      <Row gap="xs" align="center">
                        <Box minWidth={0} maxWidth={160}>
                          <Text size="xs" weight="medium" truncate>
                            {key.id || key.secretKey}
                          </Text>
                        </Box>
                        <Box shrink={false}>
                          <Switch
                            label={'\u200B'}
                            checked={key.enabled !== false}
                            onChange={(checked) => void updateProviderKey(provider.name, key.secretKey, { enabled: checked })}
                          />
                        </Box>
                        <KeyBadges usage={keyUsageEntry} quota={keyQuotaEntry} />
                      </Row>
                    </Box>
                    {rateLines.length ? (
                      <Box grow minWidth={0}>
                        <Stack gap="xs" align="end">
                          {rateLines.map((line, index) => (
                            <Text key={`${index}-${line}`} muted size="xs" truncate>
                              {line}
                            </Text>
                          ))}
                        </Stack>
                      </Box>
                    ) : null}
                    <Box shrink={false}>
                      <Button
                        size="xs"
                        variant="ghost"
                        icon="edit"
                        tooltip={t(locale, 'tip.editKeyOptions')}
                        onPress={() => {
                          if (editingKey) closeKeyEdit()
                          else startKeyEdit(provider.name, key)
                        }}
                      >
                        {editingKey ? t(locale, 'common.close') : t(locale, 'common.options')}
                      </Button>
                    </Box>
                  </Row>
                  <KeyUsageBar usage={keyUsageEntry} quota={keyQuotaEntry} />
                  {!editingKey && keyMeta ? (
                    <Text muted size="xs">
                      {keyMeta}
                    </Text>
                  ) : null}
                  {editingKey ? (
                    <Card title={t(locale, 'provider.keyOptions')}>
                    <Stack gap="sm">
                      <Row justify="between" align="center" gap="sm" wrap>
                        <Row gap="xs" align="center" wrap>
                          {read(keyEditValueOpen) ? null : (
                            <Button
                              size="xs"
                              variant="ghost"
                              icon="edit"
                              disabled={read(keyEditValueLoading)}
                              onPress={() => void openKeyValueEdit(provider.name, key.secretKey)}
                            >
                              {read(keyEditValueLoading) ? t(locale, 'common.loading') : t(locale, 'provider.editKey')}
                            </Button>
                          )}
                          <Button size="xs" variant="ghost" icon="copy" onPress={() => void copyProviderKey(key.secretKey)}>
                            {t(locale, 'provider.copyKey')}
                          </Button>
                          {keyUsageEntry?.block ? (
                            <Button size="xs" variant="ghost" icon="refresh" onPress={() => void clearKeyBlock(provider.name, key)}>
                              {t(locale, 'provider.clearMark')}
                            </Button>
                          ) : null}
                        </Row>
                        <Button
                          size="xs"
                          variant="ghost"
                          icon="delete"
                          tone="danger"
                          onPress={() => {
                            closeKeyEdit()
                            set(confirmTarget, token)
                          }}
                        >
                          {t(locale, 'provider.removeKey')}
                        </Button>
                      </Row>
                      {read(keyEditValueOpen) ? (
                        <Stack gap="sm">
                          <Input
                            label={t(locale, 'common.apiKey')}
                            type="text"
                            placeholder={t(locale, 'ph.pasteKey')}
                            value={read(keyEditValue)}
                            onChange={(value) => set(keyEditValue, value)}
                          />
                          <Row justify="end" gap="xs">
                            <Button
                              size="xs"
                              variant="ghost"
                              onPress={() => {
                                set(keyEditValue, '')
                                set(keyEditValueOpen, false)
                              }}
                            >
                              {t(locale, 'common.cancel')}
                            </Button>
                            <Button
                              size="xs"
                              variant="solid"
                              tone="accent"
                              onPress={() => void saveKeyValueEdit(provider.name, key.secretKey)}
                            >
                              {t(locale, 'provider.saveKey')}
                            </Button>
                          </Row>
                        </Stack>
                      ) : null}
                      <Separator />
                      <Input
                        label={t(locale, 'common.keyName')}
                        placeholder={key.secretKey}
                        value={read(keyEditName)}
                        onChange={(value) => set(keyEditName, value)}
                      />
                      <Row gap="sm" align="start">
                        <Input
                          label={t(locale, 'common.priority')}
                          placeholder="0"
                          value={read(keyEditPriority)}
                          onChange={(value) => set(keyEditPriority, value)}
                        />
                        <Input
                          label={t(locale, 'common.weight')}
                          placeholder="1"
                          value={read(keyEditWeight)}
                          onChange={(value) => set(keyEditWeight, value)}
                        />
                      </Row>
                      <Input
                        label={t(locale, 'common.limitsJson')}
                        placeholder='{"rpm":60,"rpd":1000}'
                        value={read(keyEditLimits)}
                        onChange={(value) => set(keyEditLimits, value)}
                      />
                      <Row gap="xs">
                        <Button size="xs" variant="solid" tone="accent" onPress={() => void saveKeyEdit(provider.name, key.secretKey)}>
                          {t(locale, 'provider.saveKeyOptions')}
                        </Button>
                        <Button size="xs" variant="ghost" onPress={closeKeyEdit}>
                          {t(locale, 'common.cancel')}
                        </Button>
                      </Row>
                    </Stack>
                    </Card>
                  ) : null}
                  {read(confirmTarget) === token ? (
                    <ConfirmDelete
                      message={t(locale, 'provider.removeKeyConfirm', { key: key.id || key.secretKey, name: provider.name })}
                      onConfirm={() => {
                        set(confirmTarget, '')
                        void removeProviderKey(provider.name, key.secretKey)
                      }}
                      onCancel={() => set(confirmTarget, '')}
                    />
                  ) : null}
                </Stack>
              )
            })}
          </Stack>
        ) : null}

        {divided ? <Separator /> : null}
      </Stack>
    </ListItem>
  )
}

function vpnServers(): VpnServerConfig[] {
  return read(config)?.vpnServers ?? []
}

function resetVpnForm() {
  set(vpnFormOpen, false)
  set(vpnEditId, '')
  set(vpnName, '')
  set(vpnType, 'socks5')
  set(vpnHost, '')
  set(vpnPort, '')
  set(vpnUsername, '')
  set(vpnPassword, '')
}

function startEditVpn(server: VpnServerConfig) {
  set(vpnEditId, server.id)
  set(vpnName, server.name)
  set(vpnType, server.type)
  set(vpnHost, server.host)
  set(vpnPort, String(server.port))
  // Never prefill credentials from storage; leaving them blank keeps the
  // existing secret. The panel only reads secrets for an explicit edit.
  set(vpnUsername, '')
  set(vpnPassword, '')
  set(vpnFormOpen, true)
}

async function saveVpnServer() {
  const host = read(vpnHost).trim()
  const port = Number(read(vpnPort))
  if (!host) {
    set(error, noticeKey('errors.vpnNeedsHost'))
    return
  }
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    set(error, noticeKey('errors.vpnPortRange'))
    return
  }
  try {
    const result = await plugin.request('router.vpn.save', {
      server: {
        ...(read(vpnEditId) ? { id: read(vpnEditId) } : {}),
        name: read(vpnName).trim() || host,
        type: read(vpnType),
        host,
        port
      },
      username: read(vpnUsername),
      password: read(vpnPassword)
    }) as { server: VpnServerConfig }
    resetVpnForm()
    flash(noticeKey('flash.vpnServerSaved', { name: result.server.name }))
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.saveFailed', { reason: translateWorkerMessage((cause as Error).message, currentLocale()) }))
  }
}

async function removeVpnServer(id: string) {
  try {
    await plugin.request('router.vpn.remove', { id })
    resetVpnForm()
    flash(noticeKey('flash.vpnServerRemoved'))
    await refresh()
  } catch (cause) {
    set(error, noticeKey('errors.vpnRemoveFailed', { reason: (cause as Error).message }))
  }
}

function VpnFormPage() {
  const locale = currentLocale()
  const editing = Boolean(read(vpnEditId))
  return (
    <FullPage
      title={editing ? t(locale, 'vpn.editServer') : t(locale, 'vpn.newServer')}
      onBack={resetVpnForm}
      actions={
        <PagePrimary
          icon="check"
          label={editing ? t(locale, 'vpn.saveServer') : t(locale, 'vpn.addServer')}
          short={editing ? t(locale, 'common.save') : t(locale, 'models.add')}
          onPress={() => void saveVpnServer()}
        />
      }
    >
      <Input label={t(locale, 'vpn.serverName')} placeholder={t(locale, 'ph.homeProxy')} value={read(vpnName)} onChange={(value) => set(vpnName, value)} />
      <Select
        label={t(locale, 'common.protocol')}
        value={read(vpnType)}
        options={[
          { value: 'socks5', label: 'SOCKS5' },
          { value: 'http', label: t(locale, 'opt.httpProxy') }
        ]}
        onChange={(value) => set(vpnType, value as 'http' | 'socks5')}
      />
      <Row gap="sm" wrap>
        <Box grow minWidth={0}>
          <Input label={t(locale, 'vpn.serverHost')} placeholder="127.0.0.1" value={read(vpnHost)} onChange={(value) => set(vpnHost, value)} />
        </Box>
        <Box width={120}>
          <Input label={t(locale, 'vpn.serverPort')} placeholder={read(vpnType) === 'socks5' ? '1080' : '8080'} value={read(vpnPort)} onChange={(value) => set(vpnPort, value)} />
        </Box>
      </Row>
      <Text muted size="xs">
        {read(vpnType) === 'socks5'
          ? t(locale, 'vpn.dnsHint')
          : t(locale, 'vpn.connectHint')}
      </Text>
      <Separator />
      <Text size="sm" weight="semibold">{t(locale, 'vpn.credentialsOptional')}</Text>
      <Text muted size="xs">{t(locale, 'desc.secretStoreKeep')}</Text>
      <Input label={t(locale, 'vpn.proxyUser')} value={read(vpnUsername)} onChange={(value) => set(vpnUsername, value)} />
      <Input label={t(locale, 'vpn.proxyPassword')} value={read(vpnPassword)} onChange={(value) => set(vpnPassword, value)} />
    </FullPage>
  )
}

function VpnServersCard() {
  const locale = currentLocale()
  const servers = vpnServers()
  return (
    <Card
      title={t(locale, 'providers.vpnServers')}
      description={t(locale, 'desc.vpnServers')}
    >
      <Stack gap="sm">
        {servers.length ? (
          <Stack gap="xs">
            {servers.map((server) => (
              <Box key={server.id} direction="row" align="center" gap="sm" background="muted" radius="md" padding="sm" wrap>
                <Box grow minWidth={0}>
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      <Text size="sm" weight="medium" truncate>{server.name}</Text>
                      <Badge tone="neutral">{server.type.toUpperCase()}</Badge>
                      {server.enabled === false ? <Badge tone="neutral">{t(locale, 'common.disabled')}</Badge> : null}
                      {server.secretKey ? <Badge tone="success">{t(locale, 'vpn.auth')}</Badge> : null}
                    </Row>
                    <Text muted size="xs" truncate>{server.host}:{server.port}</Text>
                  </Stack>
                </Box>
                <Row gap="xs" align="center">
                  <IconButton size="xs" icon="edit" label={t(locale, 'vpn.editNamed', { name: server.name })} tooltip={t(locale, 'tip.edit')} onPress={() => startEditVpn(server)} />
                  <IconButton size="xs" icon="delete" label={t(locale, 'vpn.removeNamed', { name: server.name })} tooltip={t(locale, 'tip.remove')} onPress={() => void removeVpnServer(server.id)} />
                </Row>
              </Box>
            ))}
          </Stack>
        ) : (
          <Text muted size="xs">{t(locale, 'help.noServers')}</Text>
        )}

        <Row justify="end">
          <Button
            size="xs"
            variant="solid"
            tone="accent"
            icon="add"
            onPress={() => {
              resetVpnForm()
              set(vpnFormOpen, true)
            }}
          >
            {t(locale, 'vpn.addServer')}
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}

function SchedulerSettings() {
  const locale = currentLocale()
  const cfg = read(config)
  const scheduler = cfg?.scheduler ?? {}
  const circuit = cfg?.circuitBreaker ?? {}
  const saveScheduler = (patch: NonNullable<RouterConfig['scheduler']>) => {
    void saveConfig((next) => {
      next.scheduler = { ...(next.scheduler ?? {}), ...patch }
    })
  }
  const saveCircuit = (patch: NonNullable<RouterConfig['circuitBreaker']>) => {
    void saveConfig((next) => {
      next.circuitBreaker = { ...(next.circuitBreaker ?? {}), ...patch }
    })
  }
  return (
    <Card
      title={t(locale, 'sched.cardTitle')}
      description={t(locale, 'desc.scheduler')}
    >
      <Stack gap="sm">
        <Heading level={3}>{t(locale, 'sched.keyPool')}</Heading>
        <Switch
          label={t(locale, 'sched.priorityTiers')}
          checked={scheduler.priorityTiers !== false}
          onChange={(checked) => saveScheduler({ priorityTiers: checked })}
        />
        <Text muted size="xs">{t(locale, 'help.priorityTiers')}</Text>
        <Switch
          label={t(locale, 'sched.preferHeadroom')}
          checked={scheduler.utilizationAware !== false}
          onChange={(checked) => saveScheduler({ utilizationAware: checked })}
        />
        <Text muted size="xs">{t(locale, 'help.schedulerHeadroom')}</Text>
        <Switch
          label={t(locale, 'sched.keepSessions')}
          checked={scheduler.cacheAffinity !== false}
          onChange={(checked) => saveScheduler({ cacheAffinity: checked })}
        />
        <Text muted size="xs">{t(locale, 'help.schedulerSessions')}</Text>

        <Separator />
        <Heading level={3}>{t(locale, 'sched.circuitBreakerTitle')}</Heading>
        <Switch
          label={t(locale, 'sched.circuitBreaker')}
          checked={circuit.enabled !== false}
          onChange={(checked) => saveCircuit({ enabled: checked })}
        />
        <Text muted size="xs">{t(locale, 'help.circuitBreaker')}</Text>
        <Text muted size="xs">
          {t(locale, 'help.keysLimitIntro')}<Code>all_keys_exhausted</Code>{t(locale, 'help.keysLimitAfterCode')}<Code>Retry-After</Code>{t(locale, 'help.keysLimitAfterRetry')}<Code>420</Code>{t(locale, 'help.keysLimitAfterLegacy')}<Code>exhaustedStatus: 420</Code>{t(locale, 'help.keysLimitAfterExhausted')}
        </Text>
      </Stack>
    </Card>
  )
}

const USAGE_WINDOWS: { value: UsageWindow; labelKey: string }[] = [
  { value: 'today', labelKey: 'usage.windowToday' },
  { value: '1h', labelKey: 'usage.window1h' },
  { value: '7d', labelKey: 'usage.window7d' },
  { value: '30d', labelKey: 'usage.window30d' }
]

const USAGE_DIMENSIONS: { value: 'model' | 'agent' | 'route' | 'provider'; labelKey: string }[] = [
  { value: 'model', labelKey: 'usage.dimModel' },
  { value: 'agent', labelKey: 'usage.dimAgent' },
  { value: 'route', labelKey: 'usage.dimRoute' },
  { value: 'provider', labelKey: 'usage.dimProvider' }
]

function Usage() {
  const locale = currentLocale()
  const metric = read(usage)
  const activeWindow = currentUsageWindow()
  const activeDimension = read(usageDimension) ?? 'model'
  const isRefreshing = read(usageRefreshing)
  const searchQuery = read(usageSearch).trim().toLowerCase()
  const quotaReports = read(keyQuotaReports)

  const hasData = Boolean(
    metric &&
    (metric.requests > 0 ||
      metric.totalTokens > 0 ||
      metric.cost > 0 ||
      (metric.daily?.length ?? 0) > 0 ||
      (metric.byProviderSpend?.length ?? 0) > 0)
  )

  const successTone: Tone | undefined = metric && metric.requests > 0
    ? metric.successRate >= 0.95
      ? 'success'
      : metric.successRate >= 0.8
        ? 'warning'
        : 'danger'
    : undefined

  // Token mix
  const mixInput = Math.max(0, (metric?.uncachedTokens ?? 0) - (metric?.outputTokens ?? 0))
  const mixOutput = metric?.outputTokens ?? 0
  const mixCached = metric?.cachedTokens ?? 0
  const mixTotal = mixInput + mixOutput + mixCached || 1
  const mixSegments: { key: string; label: string; value: number; tone: Tone }[] = [
    { key: 'input', label: t(locale, 'usage.mixInput'), value: mixInput, tone: 'warning' },
    { key: 'output', label: t(locale, 'usage.mixOutput'), value: mixOutput, tone: 'success' },
    { key: 'cached', label: t(locale, 'usage.mixCached'), value: mixCached, tone: 'danger' }
  ]
  const hasMix = mixInput + mixOutput + mixCached > 0
  const mixPercentages = mixSegments.map((segment) => hasMix ? Math.round((segment.value / mixTotal) * 100) : 0)
  const mixRemainder = hasMix ? 100 - mixPercentages.reduce((sum, percent) => sum + percent, 0) : 0
  if (mixRemainder) {
    const largest = mixPercentages.indexOf(Math.max(...mixPercentages))
    mixPercentages[largest] = Math.max(0, mixPercentages[largest] + mixRemainder)
  }
  const mixMinWidth = 6
  const visibleMixCount = mixPercentages.filter((percent) => percent > 0).length
  const mixBarPercentages = visibleMixCount && visibleMixCount * mixMinWidth <= 100
    ? mixPercentages.map((percent) => percent > 0
      ? Math.round(mixMinWidth + (percent / 100) * (100 - visibleMixCount * mixMinWidth))
      : 0)
    : mixPercentages
  const barRemainder = hasMix ? 100 - mixBarPercentages.reduce((sum, percent) => sum + percent, 0) : 0
  if (barRemainder) {
    const largest = mixBarPercentages.indexOf(Math.max(...mixBarPercentages))
    mixBarPercentages[largest] = Math.max(0, mixBarPercentages[largest] + barRemainder)
  }

  // Savings & Optimization
  const hasSavings = Boolean(
    (metric?.cacheHits ?? 0) > 0 ||
    (metric?.compressionSavedChars ?? 0) > 0 ||
    (metric?.relayEvents ?? 0) > 0
  )
  const cacheHitRate = metric && metric.requests > 0
    ? Math.round(((metric.cacheHits ?? 0) / metric.requests) * 100)
    : 0

  // Attribution data
  const rawModelRows = metric?.modelUsage ?? []
  const modelRows = searchQuery
    ? rawModelRows.filter((r) => r.model.toLowerCase().includes(searchQuery))
    : rawModelRows
  const maxModelCost = Math.max(0.000001, ...rawModelRows.map((r) => r.cost))

  const agentRows = metric?.byAgent ?? []
  const maxAgentCost = Math.max(0.000001, ...agentRows.map((r) => r.cost))

  const routeRows = metric?.byRoute ?? []
  const maxRouteCost = Math.max(0.000001, ...routeRows.map((r) => r.cost))

  const providerSpendRows = [...(metric?.byProviderSpend ?? [])].sort((a, b) => b.cost - a.cost)
  const maxProviderCost = Math.max(0.000001, ...providerSpendRows.map((r) => r.cost))
  const keySpendRows = metric?.byKey ?? []

  // Daily activity
  const dailyRows = metric?.daily ?? []
  const maxDailyTokens = Math.max(1, ...dailyRows.map((day) => day.input + day.output + day.cacheRead + day.cacheWrite))
  const maxDailyCost = Math.max(0.000001, ...dailyRows.map((day) => day.cost))
  const totalFailovers = dailyRows.reduce((sum, day) => sum + day.failovers, 0)

  // Upstream quotas & balances
  const quotaReportsWithMeters = quotaReports.filter((r) => r.keys.some((k) => k.meters.length > 0))

  return (
    <Stack gap="md">
      {/* 1. Header Toolbar */}
      <Box background="muted" radius="md" padding="xs">
        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="xs" align="center">
            {USAGE_WINDOWS.map((w) => (
              <Button
                key={w.value}
                size="xs"
                variant={activeWindow === w.value ? 'solid' : 'ghost'}
                tone={activeWindow === w.value ? 'accent' : undefined}
                onPress={() => void refreshUsage(w.value)}
              >
                {t(locale, w.labelKey as MessageKey)}
              </Button>
            ))}
          </Row>
          <Row gap="xs" align="center">
            <IconButton
              size="xs"
              icon="refresh"
              label={t(locale, 'usage.refreshUsage')}
              tooltip={t(locale, 'tip.refreshUsage')}
              disabled={isRefreshing}
              onPress={() => void refreshUsage()}
            />
            <IconButton
              size="xs"
              icon="download"
              label={t(locale, 'usage.exportCsv')}
              tooltip={t(locale, 'tip.exportCsv')}
              disabled={!hasData}
              onPress={exportUsageCsv}
            />
            <IconButton
              size="xs"
              icon="copy"
              label={t(locale, 'usage.copySummary')}
              tooltip={t(locale, 'tip.copySummary')}
              disabled={!hasData}
              onPress={() => void copyUsageSummary()}
            />
          </Row>
        </Row>
      </Box>

      {!hasData ? (
        <EmptyState
          title={t(locale, 'usage.titleNoUsage')}
          description={t(locale, 'usage.emptyWindow', { window: usageWindowLabel(activeWindow, locale) })}
        />
      ) : (
        <>
          {/* 2. Executive KPIs */}
          <Card title={t(locale, 'usage.titleOverview')}>
            <Stack gap="sm">
              <Grid columns={2} gap="xs">
                <StatChip
                  label={t(locale, 'usage.estimatedSpend')}
                  value={formatUsd(metric.cost)}
                  tone="success"
                  hint={(metric.unpricedRequests ?? 0) > 0 ? t(locale, 'usage.unpricedHint', { count: formatNumber(metric.unpricedRequests ?? 0) }) : undefined}
                />
                <StatChip
                  label={t(locale, 'usage.tokenVolume')}
                  value={formatNumber(metric.totalTokens)}
                  hint={t(locale, 'usage.ioHint', { input: formatNumber(metric.inputTokens), output: formatNumber(metric.outputTokens) })}
                />
                <StatChip
                  label={t(locale, 'usage.requests')}
                  value={formatNumber(metric.requests)}
                  tone={successTone}
                  hint={t(locale, 'usage.okHint', { percent: (metric.successRate * 100).toFixed(1), latency: formatLatency(metric.avgLatencyMs).replace(/\s/g, '') })}
                />
                <StatChip
                  label={t(locale, 'usage.costSaved')}
                  value={formatUsd(metric.cacheSavedCost ?? 0)}
                  tone={(metric.cacheSavedCost ?? 0) > 0 ? 'accent' : undefined}
                  hint={t(locale, 'usage.hitsHint', { count: formatNumber(metric.cacheHits ?? 0) })}
                />
              </Grid>

              {hasMix ? (
                <Stack gap="xs">
                  <Box direction="row" gap="md" wrap>
                    {mixSegments.map((segment, index) => (
                      <Row key={segment.key} align="center" gap="xs">
                        <Box background={segment.tone} radius="full" height={8} width={8} />
                        <Text size="xs" muted>{segment.label}</Text>
                        <Text size="xs" weight="semibold">{formatNumber(segment.value)}</Text>
                        <Text size="xs" muted>{mixPercentages[index]}%</Text>
                      </Row>
                    ))}
                  </Box>
                  <Box direction="row" height={10} width="100%" background="muted" radius="full">
                    {mixSegments.map((segment, index) => mixBarPercentages[index] > 0 ? (
                      <Box key={segment.key} background={segment.tone} height={10} width={`${mixBarPercentages[index]}%`} />
                    ) : null)}
                  </Box>
                </Stack>
              ) : null}
            </Stack>
          </Card>

          {/* 3. Optimization ROI */}
          {hasSavings ? (
            <Card title={t(locale, 'usage.titleRoi')}>
              <Grid columns={3} gap="xs">
                <StatChip
                  label={t(locale, 'usage.cacheHits')}
                  value={`${formatNumber(metric.cacheHits ?? 0)} (${cacheHitRate}%)`}
                  tone="accent"
                />
                <StatChip
                  label={t(locale, 'usage.tokensSaved')}
                  value={formatNumber(metric.cacheSavedTokens ?? 0)}
                  tone="success"
                />
                <StatChip
                  label={t(locale, 'usage.prunedChars')}
                  value={metric.compressionSavedChars ? formatNumber(metric.compressionSavedChars) : '0'}
                  hint={metric.relayEvents ? t(locale, 'usage.relaysHint', { count: metric.relayEvents }) : undefined}
                />
              </Grid>
            </Card>
          ) : null}

          {/* 4. Multi-Dimensional Attribution */}
          <Card title={t(locale, 'usage.titleAttribution')}>
            <Stack gap="sm">
              <Row gap="xs" wrap>
                {USAGE_DIMENSIONS.map((dim) => (
                  <Button
                    key={dim.value}
                    size="xs"
                    variant={activeDimension === dim.value ? 'solid' : 'ghost'}
                    tone={activeDimension === dim.value ? 'accent' : undefined}
                    onPress={() => set(usageDimension, dim.value)}
                  >
                    {t(locale, dim.labelKey as MessageKey)}
                  </Button>
                ))}
              </Row>

              {activeDimension === 'model' ? (
                <Stack gap="xs">
                  {rawModelRows.length > 4 ? (
                    <Input
                      label={t(locale, 'usage.filterModels')}
                      labelHidden
                      type="search"
                      placeholder={t(locale, 'ph.searchModel')}
                      value={read(usageSearch)}
                      onChange={(value) => set(usageSearch, value)}
                    />
                  ) : null}
                  {!modelRows.length ? (
                    <Text muted size="xs">{t(locale, 'usage.noModelMatch')}</Text>
                  ) : (
                    modelRows.map((row) => (
                      <Box key={row.model} background="muted" radius="md" padding="xs">
                        <Stack gap="xs">
                          <Row justify="between" align="center" gap="xs">
                            <Row gap="xs" align="center">
                              <Text size="xs" weight="semibold" truncate>{row.model}</Text>
                              {row.priced === false || (row.unpricedRequests ?? 0) > 0 ? (
                                <Badge tone="warning">{t(locale, 'usage.unpricedBadge')}</Badge>
                              ) : null}
                            </Row>
                            <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                          </Row>
                          {barPercent(row.cost, maxModelCost) > 0 ? (
                            <TrendBar value={row.cost} max={maxModelCost} tone="accent" />
                          ) : null}
                          <Row justify="between" align="center" gap="xs" wrap>
                            <Text muted size="xs">
                              {formatNumber(row.requests)} reqs · {formatNumber(row.input)} in · {formatNumber(row.output)} out
                            </Text>
                            {row.cacheRead + row.cacheWrite > 0 ? (
                              <Text muted size="xs">
                                {formatNumber(row.cacheRead + row.cacheWrite)} cache
                              </Text>
                            ) : null}
                          </Row>
                        </Stack>
                      </Box>
                    ))
                  )}
                </Stack>
              ) : null}

              {activeDimension === 'agent' ? (
                <Stack gap="xs">
                  {!agentRows.length ? (
                    <Text muted size="xs">{t(locale, 'usage.noAgentRequests')}</Text>
                  ) : (
                    agentRows.map((row) => (
                      <Box key={row.agent} background="muted" radius="md" padding="xs">
                        <Stack gap="xs">
                          <Row justify="between" align="center" gap="xs">
                            <Row gap="xs" align="center">
                              <Text size="xs" weight="semibold" truncate>{row.agent}</Text>
                              {row.failovers ? <Badge tone="warning">{row.failovers} failover{row.failovers === 1 ? '' : 's'}</Badge> : null}
                            </Row>
                            <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                          </Row>
                          {barPercent(row.cost, maxAgentCost) > 0 ? (
                            <TrendBar value={row.cost} max={maxAgentCost} tone="success" />
                          ) : null}
                          <Text muted size="xs">{formatNumber(row.requests)} reqs · {formatNumber(row.tokens ?? 0)} tok</Text>
                        </Stack>
                      </Box>
                    ))
                  )}
                </Stack>
              ) : null}

              {activeDimension === 'route' ? (
                <Stack gap="xs">
                  {!routeRows.length ? (
                    <Text muted size="xs">{t(locale, 'usage.noRouteRequests')}</Text>
                  ) : (
                    routeRows.map((row) => (
                      <Box key={row.route} background="muted" radius="md" padding="xs">
                        <Stack gap="xs">
                          <Row justify="between" align="center" gap="xs">
                            <Row gap="xs" align="center">
                              <Text size="xs" weight="semibold" truncate>{row.route}</Text>
                              {row.failovers ? <Badge tone="warning">{row.failovers} failover{row.failovers === 1 ? '' : 's'}</Badge> : null}
                            </Row>
                            <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                          </Row>
                          {barPercent(row.cost, maxRouteCost) > 0 ? (
                            <TrendBar value={row.cost} max={maxRouteCost} tone="accent" />
                          ) : null}
                          <Text muted size="xs">{formatNumber(row.requests)} reqs · {formatNumber(row.tokens ?? 0)} tok</Text>
                        </Stack>
                      </Box>
                    ))
                  )}
                </Stack>
              ) : null}

              {activeDimension === 'provider' ? (
                <Stack gap="xs">
                  {!providerSpendRows.length ? (
                    <Text muted size="xs">{t(locale, 'usage.noProviderSpend')}</Text>
                  ) : (
                    <>
                      {providerSpendRows.map((row) => (
                        <Box key={row.provider} background="muted" radius="md" padding="xs">
                          <Stack gap="xs">
                            <Row justify="between" align="center" gap="xs">
                              <Row gap="xs" align="center">
                                <Text size="xs" weight="semibold" truncate>{row.provider}</Text>
                                {row.failovers ? <Badge tone="warning">{row.failovers} failover{row.failovers === 1 ? '' : 's'}</Badge> : null}
                              </Row>
                              <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                            </Row>
                            {barPercent(row.cost, maxProviderCost) > 0 ? (
                              <TrendBar value={row.cost} max={maxProviderCost} tone="warning" />
                            ) : null}
                            <Text muted size="xs">{formatNumber(row.requests)} reqs · {formatNumber(row.tokens ?? 0)} tok</Text>
                          </Stack>
                        </Box>
                      ))}

                      {keySpendRows.length ? (
                        <Stack gap="xs">
                          <Separator />
                          <Text size="xs" muted weight="semibold">{t(locale, 'usage.byCredentialKey')}</Text>
                          {keySpendRows.map((k) => (
                            <Row key={k.credential} justify="between" align="center" gap="xs">
                              <Text size="xs" truncate>{k.credential}</Text>
                              <Text size="xs" weight="medium">{formatUsd(k.cost)} ({formatNumber(k.requests)} reqs · {formatNumber(k.tokens ?? 0)} tok)</Text>
                            </Row>
                          ))}
                        </Stack>
                      ) : null}
                    </>
                  )}
                </Stack>
              ) : null}
            </Stack>
          </Card>

          {/* 5. Provider Quotas & Balances */}
          {quotaReportsWithMeters.length ? (
            <Card title={t(locale, 'usage.titleQuotas')}>
              <Stack gap="sm">
                <Row justify="end">
                  <Button size="xs" variant="ghost" icon="refresh" onPress={() => void refreshKeyQuotas(true)}>{t(locale, 'usage.refreshQuotas')}</Button>
                </Row>
                {quotaReportsWithMeters.map((report) => (
                  <Stack key={report.provider} gap="xs">
                    <Text size="xs" weight="semibold" truncate>{report.provider}</Text>
                    {report.keys.map((k) => (
                      <Stack key={k.secretKey} gap="xs">
                        {k.meters.map((meter, mi) => {
                          const meterLabel = meter.label ?? meter.id ?? t(locale, 'usage.defaultBalance')
                          const val = meter.remaining != null
                            ? `${meter.remaining} ${meter.unit ?? ''}`.trim()
                            : meter.used != null
                              ? `${meter.used} ${meter.unit ?? ''}`.trim()
                              : ''
                          const isPercent = meter.unit === '%'
                          const usedPercent = isPercent
                            ? (meter.used ?? 0)
                            : (meter.limit && meter.used != null ? Math.round((meter.used / meter.limit) * 100) : null)
                          return (
                            <Box key={`${k.secretKey}-${mi}`} background="muted" radius="md" padding="xs">
                              <Stack gap="xs">
                                <Row justify="between" align="center" gap="xs">
                                  <Text size="xs" muted truncate>{meterLabel} ({k.secretKey})</Text>
                                  <Text size="xs" weight="semibold">{val}</Text>
                                </Row>
                                {usedPercent != null ? (
                                  <TrendBar
                                    value={usedPercent}
                                    max={100}
                                    display={`${usedPercent}%`}
                                    tone={usedPercent > 90 ? 'danger' : usedPercent > 75 ? 'warning' : 'accent'}
                                  />
                                ) : null}
                              </Stack>
                            </Box>
                          )
                        })}
                      </Stack>
                    ))}
                  </Stack>
                ))}
              </Stack>
            </Card>
          ) : null}

          {/* 6. Daily Activity */}
          {dailyRows.length ? (
            <Card title={t(locale, 'usage.titleDaily')}>
              <Stack gap="md">
                <Stack gap="xs">
                  <Text muted size="xs">{t(locale, 'usage.tokensByDay')}</Text>
                  {dailyRows.map((day) => {
                    const total = day.input + day.output + day.cacheRead + day.cacheWrite
                    return <TrendBar key={day.day} label={day.day.slice(5)} value={total} max={maxDailyTokens} display={formatNumber(total)} />
                  })}
                </Stack>
                <Stack gap="xs">
                  <Text muted size="xs">{t(locale, 'usage.costByDay')}</Text>
                  {dailyRows.map((day) => (
                    <TrendBar key={`cost-${day.day}`} label={day.day.slice(5)} value={day.cost} max={maxDailyCost} display={formatUsd(day.cost)} tone="success" />
                  ))}
                  {totalFailovers > 0 ? (
                    <Text muted size="xs">
                      {totalFailovers} failover{totalFailovers === 1 ? '' : 's'} in this window.
                    </Text>
                  ) : null}
                </Stack>
              </Stack>
            </Card>
          ) : null}

          {/* 7. Pricing Transparency */}
          {(metric.unpricedRequests ?? 0) > 0 ? (
            <Callout tone="warning" title={t(locale, 'usage.titleUnpriced')}>
              <Text size="xs">
                {formatNumber(metric.unpricedRequests ?? 0)} request{(metric.unpricedRequests ?? 0) === 1 ? '' : 's'} used a model with no published pricing catalog entry.
              </Text>
            </Callout>
          ) : null}
        </>
      )}
    </Stack>
  )
}

function AddProviderPage() {
  const locale = currentLocale()
  const mode = read(addMode)
  const preset = findPreset(read(presetId))
  const addedPresets = addedPresetIds()
  const chosenPresetAdded = Boolean(read(presetId)) && addedPresets.has(read(presetId))
  const customNameProblem = read(customName).trim() ? customProviderNameProblem(read(customName)) : ''
  const presetText = read(presetFilter).trim()
  const presetChosenLabel = preset ? presetLabel(preset) : ''
  // The field shows the chosen label after a pick; that text is not a filter.
  const presetNeedle = presetText === presetChosenLabel ? '' : presetText
  const presetListOpen = read(presetOpen)
  // Match the label the field shows ("Name — id"): a needle that still holds
  // part of the chosen label (em dash and all) keeps matching after an edit.
  const presetMatches = presetListOpen
    ? read(presetList).filter((item) => !presetNeedle || matchesFilter(presetLabel(item), presetNeedle))
    : []
  return (
    <FullPage
      title={t(locale, 'add.title')}
      onBack={exitAddProvider}
      actions={
        mode === 'preset' ? (
          <PagePrimary
            icon="check"
            label={t(locale, 'add.title')}
            short={t(locale, 'models.add')}
            disabled={!read(presetId) || chosenPresetAdded}
            onPress={() => void addPresetProvider()}
          />
        ) : mode === 'custom' ? (
          <PagePrimary
            icon="add"
            label={t(locale, 'add.title')}
            short={t(locale, 'models.add')}
            disabled={Boolean(customNameProblem)}
            onPress={() => void addCustomProvider()}
          />
        ) : null
      }
    >
      <Stack gap="sm">
        <Row gap="xs" wrap>
          <Button
            size="xs"
            variant={read(addMode) === 'preset' ? 'solid' : 'outline'}
            tone={read(addMode) === 'preset' ? 'accent' : undefined}
            onPress={() => {
              switchAddMode('preset')
              set(customKeys, [blankKeyDraft()])
            }}
          >
            {t(locale, 'add.fromPreset')}
          </Button>
            <Button
              size="xs"
              variant={read(addMode) === 'custom' ? 'solid' : 'outline'}
              tone={read(addMode) === 'custom' ? 'accent' : undefined}
              onPress={() => {
                switchAddMode('custom')
                set(presetKeys, [blankKeyDraft()])
              }}
            >
              {t(locale, 'add.customProvider')}
            </Button>
            <Button
              size="xs"
              variant={read(addMode) === 'webchat' ? 'solid' : 'outline'}
              tone={read(addMode) === 'webchat' ? 'accent' : undefined}
              onPress={() => {
                switchAddMode('webchat')
                void refreshWebchat()
              }}
            >
              {t(locale, 'add.webChat')}
            </Button>
          </Row>

          {read(addMode) === 'preset' ? (
            <Stack gap="sm">
              <Row gap="xs" align="center">
                <Box grow>
                  <Input
                    label={t(locale, 'add.labelPreset')}
                    labelHidden
                    type="search"
                    placeholder={t(locale, 'ph.searchPreset')}
                    value={read(presetFilter)}
                    onChange={(value) => {
                      set(presetFilter, value)
                      if (value.trim() !== presetChosenLabel) {
                        set(presetId, '')
                        set(presetOpen, true)
                      }
                    }}
                    onSubmit={() => {
                      const first = presetMatches.find((item) => !addedPresets.has(item.id))
                      if (presetNeedle && first) choosePreset(first)
                    }}
                  />
                </Box>
                <IconButton
                  size="xs"
                  variant="ghost"
                  icon={presetListOpen ? 'collapse' : 'expand'}
                  label={presetListOpen ? t(locale, 'preset.hide') : t(locale, 'preset.show')}
                  tooltip={presetListOpen ? t(locale, 'preset.hide') : t(locale, 'preset.show')}
                  onPress={() => set(presetOpen, !presetListOpen)}
                />
              </Row>
              {presetListOpen ? (
                presetMatches.length ? (
                  <>
                    <Box maxHeight={280} scroll="y">
                      <List>
                        {presetMatches.slice(0, 80).map((item) => (
                          <ListItem
                            key={item.id}
                            title={item.name}
                            description={addedPresets.has(item.id) ? t(locale, 'preset.added', { id: item.id }) : item.id}
                            icon={addedPresets.has(item.id) ? 'check' : undefined}
                            current={item.id === read(presetId)}
                            disabled={addedPresets.has(item.id)}
                            onPress={() => choosePreset(item)}
                          />
                        ))}
                      </List>
                    </Box>
                    {presetMatches.length > 80 ? (
                      <Text muted size="xs">
                        Showing 80 of {presetMatches.length} matches — keep typing to narrow them.
                      </Text>
                    ) : null}
                  </>
                ) : (
                  <Text muted size="xs">
                    {presetNeedle ? `No presets match "${presetNeedle}".` : t(locale, 'preset.none')}
                  </Text>
                )
              ) : null}
              {chosenPresetAdded ? (
                <Text size="xs" tone="warning">{t(locale, 'help.presetAdded')}</Text>
              ) : null}
              <Text muted size="xs">
                {presetDescription(preset)}
              </Text>
              {preset?.env?.length ? (
                <Text muted size="xs">
                  Environment variables: {preset.env.join(', ')}. Keys entered here are stored in Orca's secret store.
                </Text>
              ) : null}
              {preset?.websiteUrl ? (
                <Text muted size="xs">
                  Docs: {preset.websiteUrl}
                </Text>
              ) : null}
              {preset?.defaultModels.length ? (
                <Text muted size="xs">
                  Suggested models: {preset.defaultModels.slice(0, 8).join(', ')}
                  {preset.defaultModels.length > 8 ? t(locale, 'preset.more', { count: preset.defaultModels.length - 8 }) : ''}
                </Text>
              ) : null}
              {preset ? (
                <Row justify="between" align="center" gap="sm">
                  <Text size="sm" muted truncate>
                    Provider name: {presetProviderName()}
                  </Text>
                </Row>
              ) : null}
              <FormGroup title={t(locale, 'add.titleKeys')} description={t(locale, 'desc.secretStore')}>
                <KeyDraftRows
                  drafts={read(presetKeys)}
                  taken={existingSecretNames()}
                  onChange={(index, patch) => patchDraft(presetKeys, index, patch)}
                  onRemove={(index) => dropDraft(presetKeys, index)}
                />
                <Button size="xs" variant="outline" icon="add" onPress={() => appendDraft(presetKeys)}>
                  {t(locale, 'provider.addAnotherKey')}
                </Button>
              </FormGroup>
              <Text muted size="xs">{t(locale, 'help.addKeys')}</Text>
            </Stack>
          ) : read(addMode) === 'webchat' ? (
            <WebChat />
          ) : (
            <Stack gap="sm">
              <Select
                label={t(locale, 'add.labelTemplate')}
                value={read(customTemplate) || 'blank'}
                placeholder={t(locale, 'opt.blank')}
                options={[
                  { value: 'blank', label: t(locale, 'opt.blank') },
                  ...read(templateList).map((item) => ({ value: item.id, label: item.name }))
                ]}
                onChange={(value) => applyCustomTemplate(value === 'blank' ? '' : value)}
              />
              {read(customTemplate) ? (
                <Text muted size="xs">{t(locale, 'help.relayThirdParty')}</Text>
              ) : null}
              <Row gap="xs" align="center">
                <Text size="xs" muted>
                  {t(locale, 'add.providerName')}
                </Text>
                <Box grow>
                  <Input label={t(locale, 'add.labelName')} labelHidden placeholder="my-provider" value={read(customName)} onChange={(value) => set(customName, value)} />
                </Box>
              </Row>
              {customNameProblem ? (
                <Text size="xs" tone="danger">
                  {customNameProblem}
                </Text>
              ) : null}
              <Switch
                label={t(locale, 'add.labelEnabled')}
                checked={read(customEnabled)}
                onChange={(checked) => set(customEnabled, checked)}
              />
              <FormGroup
                title={read(customEndpoints).length > 1 ? t(locale, 'common.endpoints') : t(locale, 'common.endpoint')}
                description={t(locale, 'desc.baseUrls')}
              >
                {read(customEndpoints).map((endpoint, index) => (
                  <Stack key={index} gap="xs">
                    <Row gap="xs" align="center">
                      <Text size="xs" muted>
                        {read(customEndpoints).length > 1 ? t(locale, 'provider.baseUrlNamed', { index: index + 1 }) : t(locale, 'provider.baseUrl')}
                      </Text>
                      <Box grow>
                        <Input
                          label={read(customEndpoints).length > 1 ? t(locale, 'provider.baseUrlNamed', { index: index + 1 }) : t(locale, 'provider.baseUrl')}
                          labelHidden
                          placeholder="https://api.example.com/v1 or http://127.0.0.1:11434/v1"
                          value={endpoint.baseUrl}
                          onChange={(value) => updateCustomEndpoint(index, { baseUrl: value })}
                        />
                      </Box>
                      {read(customEndpoints).length > 1 ? (
                        <IconButton
                          size="xs"
                          icon="delete"
                          label={t(locale, 'provider.removeEndpointNamed', { index: index + 1 })}
                          tooltip={t(locale, 'tip.removeEndpoint')}
                          onPress={() =>
                            set(customEndpoints, read(customEndpoints).filter((_, position) => position !== index))
                          }
                        />
                      ) : null}
                    </Row>
                    <Text muted size="xs">
                      {t(locale, 'common.protocol')}
                    </Text>
                    <ProtocolChips
                      active={(id) => endpoint.protocols.includes(id)}
                      onToggle={(id, next) => toggleCustomEndpointProtocol(index, id, next)}
                    />
                  </Stack>
                ))}
                <Row gap="xs" wrap align="center">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="add"
                    onPress={() => set(customEndpoints, [...read(customEndpoints), { baseUrl: '', protocols: [] }])}
                  >
                    {t(locale, 'provider.addEndpoint')}
                  </Button>
                </Row>
              </FormGroup>
              <FormGroup title={t(locale, 'add.titleModels')} description={t(locale, 'desc.modelIds')}>
                <Textarea
                  label={t(locale, 'add.labelModelIds')}
                  labelHidden
                  placeholder={'gpt-4o | 128000 | 16384\ndeepseek-v4.1-flash-1214 | 1000000 | 384000 | 1 | 2 | 0.5 | 0.5'}
                  rows={4}
                  value={read(customModels)}
                  onChange={(value) => set(customModels, value)}
                />
                <Text muted size="xs">{t(locale, 'help.pricesModelName')}</Text>
                <Row gap="xs" wrap align="center">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="search"
                    disabled={read(fetchingModels) || !read(customEndpoints)[0]?.baseUrl.trim()}
                    onPress={() => void fetchCustomModels()}
                  >
                    {read(fetchingModels) ? t(locale, 'models.fetching') : t(locale, 'models.fetch')}
                  </Button>
                </Row>
              </FormGroup>
              <FormGroup title={t(locale, 'add.titleUsageSource')}>
                <Input
                  label={t(locale, 'add.labelUsageEndpoint')}
                  placeholder="https://api.example.com/v1/credits"
                  value={read(customUsageDraft).endpoint}
                  onChange={(value) => set(customUsageDraft, { ...read(customUsageDraft), endpoint: value })}
                />
                <Select
                  label={t(locale, 'add.labelMethod')}
                  value={read(customUsageDraft).method}
                  options={[
                    { value: 'GET', label: 'GET' },
                    { value: 'POST', label: 'POST' }
                  ]}
                  onChange={(value) => set(customUsageDraft, { ...read(customUsageDraft), method: value })}
                />
                <Select
                  label={t(locale, 'add.labelAuth')}
                  value={read(customUsageDraft).auth}
                  options={[
                    { value: 'provider-api-key', label: t(locale, 'opt.bearerKey') },
                    { value: 'none', label: t(locale, 'opt.noAuth') }
                  ]}
                  onChange={(value) => set(customUsageDraft, { ...read(customUsageDraft), auth: value })}
                />
                <Textarea
                  label={t(locale, 'add.labelMetersJson')}
                  placeholder={'[{"id":"balance","kind":"balance","label":"Balance","remaining":"$.data.balance","unit":"USD"}]'}
                  rows={5}
                  value={read(customUsageDraft).meters}
                  onChange={(value) => set(customUsageDraft, { ...read(customUsageDraft), meters: value })}
                />
                <Text muted size="xs">{t(locale, 'help.mapJsonFields')}</Text>
              </FormGroup>
              <FormGroup title={t(locale, 'add.titleKeys')} description={t(locale, 'desc.secretStore')}>
                <KeyDraftRows
                  drafts={read(customKeys)}
                  taken={existingSecretNames()}
                  onChange={(index, patch) => patchDraft(customKeys, index, patch)}
                  onRemove={(index) => dropDraft(customKeys, index)}
                />
                <Button size="xs" variant="outline" icon="add" onPress={() => appendDraft(customKeys)}>
                  {t(locale, 'provider.addAnotherKey')}
                </Button>
              </FormGroup>
            </Stack>
          )}
        </Stack>
          </FullPage>
  )
}

function Providers() {
  const locale = currentLocale()
  if (read(modelPickerFor)) return <ModelPickerPage token={read(modelPickerFor)} />
  if (read(providerEditFor)) return <ProviderEditPage name={read(providerEditFor)} />
  if (read(addProviderOpen)) return <AddProviderPage />
  const ups = read(providers)
  return (
    <Stack gap="md">
      <InfoBanner
        title={t(locale, 'providers.cardIntro')}
        open={read(providersInfoOpen) ?? ups.length === 0}
        onOpenChange={(open) => set(providersInfoOpen, open)}
      >
        <Text size="sm">{t(locale, 'help.providersIntro')}<Code>{t(locale, 'providers.testAll')}</Code>{t(locale, 'help.providersIntroAfter')}</Text>
      </InfoBanner>

      <Row gap="xs" wrap align="center">
        <Button
          variant="solid"
          tone="accent"
          icon="add"
          onPress={openAddProvider}
        >
          {t(locale, 'add.title')}
        </Button>
        <Button variant="outline" icon="refresh" onPress={() => void testProviders()}>
          {t(locale, 'providers.testAll')}
        </Button>
      </Row>

      <Separator />

      {ups.length ? (
        <List label={t(locale, 'common.providers')}>
          {ups.map((provider, index) => (
            <ProviderRow key={provider.name} provider={provider} divided={index < ups.length - 1} />
          ))}
        </List>
      ) : null}
    </Stack>
  )
}

function PolicyCard({ policy, index }: { policy: RequestPolicy; index: number }) {
  const locale = currentLocale()
  const summary = [
    { label: t(locale, 'policy.when'), value: conditionSummary(policy) },
    ...(policy.model ? [{ label: t(locale, 'policy.defaultModelLabel'), value: policy.model }] : []),
    { label: t(locale, 'policy.rewrite'), value: rewriteSummary(policy) },
    { label: t(locale, 'policy.fallback'), value: fallbackSummary(policy) }
  ]
  return (
    <Card title={policy.name}>
      <Stack gap="sm">
        <KeyValue items={summary} />
        <Row justify="between" align="center" wrap gap="sm">
          <Switch
            label={t(locale, 'common.enabled')}
            checked={policy.enabled !== false}
            onChange={(checked) => void togglePolicy(index, checked)}
          />
          <Row gap="xs" align="center">
            <Button size="xs" variant="ghost" icon="edit" onPress={() => startEditPolicy(index)}>
              {t(locale, 'tip.edit')}
            </Button>
            <IconButton size="xs" icon="delete" label={t(locale, 'policy.deleteNamed', { name: policy.name })} onPress={() => set(confirmTarget, `policy:${index}`)} />
          </Row>
        </Row>
        {read(confirmTarget) === `policy:${index}` ? (
          <ConfirmDelete
            confirmLabel={t(locale, 'policy.delete')}
            message={t(locale, 'policy.deleteConfirm', { name: policy.name })}
            onConfirm={() => {
              set(confirmTarget, '')
              void removePolicy(index)
            }}
            onCancel={() => set(confirmTarget, '')}
          />
        ) : null}
      </Stack>
    </Card>
  )
}

function PolicyPage() {
  const locale = currentLocale()
  const editing = read(policyEditIndex) >= 0
  return (
    <FullPage
      title={editing ? t(locale, 'policy.editTitle', { name: read(policyName) || t(locale, 'policy.defaultName') }) : t(locale, 'policy.newTitle')}
      onBack={cancelPolicyEdit}
      actions={
        <PagePrimary
          icon="check"
          label={editing ? t(locale, 'policy.save') : t(locale, 'policy.add')}
          short={editing ? t(locale, 'common.save') : t(locale, 'models.add')}
          onPress={() => void addPolicy()}
        />
      }
    >

        <Stack gap="sm">
          <Heading level={3}>{t(locale, 'policy.match')}</Heading>
          <Input label={t(locale, 'policy.policyName')} placeholder="Claude requests" value={read(policyName)} onChange={(value) => set(policyName, value)} />
          <Switch
            label={t(locale, 'policy.matchAll')}
            checked={read(policyMatchAll)}
            onChange={(checked) => set(policyMatchAll, checked)}
          />
          {read(policyMatchAll) ? (
            <Text muted size="xs">{t(locale, 'help.matchAll')}</Text>
          ) : (
            <>
              <Select label={t(locale, 'policy.matchSource')} value={read(policySource)} options={localizedOptions(SOURCE_OPTIONS, locale)} onChange={(value) => set(policySource, value)} />
              <Input label={t(locale, 'policy.field')} placeholder="model" value={read(policyField)} onChange={(value) => set(policyField, value)} />
              <Select label={t(locale, 'policy.operator')} value={read(policyOperator)} options={operatorOptions(locale)} onChange={(value) => set(policyOperator, value)} />
              <Input label={t(locale, 'policy.value')} placeholder="claude-" value={read(policyValue)} onChange={(value) => set(policyValue, value)} />
            </>
          )}

          <Separator />
          <Heading level={3}>{t(locale, 'policy.defaultModelHeading')}</Heading>
          <Input
            label={t(locale, 'policy.defaultModel')}
            placeholder="anthropic/claude-sonnet-4-20250514"
            value={read(policyModel)}
            onChange={(value) => set(policyModel, value)}
          />
          <Text muted size="xs">{t(locale, 'help.defaultModel')}</Text>

          <Separator />
          <Heading level={3}>{t(locale, 'policy.rewrites')}</Heading>
          {read(policyRewrites).length ? (
            <Stack gap="sm">
              {read(policyRewrites).map((draft, index) => (
                <Box key={index} background="muted" radius="md" padding="sm">
                  <Stack gap="sm">
                    <Row justify="between" align="center" gap="sm">
                      <Text size="sm" weight="semibold">
                        Rewrite {index + 1}
                      </Text>
                      <IconButton
                        size="xs"
                        icon="delete"
                        label={t(locale, 'policy.removeRewriteNamed', { index: index + 1 })}
                        tooltip={t(locale, 'tip.removeRewrite')}
                        onPress={() => removeRewriteDraft(index)}
                      />
                    </Row>
                    <Input
                      label={t(locale, 'policy.path')}
                      placeholder="request.body.model"
                      value={draft.key}
                      onChange={(value) => updateRewriteDraft(index, { key: value })}
                    />
                    <Select
                      label={t(locale, 'policy.operation')}
                      value={draft.operation}
                      options={localizedOptions(REWRITE_OPERATIONS, locale)}
                      onChange={(value) => updateRewriteDraft(index, { operation: value })}
                    />
                    {draft.operation !== 'delete' ? (
                      <Input
                        label={t(locale, 'policy.value')}
                        placeholder="anthropic/claude-sonnet-4-20250514"
                        value={draft.value}
                        onChange={(value) => updateRewriteDraft(index, { value })}
                      />
                    ) : null}
                    {draft.operation === 'array-replace' ? (
                      <Input
                        label={t(locale, 'policy.matchValue')}
                        placeholder={t(locale, 'ph.valueToReplace')}
                        value={draft.match}
                        onChange={(value) => updateRewriteDraft(index, { match: value })}
                      />
                    ) : null}
                  </Stack>
                </Box>
              ))}
            </Stack>
          ) : (
            <Text muted size="xs">{t(locale, 'help.noRewrites')}</Text>
          )}
          <Button size="xs" variant="outline" icon="add" onPress={addRewriteDraft}>
            {t(locale, 'policy.addRewrite')}
          </Button>
          <Text muted size="xs">{t(locale, 'help.pathsDotNotation')}</Text>

          <Separator />
          <Heading level={3}>{t(locale, 'policy.failover')}</Heading>
          <Text muted size="xs">{t(locale, 'help.policyFallback')}</Text>
          <Row justify="between" align="center" wrap gap="sm">
            <Text size="xs" weight="semibold">
              {t(locale, 'policy.fallbackChain')}
            </Text>
            <Button
              size="xs"
              variant="ghost"
              icon="code"
              onPress={() => {
                if (read(policyFallbackRaw)) {
                  set(policyFallback, splitModelList(read(policyFallbackText)))
                  set(policyFallbackRaw, false)
                } else {
                  set(policyFallbackText, read(policyFallback).join(', '))
                  set(policyFallbackRaw, true)
                }
              }}
            >
              {read(policyFallbackRaw) ? t(locale, 'route.useTargetList') : t(locale, 'route.editAsText')}
            </Button>
          </Row>
          {read(policyFallbackRaw) ? (
            <Input
              label={t(locale, 'policy.fallbackEntries')}
              placeholder="fast-route, openai/gpt-5"
              value={read(policyFallbackText)}
              onChange={(value) => set(policyFallbackText, value)}
            />
          ) : (
            <PolicyFallbackPicker entries={read(policyFallback)} onChange={(entries) => set(policyFallback, entries)} />
          )}

        </Stack>
          </FullPage>
  )
}

function PoliciesCard() {
  const locale = currentLocale()
  const policyList = read(policies)
  return (
    <Card
      title={t(locale, 'policy.globalPolicies')}
      description={t(locale, 'desc.policies')}
    >
    <Stack gap="md">
      <Row justify="end">
        <Button
          variant="solid"
          tone="accent"
          icon="add"
          onPress={() => {
            resetPolicyForm()
            set(policyOpen, true)
          }}
        >
          {t(locale, 'policy.newTitle')}
        </Button>
      </Row>
      {policyList.length ? (
        <Stack gap="sm">
          {policyList.map((policy, index) => (
            <PolicyCard key={`${policy.id ?? policy.name}-${index}`} policy={policy} index={index} />
          ))}
        </Stack>
      ) : (
        <Text muted size="sm">{t(locale, 'help.noPolicies')}</Text>
      )}
    </Stack>
    </Card>
  )
}

function PolicyFallbackPicker({
  entries,
  onChange
}: {
  entries: string[]
  onChange: (entries: string[]) => void
}) {
  const locale = currentLocale()
  const list = read(providers)
  const routeChoices = read(mergedRoutesView)
    .filter((route) => route.enabled !== false)
    .map((route) => ({ value: route.name, label: route.name, kind: 'route' as const }))
  const targetChoices = list.flatMap((provider) =>
    (provider.models ?? []).map((model) => ({
      value: `${provider.name}/${model}`,
      label: providerModelLabel(provider, model),
      kind: 'target' as const
    }))
  )
  const choices = [...routeChoices, ...targetChoices]
  const filter = read(policyFallbackFilter)
  const needle = filter.trim().toLowerCase()
  const shown = (needle
    ? choices.filter((choice) => matchesFilter(`${choice.value} ${choice.label}`, filter))
    : choices)
    .slice()
    .sort((a, b) => Number(entries.includes(b.value)) - Number(entries.includes(a.value)))
  const selected = entries.filter((entry) => choices.some((choice) => choice.value === entry)).length
  const allShownChecked = shown.length > 0 && shown.every((choice) => entries.includes(choice.value))
  const toggle = (value: string, checked: boolean) => {
    if (checked) {
      if (entries.includes(value)) return
      onChange([...entries, value])
      return
    }
    onChange(entries.filter((entry) => entry !== value))
  }
  const bulkLabel = needle
    ? allShownChecked
      ? t(locale, 'models.deselectShown')
      : t(locale, 'models.selectShown')
    : allShownChecked
      ? t(locale, 'models.deselectAll')
      : t(locale, 'models.selectAll')
  const apply = (checked: boolean) => {
    if (checked) {
      const next = [...entries]
      for (const choice of shown) if (!next.includes(choice.value)) next.push(choice.value)
      onChange(next)
      return
    }
    const remove = new Set(shown.map((choice) => choice.value))
    onChange(entries.filter((entry) => !remove.has(entry)))
  }
  return (
    <Stack gap="sm">
      <Input
        label={t(locale, 'routes.filterFallback')}
        labelHidden
        type="search"
        placeholder={t(locale, 'ph.filterRoute')}
        value={filter}
        onChange={(value) => set(policyFallbackFilter, value)}
      />
      <Row gap="xs" wrap align="center">
        <Button size="xs" variant="outline" disabled={!shown.length} onPress={() => apply(!allShownChecked)}>
          {bulkLabel}
        </Button>
      </Row>
      <Text muted size="xs">
        {choices.length
          ? t(locale, 'route.selectedCount', { selected }) + (needle ? t(locale, 'models.showingSuffix', { count: shown.length }) : '')
          : t(locale, 'route.addFirst')}
      </Text>
      {entries.length ? (
        <Text size="xs">
          Order: {entries.join(' → ')}
        </Text>
      ) : null}
      {shown.length ? (
        <Box>
          <Stack gap="xs">
            {shown.map((choice) => (
              <Checkbox
                key={choice.value}
                label={choice.kind === 'route' ? t(locale, 'route.routeTag', { label: choice.label }) : choice.label}
                checked={entries.includes(choice.value)}
                onChange={(checked) => toggle(choice.value, checked)}
              />
            ))}
          </Stack>
        </Box>
      ) : (
        <Text muted size="xs">
          {needle ? t(locale, 'route.noTargetsMatch') : t(locale, 'route.noneYet')}
        </Text>
      )}
    </Stack>
  )
}

function RouteTargetPicker({
  rows,
  fetched,
  onChange
}: {
  rows: ChainRow[]
  fetched: ModelTarget[]
  onChange: (rows: ChainRow[]) => void
}) {
  const locale = currentLocale()
  const list = read(providers)
  const byName = new Map(list.map((provider) => [provider.name, provider]))
  const fetchedNames = read(routeFetchedNames)
  const filter = read(routeTargetFilter)
  const choices = routeTargetChoices(rows, list, fetched)
  const targetLabel = (target: ModelTarget) => {
    if (!target.provider) return target.model
    const provider = byName.get(target.provider)
    const name = fetchedNames[targetIdentity(target)]?.trim()
      || (provider ? providerModelName(provider, target.model) : '')
    if (!provider && !name) return `${target.provider}/${target.model}`
    return `${target.provider}/${name || target.model}`
  }
  const needle = filter.trim().toLowerCase()
  const shown = (
    needle
      ? choices.filter((choice) => matchesFilter(
        `${choice.target.provider}/${choice.target.model} ${targetLabel(choice.target)}`,
        filter
      ))
      : choices
  )
    .slice()
    .sort((a, b) => Number(b.checked) - Number(a.checked))
  const selected = choices.filter((choice) => choice.checked).length
  const newCount = choices.filter((choice) => choice.fetched).length
  const allShownChecked = shown.length > 0 && shown.every((choice) => choice.checked)
  const toRow = (target: ModelTarget) =>
    target.provider ? newChainRow(target.provider, target.model) : newChainRow(ANY_PROVIDER, target.model)
  const apply = (checked: boolean) => {
    if (checked) {
      const keys = new Set(rows.map((row) => targetIdentity(chainRowTarget(row))))
      const next = [...rows]
      for (const choice of shown) {
        const key = targetIdentity(choice.target)
        if (keys.has(key)) continue
        keys.add(key)
        next.push(toRow(choice.target))
      }
      onChange(next)
      return
    }
    const remove = new Set(shown.map((choice) => targetIdentity(choice.target)))
    onChange(rows.filter((row) => !remove.has(targetIdentity(chainRowTarget(row)))))
  }
  const toggle = (choice: TargetChoice, checked: boolean) => {
    if (checked) {
      if (rows.some((row) => targetIdentity(chainRowTarget(row)) === targetIdentity(choice.target))) return
      onChange([...rows, toRow(choice.target)])
      return
    }
    onChange(rows.filter((row) => targetIdentity(chainRowTarget(row)) !== targetIdentity(choice.target)))
  }
  const moveRow = (index: number, delta: number) => {
    const next = [...rows]
    const target = index + delta
    if (target < 0 || target >= next.length) return
    const current = next[index]
    next[index] = next[target]
    next[target] = current
    onChange(next)
  }
  const ordered = !read(routeFastest)
  const bulkLabel = needle
    ? allShownChecked
      ? t(locale, 'models.deselectShown')
      : t(locale, 'models.selectShown')
    : allShownChecked
      ? t(locale, 'models.deselectAll')
      : t(locale, 'models.selectAll')
  return (
    <Stack gap="sm">
      <Row gap="xs" align="center" wrap>
        <Box grow>
          <Input
            label={t(locale, 'routes.filterTargets')}
            labelHidden
            type="search"
            placeholder={t(locale, 'ph.filterProvider')}
            value={filter}
            onChange={(value) => set(routeTargetFilter, value)}
          />
        </Box>
        <Button size="xs" variant="ghost" disabled={!shown.length} onPress={() => apply(!allShownChecked)}>
          {bulkLabel}
        </Button>
      </Row>
      <Row justify="between" align="center" wrap gap="sm">
        <Text muted size="xs">
          {choices.length
            ? selected === 0
              ? ordered
                ? t(locale, 'route.tickTargets')
                : t(locale, 'route.tickAny')
              : `${selected} of ${choices.length} selected${
                  newCount ? t(locale, newCount === 1 ? 'models.fetchedNewSuffix' : 'models.fetchedNewSuffix_other', { count: newCount }) : ''
                }${needle ? t(locale, 'models.showingSuffix', { count: shown.length }) : ''}`
            : t(locale, 'route.noProviderModels')}
        </Text>
      </Row>
      {shown.length ? (
        <Box>
          <Stack gap="xs">
            {shown.map((choice) => (
              <Row key={targetIdentity(choice.target)} gap="sm" align="center">
                <Box grow>
                  <Checkbox
                    label={targetLabel(choice.target)}
                    checked={choice.checked}
                    onChange={(checked) => toggle(choice, checked)}
                  />
                </Box>
                {choice.fetched ? <Badge tone="accent">{t(locale, 'route.newBadge')}</Badge> : null}
              </Row>
            ))}
          </Stack>
        </Box>
      ) : (
        <Text muted size="xs">
          {needle ? t(locale, 'route.noTargetsMatch') : t(locale, 'route.noProviderModelsShort')}
        </Text>
      )}
      {choices.length ? (
        <Box>
          <Stack gap="xs">
            <Row justify="between" align="center" gap="sm" wrap>
              <Text size="xs" weight="semibold">
                {t(locale, 'route.resolvedOrder')}
              </Text>
              <Box width={240}>
                <Select
                  label={t(locale, 'routes.trySequence')}
                  labelHidden
                  value={ordered ? 'ordered' : 'fastest'}
                  options={[
                    { value: 'fastest', label: t(locale, 'route.fastestFirst') },
                    { value: 'ordered', label: t(locale, 'route.inOrder') }
                  ]}
                  onChange={(value) => set(routeFastest, value === 'fastest')}
                />
              </Box>
            </Row>
            {ordered ? (
              <>
                <Text muted size="xs">{t(locale, 'help.targetsOrder')}</Text>
                {rows.map((row, index) => {
                  const target = chainRowTarget(row)
                  const label = row.provider === ANY_PROVIDER
                    ? row.model
                    : (row.model ? targetLabel(target) : `${row.provider}/…`)
                  return (
                    <Row key={row.key} gap="xs" align="center">
                      <Box shrink={false}>
                        <Text muted size="xs">{`${index + 1}.`}</Text>
                      </Box>
                      <Box grow minWidth={0}>
                        <Text size="xs" truncate>
                          {label}
                        </Text>
                      </Box>
                      <Box shrink={false}>
                        <Button
                          size="xs"
                          variant="ghost"
                          tooltip={t(locale, 'tip.moveUp')}
                          disabled={index === 0}
                          onPress={() => moveRow(index, -1)}
                        >
                          ↑
                        </Button>
                      </Box>
                      <Box shrink={false}>
                        <Button
                          size="xs"
                          variant="ghost"
                          tooltip={t(locale, 'tip.moveDown')}
                          disabled={index === rows.length - 1}
                          onPress={() => moveRow(index, 1)}
                        >
                          ↓
                        </Button>
                      </Box>
                    </Row>
                  )
                })}
              </>
            ) : (
              <Text muted size="xs">{t(locale, 'help.fastestFirst')}</Text>
            )}
          </Stack>
        </Box>
      ) : null}
    </Stack>
  )
}

function routeRowsSummary(rows: ChainRow[]): string {
  const locale = currentLocale()
  const labels = rows
    .map((row) => (row.provider === ANY_PROVIDER ? row.model : `${row.provider}/${row.model || '…'}`))
    .filter(Boolean)
  if (!labels.length) return t(locale, 'route.noTargets')
  const shown = labels.slice(0, 3).join(' → ')
  return labels.length > 3 ? t(locale, 'route.moreTargets', { shown, count: labels.length - 3 }) : shown
}

function RouteTargetsPage() {
  const locale = currentLocale()
  const name = read(routeName).trim()
  return (
    <FullPage
      title={name ? t(locale, 'route.targetsTitle', { name }) : t(locale, 'route.targets')}
      onBack={() => set(routeTargetsOpen, false)}
      actions={
        <PagePrimary
          icon="check"
          label={t(locale, 'common.done')}
          short={t(locale, 'common.done')}
          onPress={() => set(routeTargetsOpen, false)}
        />
      }
    >
      <Row justify="between" align="center" wrap gap="sm">
        <Text muted size="xs">{t(locale, 'help.routeTargets')}</Text>
        <Button
          size="xs"
          variant="ghost"
          icon="search"
          disabled={read(globalModelsFetching)}
          onPress={() => void fetchRouteModels()}
        >
          {read(globalModelsFetching) ? t(locale, 'models.fetchingEllipsis') : t(locale, 'route.fetchAll')}
        </Button>
      </Row>
      <RouteTargetPicker
        rows={read(routeTargets)}
        fetched={read(routeFetchedModels)}
        onChange={(rows) => set(routeTargets, rows)}
      />
      {routeTargetWarnings(read(routeTargets)).length ? (
        <Text size="xs" tone="warning">
          {routeTargetWarnings(read(routeTargets)).join(' ')}
        </Text>
      ) : null}
    </FullPage>
  )
}

function RouteFormPage() {
  const locale = currentLocale()
  const editing = Boolean(read(routeEditName))
  const rows = read(routeTargets)
  const preview = previewChain('', rows, read(providers), read(aliases), disabledProviderNames())
  return (
    <FullPage
      title={editing ? t(locale, 'route.editTitle', { name: read(routeName) }) : t(locale, 'route.newTitle')}
      onBack={resetRouteForm}
      actions={
        <PagePrimary
          icon="check"
          label={editing ? t(locale, 'route.save') : t(locale, 'route.add')}
          short={editing ? t(locale, 'common.save') : t(locale, 'models.add')}
          onPress={() => void saveRoute()}
        />
      }
    >
      <Stack gap="xs">
        <Text size="xs" muted>
          {t(locale, 'routes.modelAlias')}
        </Text>
        <Input
          label={t(locale, 'routes.modelAlias')}
          labelHidden
          placeholder="fast"
          value={read(routeName)}
          onChange={(value) => set(routeName, value)}
        />
        <Text muted size="xs">{t(locale, 'help.routeModelName')}</Text>
      </Stack>

      <Stack gap="xs">
        <Row justify="between" align="center" wrap gap="sm">
          <Text size="sm" weight="semibold">
            {t(locale, 'route.targets')}
          </Text>
          <Button size="xs" variant="outline" icon="search" onPress={() => set(routeTargetsOpen, true)}>
            {t(locale, 'route.chooseTargets')}
          </Button>
        </Row>
        <Text muted size="xs">
          {routeRowsSummary(rows)}
        </Text>
      </Stack>

      {preview.warnings.length ? (
        <Stack gap="xs">
          {preview.warnings.map((warning, index) => (
            <Text key={`${warning.entry}-${index}`} size="xs" tone="warning">
              {warning.message}
            </Text>
          ))}
        </Stack>
      ) : null}

      <Separator />
      <Input
        label={t(locale, 'routes.retriesPerTarget')}
        placeholder="2"
        value={read(routeRetries)}
        onChange={(value) => set(routeRetries, value)}
      />
      <Text muted size="xs">{t(locale, 'help.retriesPerTarget')}</Text>

      <Separator />
      <Select
        label={t(locale, 'routes.vpnProxy')}
        value={read(routeVpn) || 'direct'}
        options={[
          { value: 'direct', label: t(locale, 'route.direct') },
          ...vpnServers()
            .filter((server) => server.enabled !== false)
            .map((server) => ({ value: server.id, label: server.name }))
        ]}
        onChange={(value) => set(routeVpn, value === 'direct' ? '' : value)}
      />
      <Text muted size="xs">{t(locale, 'help.routeVpn')}</Text>
    </FullPage>
  )
}

function RoutesPane() {
  const locale = currentLocale()
  const routes = read(mergedRoutesView)
  return (
    <Stack gap="md">
      {read(config)?.migration?.length ? (
        <Card title={t(locale, 'logs.migratedChains')}>
          <Stack gap="sm">
            <Stack gap="xs">
              {(read(config)?.migration ?? []).map((entry, index) => (
                <Row key={`${entry.kind}-${entry.to}-${index}`} gap="xs" align="center" wrap>
                  <Badge tone={entry.kind === 'global-chain' ? 'warning' : 'neutral'}>
                    {entry.kind === 'global-chain' ? 'global' : 'policy'}
                  </Badge>
                  <Text size="xs">
                    {entry.from} → {entry.to}
                    {entry.targets?.length
                      ? ` (${entry.targets.map((target) => (target.provider ? `${target.provider}/${target.model}` : target.model)).join(', ')})`
                      : ''}
                  </Text>
                </Row>
              ))}
            </Stack>
            <Button size="xs" variant="outline" onPress={() => void dismissMigrationReport()}>
              {t(locale, 'common.dismiss')}
            </Button>
          </Stack>
        </Card>
      ) : null}

      <Row justify="between" align="center" gap="sm" wrap>
        <Box grow>
          <SectionHeading title={t(locale, 'common.routes')} />
        </Box>
        <Button
          variant="solid"
          tone="accent"
          icon="add"
          onPress={() => {
            resetRouteForm()
            set(routeOpen, true)
          }}
        >
          {t(locale, 'route.newTitle')}
        </Button>
      </Row>


      {routes.length ? (
        <Stack gap="xs">
          {routes.map((route) => (
            <Stack key={route.name} gap="sm">
              <Box direction="row" align="center" gap="sm" background="muted" radius="md" padding="sm">
                <Box grow minWidth={0}>
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      <Text size="sm" weight="medium" truncate>
                        {route.name}
                      </Text>
                      <Badge tone={route.strategy === 'ordered' ? 'neutral' : 'success'}>
                        {t(locale, route.strategy === 'ordered' ? 'route.strategy.ordered' : 'route.strategy.fastest')}
                      </Badge>
                      {route.vpn ? (
                        <Badge tone="accent">
                          {t(locale, 'route.vpnNamed', { name: vpnServers().find((server) => server.id === route.vpn)?.name ?? route.vpn ?? '' })}
                        </Badge>
                      ) : null}
                      {read(routeRequests)[route.name] ? (
                        <Badge tone="neutral">{t(locale, 'route.requestsBadge', { count: read(routeRequests)[route.name] })}</Badge>
                      ) : null}
                      {read(routeFailovers)[route.name] ? (
                        <Badge tone="warning">{t(locale, 'route.failoversBadge', { count: read(routeFailovers)[route.name] })}</Badge>
                      ) : null}
                      {route.enabled === false ? <Badge tone="neutral">{t(locale, 'common.disabled')}</Badge> : null}
                    </Row>
                    <Text muted size="xs" truncate>
                      {routeTargetSummary(route)}
                    </Text>
                  </Stack>
                </Box>
                <Box shrink={false}>
                  <Row gap="xs" align="center">
                    <IconButton
                      size="xs"
                      icon="edit"
                      label={t(locale, 'route.editNamed', { name: route.name })}
                      tooltip={t(locale, 'tip.editRoute')}
                      onPress={() => startEditRoute(route)}
                    />
                    <IconButton
                      size="xs"
                      icon="delete"
                      label={t(locale, 'route.deleteNamed', { name: route.name })}
                      onPress={() => set(confirmTarget, `route:${route.name}`)}
                    />
                  </Row>
                </Box>
              </Box>
              {read(confirmTarget) === `route:${route.name}` ? (
                <ConfirmDelete
                  confirmLabel={t(locale, 'provider.deleteRoute')}
                  message={t(locale, 'route.deleteConfirm', { name: route.name })}
                  onConfirm={() => {
                    set(confirmTarget, '')
                    void removeRoute(route.name)
                  }}
                  onCancel={() => set(confirmTarget, '')}
                />
              ) : null}
            </Stack>
          ))}
        </Stack>
      ) : null}
    </Stack>
  )
}

function healthTone(state?: ProviderHealthView['state']): Tone {
  if (state === 'healthy') return 'success'
  if (state === 'open') return 'danger'
  if (state === 'degraded' || state === 'stale') return 'warning'
  return 'neutral'
}

function healthLabel(state?: ProviderHealthView['state']) {
  const locale = currentLocale()
  if (state === 'healthy') return t(locale, 'health.healthy')
  if (state === 'open') return t(locale, 'health.open')
  if (state === 'degraded') return t(locale, 'health.degraded')
  if (state === 'stale') return t(locale, 'health.stale')
  return t(locale, 'health.unknown')
}

function Routing() {
  const locale = currentLocale()
  if (read(routeTargetsOpen)) return <RouteTargetsPage />
  if (read(routeOpen) || read(routeEditName)) return <RouteFormPage />
  const routeCount = read(mergedRoutesView).length
  return (
    <Stack gap="md">
      <InfoBanner
        title={t(locale, 'routes.howRoutingWorks')}
        open={read(routingInfoOpen) ?? routeCount === 0}
        onOpenChange={(open) => set(routingInfoOpen, open)}
      >
        <Stack gap="sm">
          <Text size="sm">
            {t(locale, 'help.routeIntro')}<Code>smart</Code>{t(locale, 'help.routeOr')}<Code>fast</Code>{t(locale, 'help.routeBackedBy')}<Code>provider/model</Code>{t(locale, 'help.routeTargetsTail')}
          </Text>
          <Text size="sm">
            {t(locale, 'help.trySequenceBody')}<Code>Global Policy</Code>{t(locale, 'help.trySequenceTail')}
          </Text>
        </Stack>
      </InfoBanner>

      <RoutesPane />
    </Stack>
  )
}

function Settings() {
  const locale = currentLocale()
  if (read(policyOpen) || read(policyEditIndex) >= 0) return <PolicyPage />
  if (read(vpnFormOpen)) return <VpnFormPage />
  if (read(clientKeyOpen)) return <ClientKeyPage />
  const ups = read(providers)
  return (
    <Stack gap="md">
      <InfoBanner
        title={t(locale, 'settings.howSettingsWork')}
        open={read(settingsInfoOpen) ?? ups.length === 0}
        onOpenChange={(open) => set(settingsInfoOpen, open)}
      >
        <Stack gap="sm">
          <Text size="sm">{t(locale, 'help.settingsGlobal')}</Text>
          <Text size="sm">
            {t(locale, 'help.liveUnderProviders')}<Code>Providers</Code>{t(locale, 'help.liveUnderRouting')}<Code>Routing</Code>{t(locale, 'help.liveUnderEnd')}
          </Text>
        </Stack>
      </InfoBanner>

      <PoliciesCard />
      <VpnServersCard />
      <RequestOptimization />
      <SchedulerSettings />
      <Card
        title={t(locale, 'settings.clientAccess')}
        description={t(locale, 'settings.clientAccessDesc')}
      >
        <Stack gap="sm">
          <Text muted size="xs">
            {t(locale, 'settings.clientAccessNote')}
          </Text>
          <ClientAccess />
        </Stack>
      </Card>
      <Card
        title={t(locale, 'common.configuration')}
        description={t(locale, 'settings.configurationDesc')}
      >
        <Import />
      </Card>
    </Stack>
  )
}

function RequestOptimization() {
  const locale = currentLocale()
  const cfg = read(config)
  const compression = cfg?.compression ?? {}
  const relay = cfg?.contextRelay ?? {}
  const cache = cfg?.responseCache ?? {}
  const providerOptions = read(providers).map((provider) => ({ value: provider.name, label: provider.name }))
  const saveCompression = (patch: NonNullable<RouterConfig['compression']>) => {
    void saveConfig((next) => {
      next.compression = { ...(next.compression ?? {}), ...patch }
    })
  }
  const saveRelay = (patch: NonNullable<RouterConfig['contextRelay']>) => {
    void saveConfig((next) => {
      next.contextRelay = { ...(next.contextRelay ?? {}), ...patch }
    })
  }
  const saveCache = (patch: NonNullable<RouterConfig['responseCache']>) => {
    void saveConfig((next) => {
      next.responseCache = { ...(next.responseCache ?? {}), ...patch }
    })
  }
  const numberFrom = (value: string, fallback: number | undefined) => {
    if (!value.trim()) return fallback ?? 0
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : (fallback ?? 0)
  }
  return (
    <Card
      title={t(locale, 'opt.title')}
      description={t(locale, 'desc.optimization')}
    >
      <Stack gap="sm">
        <Heading level={3}>{t(locale, 'opt.promptCompression')}</Heading>
        <Switch
          label={t(locale, 'opt.compressPrompts')}
          checked={compression.enabled === true}
          onChange={(checked) => saveCompression({ enabled: checked })}
        />
        <Text muted size="xs">
          {t(locale, 'help.compressionBody')}<Code>x-router-compression: off</Code>{t(locale, 'help.compressionTail')}
        </Text>

        {compression.enabled ? (
          <>
            <Select
              label={t(locale, 'opt.compressionMode')}
              value={compression.mode ?? 'lite'}
              options={[
                { value: 'lite', label: t(locale, 'opt.modeLite') },
                { value: 'standard', label: t(locale, 'opt.modeStandard') },
                { value: 'aggressive', label: t(locale, 'opt.modeAggressive') }
              ]}
              onChange={(value) => saveCompression({ mode: value as NonNullable<RouterConfig['compression']>['mode'] })}
            />
            <Input
              label={t(locale, 'opt.minRequestSize')}
              placeholder="2000"
              value={String(compression.minChars ?? 2000)}
              onChange={(value) => saveCompression({ minChars: numberFrom(value, compression.minChars) })}
            />
            <Input
              label={t(locale, 'opt.recentTurns')}
              placeholder="4"
              value={String(compression.keepRecentMessages ?? 4)}
              onChange={(value) => saveCompression({ keepRecentMessages: numberFrom(value, compression.keepRecentMessages) })}
            />
            <Switch
              label={t(locale, 'opt.compressToolOutput')}
              checked={compression.toolResults !== false}
              onChange={(checked) => saveCompression({ toolResults: checked })}
            />
          </>
        ) : null}

        <Separator />
        <Heading level={3}>{t(locale, 'opt.contextRelayTitle')}</Heading>
        <Switch
          label={t(locale, 'opt.contextRelay')}
          checked={relay.enabled === true}
          onChange={(checked) => saveRelay({ enabled: checked })}
        />
        <Text muted size="xs">{t(locale, 'help.relay')}</Text>

        {relay.enabled ? (
          <>
            <Select
              label={t(locale, 'opt.whenToRelay')}
              value={relay.trigger ?? 'failover'}
              options={[
                { value: 'failover', label: t(locale, 'opt.relayFailover') },
                { value: 'always', label: t(locale, 'opt.relayAlways') },
                { value: 'both', label: t(locale, 'opt.relayBoth') }
              ]}
              onChange={(value) => saveRelay({ trigger: value as NonNullable<RouterConfig['contextRelay']>['trigger'] })}
            />
            <Input
              label={t(locale, 'opt.largePromptThreshold')}
              placeholder="24000"
              value={String(relay.maxChars ?? 24_000)}
              onChange={(value) => saveRelay({ maxChars: numberFrom(value, relay.maxChars) })}
            />
            <Input
              label={t(locale, 'opt.digestLength')}
              placeholder="200"
              value={String(relay.digestChars ?? 200)}
              onChange={(value) => saveRelay({ digestChars: numberFrom(value, relay.digestChars) })}
            />
          </>
        ) : null}

        <Separator />
        <Heading level={3}>{t(locale, 'opt.responseCacheTitle')}</Heading>
        <Switch
          label={t(locale, 'opt.responseCache')}
          checked={cache.enabled === true}
          onChange={(checked) => saveCache({ enabled: checked })}
        />
        <Text muted size="xs">
          {t(locale, 'help.cacheBody')}<Code>x-router-cache: off</Code>{t(locale, 'help.cacheTail')}
        </Text>

        {cache.enabled ? (
          <>
            <Select
              label={t(locale, 'opt.matchMode')}
              value={cache.mode ?? 'exact'}
              options={[
                { value: 'exact', label: t(locale, 'opt.cacheExact') },
                { value: 'semantic', label: t(locale, 'opt.cacheSemantic') }
              ]}
              onChange={(value) => saveCache({ mode: value as NonNullable<RouterConfig['responseCache']>['mode'] })}
            />
            <Input
              label={t(locale, 'opt.cacheLifetime')}
              placeholder="300"
              value={String(Math.round((cache.ttlMs ?? 300_000) / 1000))}
              onChange={(value) => saveCache({ ttlMs: Math.max(10, numberFrom(value, (cache.ttlMs ?? 300_000) / 1000)) * 1000 })}
            />
            {cache.mode === 'semantic' ? (
              <>
                <Select
                  label={t(locale, 'opt.embeddingProvider')}
                  value={cache.embeddingProvider ?? ''}
                  placeholder={t(locale, 'ph.chooseProvider')}
                  options={providerOptions}
                  onChange={(value) => saveCache({ embeddingProvider: value })}
                />
                <Input
                  label={t(locale, 'opt.embeddingModel')}
                  placeholder="text-embedding-3-small"
                  value={cache.embeddingModel ?? ''}
                  onChange={(value) => saveCache({ embeddingModel: value })}
                />
                <Input
                  label={t(locale, 'opt.similarityThreshold')}
                  placeholder="0.95"
                  value={String(cache.threshold ?? 0.95)}
                  onChange={(value) => saveCache({ threshold: numberFrom(value, cache.threshold) })}
                />
                <Text muted size="xs">{t(locale, 'help.cacheSemantic')}</Text>
              </>
            ) : null}
            <Switch
              label={t(locale, 'opt.skipWithTools')}
              checked={cache.skipTools !== false}
              onChange={(checked) => saveCache({ skipTools: checked })}
            />
            <Input
              label={t(locale, 'opt.onlyCacheTemperature')}
              placeholder="0"
              value={String(cache.maxTemperature ?? 0)}
              onChange={(value) => saveCache({ maxTemperature: numberFrom(value, cache.maxTemperature) })}
            />
            <Text muted size="xs">{t(locale, 'help.cacheTemperature')}</Text>
          </>
        ) : null}
      </Stack>
    </Card>
  )
}

function AgentRow({ route }: { route: AgentRoute }) {
  const locale = currentLocale()
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="sm">
        <Box grow>
          <Text size="sm" weight="medium" truncate>
            {route.name}
          </Text>
        </Box>
        {/* Orca's Switch requires a label; a zero-width space hides it. */}
        <Switch label={'\u200B'} checked={route.enabled} onChange={(checked) => void toggleAgent(route, checked)} />
      </Row>
      {route.globalCapable ? (
        <Row justify="between" align="center" gap="sm">
          <Text size="xs" muted>
            {t(locale, 'agents.writeGlobalConfig')}
          </Text>
          <Switch
            label={'\u200B'}
            checked={route.global}
            disabled={!route.enabled}
            onChange={(checked) => void toggleAgentGlobal(route, checked)}
          />
        </Row>
      ) : null}
    </Stack>
  )
}

// Full-page editor for the agent-facing model order. Every router model is in
// the list from the start, so reordering is just moving rows up and down inside
// the searchable list; the top row is what Codex priority 1 and Pi defaultModel
// treat as the default.
function AgentModelOrderPage() {
  const locale = currentLocale()
  const draft = read(agentModelOrderDraft)
  const choices = read(agentModelChoices)
  const filter = read(agentModelOrderFilter)
  const needle = filter.trim().toLowerCase()
  const byId = new Map(choices.map((choice) => [choice.id, choice]))
  const labelFor = (id: string) => byId.get(id)?.name ?? id
  const orderedShown = needle
    ? draft.filter((id) => matchesFilter(`${id} ${labelFor(id)}`, filter))
    : draft
  return (
    <FullPage
      title={t(locale, 'routes.modelOrderForAgents')}
      onBack={closeAgentModelOrder}
      actions={
        <PagePrimary
          icon="check"
          label={t(locale, 'routes.saveModelOrder')}
          short={t(locale, 'common.save')}
          onPress={() => void saveAgentModelOrder()}
        />
      }
    >
      <Text muted size="xs">{t(locale, 'help.modelOrderTop')}</Text>

      <Input
        label={t(locale, 'routes.filterModels')}
        labelHidden
        type="search"
        placeholder={t(locale, 'ph.filterModelsNameId')}
        value={filter}
        onChange={(value) => set(agentModelOrderFilter, value)}
      />
      <Text muted size="xs">
        {draft.length
          ? needle
            ? t(locale, draft.length === 1 ? 'agents.shownCount' : 'agents.shownCount_other', { shown: orderedShown.length, total: draft.length })
            : t(locale, draft.length === 1 ? 'agents.totalModels' : 'agents.totalModels_other', { count: draft.length })
          : t(locale, 'agents.noRouterModelsAvailable')}
      </Text>
      <Stack gap="xs">
        {orderedShown.map((id) => {
          const index = draft.indexOf(id)
          return (
            <Box key={id} background="muted" radius="md" padding="sm">
              <Row justify="between" align="center" gap="sm">
                <Box grow minWidth={0}>
                  <Row gap="xs" align="center">
                    {index === 0 ? <Badge tone="accent">{t(locale, 'agents.defaultBadge')}</Badge> : null}
                    <Text size="xs" truncate>{labelFor(id)}</Text>
                  </Row>
                  {labelFor(id) === id ? null : <Text muted size="xs" truncate>{id}</Text>}
                </Box>
                <Box shrink={false}>
                  <Row gap="xs">
                    <Button size="xs" variant="ghost" tooltip={t(locale, 'tip.setDefault')} disabled={index === 0} onPress={() => pinAgentModelOrder(index)}>⤒</Button>
                    <Button size="xs" variant="ghost" tooltip={t(locale, 'tip.moveUp')} disabled={index === 0} onPress={() => moveAgentModelOrder(index, -1)}>↑</Button>
                    <Button size="xs" variant="ghost" tooltip={t(locale, 'tip.moveDown')} disabled={index === draft.length - 1} onPress={() => moveAgentModelOrder(index, 1)}>↓</Button>
                  </Row>
                </Box>
              </Row>
            </Box>
          )
        })}
      </Stack>
    </FullPage>
  )
}

// The Agents tab's model-order card. The first entry is the default startup
// model; an empty order defers to provider order.
function AgentModelOrderCard() {
  const locale = currentLocale()
  const order = read(config)?.modelOrder ?? []
  const choices = read(agentModelChoices)
  const byId = new Map(choices.map((choice) => [choice.id, choice.name]))
  // A saved order can still name a provider or model that was removed since;
  // the worker drops those at read time, so show the first live entry.
  const first = order.find((id) => byId.has(id)) ?? choices[0]?.id
  const summary = first
    ? (byId.get(first) ?? first)
    : t(locale, 'agents.noRouterModels')
  const count = choices.length ? ` · ${t(locale, choices.length === 1 ? 'provider.modelCount' : 'provider.modelCount_other', { count: choices.length })}` : ''
  return (
    <Box border="neutral" radius="md" padding="sm">
      <Collapsible
        title={t(locale, 'routes.modelOrderForAgents')}
        description={t(locale, 'agents.modelOrderDefault', { summary, count })}
        open={read(agentModelOrderCardOpen)}
        onChange={(open) => set(agentModelOrderCardOpen, open)}
      >
        <Stack gap="sm">
          <Row justify="between" align="center" gap="sm" wrap>
            <Box grow minWidth={0}>
              <Text size="xs" muted>{t(locale, 'help.modelOrderCard')}</Text>
            </Box>
            <Button size="xs" variant="outline" onPress={() => openAgentModelOrder()}>
              {t(locale, 'agents.editOrder')}
            </Button>
          </Row>
          <Text muted size="xs">{t(locale, 'help.modelOrderList')}</Text>
        </Stack>
      </Collapsible>
    </Box>
  )
}

function Profiles() {
  const locale = currentLocale()
  if (read(agentModelOrderOpen)) return <AgentModelOrderPage />
  const agents = read(agentList)
  const installed = agents.filter((agent) => agent.installed)
  const others = agents.filter((agent) => !agent.installed)
  const enabledCount = agents.filter((agent) => agent.enabled).length
  const globalCount = agents.filter((agent) => agent.globalCapable && agent.global).length
  return (
    <Stack gap="md">
      <InfoBanner
        title={t(locale, 'agents.cardIntro')}
        open={read(profilesInfoOpen) ?? agents.length === 0}
        onOpenChange={(open) => set(profilesInfoOpen, open)}
      >
        <Text size="sm">{t(locale, 'help.agentsIntro')}</Text>
      </InfoBanner>

      <AgentModelOrderCard />

      {agents.length ? (
        <Stack gap="md">
          {installed.length ? (
            <Stack gap="xs">
              {installed.map((route) => (
                <Box key={route.agent} background="muted" radius="md" padding="sm">
                  <AgentRow route={route} />
                </Box>
              ))}
            </Stack>
          ) : (
            <Callout tone="neutral" title={t(locale, 'agents.noAgentsDetected')}>
              <Text size="sm">{t(locale, 'help.noAgents')}</Text>
            </Callout>
          )}

          {others.length ? (
            <Collapsible
              title={t(locale, 'agents.otherOrcaAgents')}
              description={t(locale, 'agents.notDetected', { count: others.length })}
              open={read(agentsOtherOpen)}
              onChange={(open) => set(agentsOtherOpen, open)}
            >
              <Stack gap="xs">
                {others.map((route) => (
                  <Box key={route.agent} background="muted" radius="md" padding="sm">
                    <AgentRow route={route} />
                  </Box>
                ))}
              </Stack>
            </Collapsible>
          ) : null}
        </Stack>
      ) : null}

      {agents.length ? (
        <Text muted size="xs">
          {enabledCount} of {agents.length} agents routed through the gateway
          {globalCount ? t(locale, 'agents.globalConfigCount', { count: globalCount }) : t(locale, 'agents.globalConfigNone')}
        </Text>
      ) : null}
    </Stack>
  )
}

function ClientKeyPage() {
  const locale = currentLocale()
  return (
    <FullPage
      title={t(locale, 'clientKeys.newKey')}
      onBack={() => set(clientKeyOpen, false)}
      actions={
        <PagePrimary
          icon="add"
          label={t(locale, 'clientKeys.createKey')}
          short={t(locale, 'clientKeys.createShort')}
          onPress={() => void createClientKey()}
        />
      }
    >
      <Input label={t(locale, 'common.keyName')} placeholder="Claude Code - laptop" value={read(clientKeyName)} onChange={(value) => set(clientKeyName, value)} />
      <Input
        label={t(locale, 'provider.expiresAt')}
        placeholder="2026-12-31T00:00:00Z"
        value={read(clientKeyExpires)}
        onChange={(value) => set(clientKeyExpires, value)}
      />
      <Input
        label={t(locale, 'common.limitsJson')}
        placeholder='{"rpm":60,"tpm":200000,"ipd":500}'
        value={read(clientKeyLimits)}
        onChange={(value) => set(clientKeyLimits, value)}
      />
      <Text muted size="xs">{t(locale, 'help.keyLimitsOptional')}</Text>
    </FullPage>
  )
}

function ClientAccess() {
  const locale = currentLocale()
  return (
    <Stack gap="sm">
      <Row justify="end">
        <Button variant="solid" tone="accent" icon="add" onPress={() => set(clientKeyOpen, true)}>
          {t(locale, 'clientKeys.create')}
        </Button>
      </Row>

      {read(clientKeys).length === 0 ? (
        <Text muted size="sm">{t(locale, 'help.noClientKeys')}</Text>
      ) : (
        <Stack gap="xs">
          {read(clientKeys).map((key) => (
            <Box key={key.id} background="muted" radius="md" padding="sm">
              <Stack gap="xs">
                <Row justify="between" align="center" gap="sm">
                  <Box grow>
                    <Row gap="xs" align="center" wrap>
                      <Text size="sm" weight="medium" truncate>
                        {key.name}
                      </Text>
                      <Badge tone={key.enabled ? 'success' : 'neutral'}>{key.enabled ? t(locale, 'clientKey.active') : t(locale, 'clientKey.disabled')}</Badge>
                    </Row>
                  </Box>
                  <IconButton size="xs" icon="delete" label={t(locale, 'clientKeys.revokeNamed', { id: key.id })} onPress={() => set(confirmTarget, `clientKey:${key.id}`)} />
                </Row>
                {read(confirmTarget) === `clientKey:${key.id}` ? (
                  <ConfirmDelete
                    confirmLabel={t(locale, 'clientKeys.revoke')}
                    message={t(locale, 'clientKeys.revokeConfirm', { name: key.name })}
                    onConfirm={() => {
                      set(confirmTarget, '')
                      void revokeClientKey(key.id)
                    }}
                    onCancel={() => set(confirmTarget, '')}
                  />
                ) : null}
                <Text muted size="xs" truncate>
                  {key.id}
                </Text>
                <Text muted size="xs">
                  {key.expiresAt ? t(locale, 'clientKeys.expires', { date: key.expiresAt }) : t(locale, 'clientKeys.noExpiry')}
                  {key.limits && Object.keys(key.limits).length ? t(locale, 'clientKeys.limitsSuffix', { limits: JSON.stringify(key.limits) }) : ''}
                </Text>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}

      {read(createdKey) ? (
        <Callout tone="accent" title={t(locale, 'clientKeys.copyNow')}>
          <Stack gap="xs">
            <Code block>{read(createdKey)}</Code>
            <Text muted size="xs">{t(locale, 'help.clientKeySecret')}</Text>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

function Logs() {
  const entries = read(logs)
  const shown = visibleLogs()
  const locale = currentLocale()
  const summary = logSummary(entries, locale)
  return (
    <Stack gap="md">
      <InfoBanner
        title={t(locale, 'logs.howToSearch')}
        open={read(logsInfoOpen) ?? false}
        onOpenChange={(open) => set(logsInfoOpen, open)}
      >
        <Stack gap="xs">
          <Text size="sm">
            {t(locale, 'help.logEachBody')}<Code>field=value</Code>{t(locale, 'help.logEachOr')}<Code>field:value</Code>{t(locale, 'help.logEachEnd')}
          </Text>
          <Stack gap="xs">
            <Code>provider=openai</Code>
            <Text muted size="xs">{t(locale, 'help.logExampleProvider')}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>route=fast status=4xx</Code>
            <Text muted size="xs">{t(locale, 'help.logTwoTerms')}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>provider=openai OR status=429</Code>
            <Text muted size="xs">{t(locale, 'help.logEither')}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>(provider=openai OR key=key-1) AND status=4xx</Code>
            <Text muted size="xs">{t(locale, 'logs.groupParens')}<Code>NOT error=</Code>{t(locale, 'logs.notErrorFinds')}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>latency&gt;2000 tokens&gt;10000</Code>
            <Text muted size="xs">{t(locale, 'logs.numericFields')}</Text>
          </Stack>
          <Text muted size="xs">
            {t(locale, 'help.logFieldsBody')}<Code>error="all keys exhausted"</Code>{t(locale, 'help.logFieldsEnd')}
          </Text>
        </Stack>
      </InfoBanner>

      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="sm" align="center">
            <Heading level={2}>{t(locale, 'logs.requestLog')}</Heading>
            {summary ? <Text muted size="xs" truncate>{summary}</Text> : null}
          </Row>
          <Row gap="xs" align="center">
            <IconButton size="xs" variant="ghost" icon="download" label={t(locale, 'logs.exportRequestLog')} tooltip={t(locale, 'tip.exportCsv')} disabled={!entries.length} onPress={exportLogsCsv} />
            <IconButton size="xs" variant="ghost" icon="delete" label={t(locale, 'logs.clearRequestLog')} tooltip={t(locale, 'tip.clear')} disabled={!entries.length} onPress={() => void clearLogs()} />
          </Row>
        </Row>
        <Row gap="xs" wrap align="center">
          <Button
            size="xs"
            variant={read(logErrorsOnly) ? 'solid' : 'outline'}
            tone={read(logErrorsOnly) ? 'accent' : 'neutral'}
            onPress={() => set(logErrorsOnly, !read(logErrorsOnly))}
          >
            {t(locale, 'logs.errorsOnly')}
          </Button>
          <Button
            size="xs"
            variant={read(logLive) ? 'solid' : 'outline'}
            tone={read(logLive) ? 'accent' : 'neutral'}
            onPress={() => toggleLogLive(!read(logLive))}
          >
            {t(locale, 'logs.live')}
          </Button>
          <Button
            size="xs"
            variant={read(config)?.persistLogs ? 'solid' : 'outline'}
            tone={read(config)?.persistLogs ? 'accent' : 'neutral'}
            onPress={() => void saveConfig((next) => { next.persistLogs = next.persistLogs !== true })}
          >
            {t(locale, 'logs.save')}
          </Button>
        </Row>
      </Stack>

      {entries.length ? (
        <Input
          label={t(locale, 'logs.searchPlaceholder')}
          labelHidden
          type="search"
          placeholder={t(locale, 'ph.searchLogs')}
          value={read(logSearch)}
          onChange={(value) => set(logSearch, value)}
        />
      ) : null}

      {entries.length === 0 ? (
        <EmptyState
          title={t(locale, 'logs.noRequestsYet')}
          description={t(locale, 'logs.noRequestsYetDesc')}
          icon="activity"
        />
      ) : shown.length === 0 ? (
        <EmptyState
          title={t(locale, 'logs.noMatchingRequests')}
          description={t(locale, 'help.logFields')}
          icon="search"
        >
          <Button variant="outline" onPress={() => {
            set(logSearch, '')
            set(logErrorsOnly, false)
          }}>
            {t(locale, 'common.reset')}
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="xs">
          {shown.map((entry, index) => (
            <LogRow key={`${entry.at}-${index}`} entry={entry} />
          ))}
        </Stack>
      )}
    </Stack>
  )
}

function Import() {
  const locale = currentLocale()
  const local = read(detectedLocal)
  const hasBoth = Boolean(local?.ccr && local?.omniroute)
  const hasAny = Boolean(local?.ccr || local?.omniroute)
  const isDetecting = read(detectingLocal)

  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="sm" wrap>
        <Button variant="outline" icon="download" onPress={() => void exportConfig()}>
          {t(locale, 'settings.exportConfig')}
        </Button>
        <Button variant="outline" icon="refresh" onPress={() => void checkLocalRouters()} disabled={isDetecting}>
          {isDetecting ? t(locale, 'import.detecting') : t(locale, 'import.detect')}
        </Button>
        <Button variant="outline" icon="refresh" onPress={() => void refreshModelsDevCatalog()}>
          {t(locale, 'settings.refreshCatalog')}
        </Button>
      </Row>

      <Row justify="between" align="center" wrap gap="sm">
        <Text size="sm">{t(locale, 'import.mergeCurrent')}</Text>
        <Switch
          label={t(locale, 'import.merge')}
          checked={read(importMerge)}
          onChange={(checked) => set(importMerge, checked)}
        />
      </Row>

      <Stack gap="sm">
        <Textarea
          label={t(locale, 'import.configJson')}
          placeholder={t(locale, 'ph.pasteConfig')}
          rows={6}
          value={read(importJsonText)}
          onChange={(value) => set(importJsonText, value)}
        />

        <Row gap="xs" wrap>
          <Button
            variant="solid"
            tone="accent"
            disabled={!read(importJsonText).trim()}
            onPress={() => void importJson()}
          >
            {t(locale, 'import.json')}
          </Button>
          <Button variant="ghost" disabled={!read(importJsonText)} onPress={() => set(importJsonText, '')}>
            {t(locale, 'tip.clear')}
          </Button>
        </Row>

        <Separator />

        <Row gap="xs" align="end">
          <Box grow>
            <Input
              label={t(locale, 'import.fromFilePath')}
              placeholder={t(locale, 'ph.pathToFile')}
              value={read(importPathText)}
              onChange={(value) => set(importPathText, value)}
            />
          </Box>
          <Button
            variant="outline"
            disabled={!read(importPathText).trim()}
            onPress={() => void importPath()}
          >
            {t(locale, 'import.loadFile')}
          </Button>
        </Row>
      </Stack>

      {hasAny && (
        <Card title={t(locale, 'import.detectedRouters')}>
          <Stack gap="sm">
            {hasBoth && (
              <Button variant="solid" tone="accent" onPress={() => void importLocal('both')}>
                Import both (CCR + OmniRoute)
              </Button>
            )}

            {local?.ccr && (
              <Row justify="between" align="center" wrap gap="xs">
                <Stack gap="xs">
                  <Text weight="medium">Claude Code Router</Text>
                  <Text size="xs" muted>
                    {local.ccr.providers ?? 0} providers · {local.ccr.keys ?? 0} keys · {local.ccr.profiles ?? 0} profiles
                  </Text>
                </Stack>
                <Button variant={hasBoth ? 'outline' : 'solid'} tone="accent" size="sm" onPress={() => void importLocal('ccr')}>
                  {t(locale, 'import.ccr')}
                </Button>
              </Row>
            )}

            {local?.omniroute && (
              <Row justify="between" align="center" wrap gap="xs">
                <Stack gap="xs">
                  <Text weight="medium">OmniRoute</Text>
                  <Text size="xs" muted>
                    {local.omniroute.connections ?? 0} connections · {local.omniroute.aliases ?? 0} aliases
                  </Text>
                </Stack>
                <Button variant={hasBoth ? 'outline' : 'solid'} tone="accent" size="sm" onPress={() => void importLocal('omni')}>
                  {t(locale, 'import.omniroute')}
                </Button>
              </Row>
            )}
          </Stack>
        </Card>
      )}
    </Stack>
  )
}

// ---------------------------------------------------------------------------
// Web chat mode inside the Add provider dialog — free web subscriptions.
// ---------------------------------------------------------------------------
const WEBCHAT_SERVICES = [
  { transport: 'deepseek-web' as const, name: 'DeepSeek Web', detail: 'chat.deepseek.com · V4 Flash / Expert · thinking & search', website: 'https://chat.deepseek.com/', logo: 'assets/deepseek-web.png' },
  { transport: 'qwen-web' as const, name: 'Qwen Web', detail: 'chat.qwen.ai · Qwen3.7 Max / Plus · thinking', website: 'https://chat.qwen.ai/', logo: 'assets/qwen-web.png' }
]
type WebChatStatus = { configured: boolean; secretKey: string; headersCaptured: boolean; session: { mode: string; port: number; startedAt: number } | null }

async function refreshWebchat() {
  const next: Record<string, WebChatStatus> = {}
  for (const service of WEBCHAT_SERVICES) {
    try {
      next[service.transport] = await plugin.request('router.webchat.auth.status', { provider: service.transport })
    } catch {
      // A missing/stale worker simply shows the service as not configured.
    }
  }
  set(webchatStatus, next)
}

async function withWebchatBusy(transport: string, key: string, fn: () => Promise<void>) {
  const token = `${transport}:${key}`
  if (read(webchatBusy)) return
  set(webchatBusy, token)
  set(error, null)
  flash(null)
  try {
    await fn()
    await refresh()
    await refreshWebchat()
  } catch (cause) {
    set(error, noticeKey('errors.webchatPasteFailed', { reason: (cause as Error).message }))
  } finally {
    set(webchatBusy, '')
  }
}

// Timers for the automatic "add provider → login → capture" flow. The user only
// has to sign in in the opened Chrome window; the panel polls until the browser
// session is available and the credentials are saved.
const webchatPollTimers = new Map<string, ReturnType<typeof setTimeout>>()
function stopWebchatPoll(transport: string) {
  const timer = webchatPollTimers.get(transport)
  if (timer) clearTimeout(timer)
  webchatPollTimers.delete(transport)
}

async function webchatAutoCapture(transport: 'deepseek-web' | 'qwen-web') {
  stopWebchatPoll(transport)
  const startedAt = Date.now()
  const tick = async () => {
    if (!read(webchatLogins)[transport]) return // cancelled / already captured
    if (Date.now() - startedAt > 180_000) {
      flash(noticeKey('flash.loginTimedOut'))
      stopWebchatPoll(transport)
      return
    }
    try {
      const result = await plugin.request('router.webchat.auth.capture', {
        provider: transport,
        silent: true,
        attempts: 1
      })
      if (result.ok) {
        // Keep the browser window open: the person may still be typing or
        // logging in. Mark the session captured so the UI offers "Done", and
        // keep polling so credentials/headers refresh as they finish.
        update(webchatLogins, (current) => current[transport]
          ? { ...current, [transport]: { ...current[transport], captured: true } }
          : current)
        flash(noticeKey('flash.credentialsCaptured', { token: result.summary?.token ?? 'OK' }))
        await refreshWebchat()
        // Do not return here — keep the poll alive to refresh the credentials.
      }
    } catch {
      // Transient failure (e.g. the browser is still starting); keep polling.
    }
    if (read(webchatLogins)[transport]) {
      webchatPollTimers.set(transport, setTimeout(() => void tick(), 2500))
    }
  }
  webchatPollTimers.set(transport, setTimeout(() => void tick(), 2500))
}

async function webchatSetup(transport: 'deepseek-web' | 'qwen-web') {
  await withWebchatBusy(transport, 'setup', async () => {
    // Do NOT add the provider yet: it is created by the worker only after the
    // credentials are captured AND verified with a real upstream request.
    try {
      const login = await plugin.request('router.webchat.auth.start', { provider: transport })
      update(webchatLogins, (current) => ({
        ...current,
        [transport]: { mode: login.mode, port: login.port, secretKey: login.secretKey }
      }))
      flash(noticeKey('flash.chromeReadyManual'))
      void webchatAutoCapture(transport)
    } catch (cause) {
      // No browser means no login session to attach to, so show the paste form
      // right away instead of pointing at a control that was never rendered.
      set(webchatPasteFor, transport)
      flash(noticeKey('flash.browserStartFailed', { reason: (cause as Error).message }))
    }
  })
}

async function webchatStart(transport: 'deepseek-web' | 'qwen-web') {
  await withWebchatBusy(transport, 'login', async () => {
    const result = await plugin.request('router.webchat.auth.start', { provider: transport })
    update(webchatLogins, (current) => ({
      ...current,
      [transport]: { mode: result.mode, port: result.port, secretKey: result.secretKey }
    }))
    flash(noticeKey('flash.chromeReadyAuto'))
    void webchatAutoCapture(transport)
  })
}

async function webchatCapture(transport: 'deepseek-web' | 'qwen-web') {
  await withWebchatBusy(transport, 'capture', async () => {
    stopWebchatPoll(transport)
    const result = await plugin.request('router.webchat.auth.capture', { provider: transport })
    update(webchatLogins, (current) => {
      const next = { ...current }
      delete next[transport]
      return next
    })
    flash(noticeKey('flash.credentialsSavedPair', { token: result.summary.token, cookie: result.summary.cookie }))
  })
}

async function webchatCancel(transport: 'deepseek-web' | 'qwen-web') {
  await withWebchatBusy(transport, 'cancel', async () => {
    stopWebchatPoll(transport)
    await plugin.request('router.webchat.auth.cancel', { provider: transport })
    update(webchatLogins, (current) => {
      const next = { ...current }
      delete next[transport]
      return next
    })
    flash(noticeKey('flash.webLoginCancelled'))
  })
}

// "Done" after an automatic capture: close the browser and keep the saved creds.
async function webchatDone(transport: 'deepseek-web' | 'qwen-web') {
  await withWebchatBusy(transport, 'done', async () => {
    stopWebchatPoll(transport)
    await plugin.request('router.webchat.auth.cancel', { provider: transport })
    update(webchatLogins, (current) => {
      const next = { ...current }
      delete next[transport]
      return next
    })
    flash(noticeKey('flash.browserClosed'))
    await refreshWebchat()
  })
}

async function webchatPaste(transport: 'deepseek-web' | 'qwen-web') {
  const json = read(webchatPasteText).trim()
  if (!json) { set(error, noticeKey('errors.pasteCredentialsJson')); return }
  await withWebchatBusy(transport, 'paste', async () => {
    stopWebchatPoll(transport)
    const result = await plugin.request('router.webchat.auth.paste', { provider: transport, json })
    set(webchatPasteFor, '')
    set(webchatPasteText, '')
    flash(noticeKey('flash.credentialsSaved', { token: result.summary.token }))
  })
}

function WebChatService({ service }: { service: typeof WEBCHAT_SERVICES[number] }) {
  const locale = currentLocale()
  const transport = service.transport
  const provider = read(providers).find((item) => item.transport === transport)
  const status = read(webchatStatus)[transport]
  const login = read(webchatLogins)[transport]
  const busy = read(webchatBusy)
  const isBusy = (key: string) => busy === `${transport}:${key}`
  const connected = Boolean(provider && status?.configured)
  const reconnecting = read(webchatReconnectFor) === transport

  return (
    <Box background="muted" radius="md" padding="sm">
      <Stack gap="xs" align="center">
        <Text weight="semibold">{service.name}</Text>
        <Image src={service.logo} alt="" size="sm" rounded />
        {provider ? (
          <Badge tone={status?.configured ? 'success' : 'warning'}>
            {status?.configured ? t(locale, 'webchat.connected') : t(locale, 'webchat.notSignedIn')}
          </Badge>
        ) : null}
        {provider && status?.configured && status.headersCaptured === false ? (
          <Text size="xs" muted>{t(locale, 'help.webchatAntiBot')}</Text>
        ) : null}
        {!provider && !login ? (
          <Button
            size="xs"
            variant="solid"
            tone="accent"
            disabled={Boolean(busy)}
            onPress={() => void webchatSetup(transport)}
          >
            {isBusy('setup') ? t(locale, 'webchat.opening') : t(locale, 'webchat.addAsProvider')}
          </Button>
        ) : null}

        {(provider || login || read(webchatPasteFor) === transport) ? (
          <>
            {login ? (
              <Callout tone={login.captured ? 'success' : 'accent'} title={login.captured ? t(locale, 'webchat.connected') : t(locale, 'webchat.loginInProgress')}>
                <Stack gap="xs">
                  <Text size="sm">
                    {login.captured
                      ? t(locale, 'webchat.capturedLong')
                      : t(locale, login.mode === 'attach' ? 'webchat.chromeAttached' : 'webchat.chromeOpened', { port: login.port, website: service.website })}
                  </Text>
                  <Row gap="xs" wrap>
                    {login.captured ? (
                      <Button size="xs" variant="solid" tone="accent" disabled={Boolean(busy)} onPress={() => void webchatDone(transport)}>
                        {isBusy('done') ? t(locale, 'webchat.closing') : t(locale, 'common.done')}
                      </Button>
                    ) : (
                      <>
                        <Button size="xs" variant="solid" tone="accent" disabled={Boolean(busy)} onPress={() => void webchatCapture(transport)}>
                          {isBusy('capture') ? t(locale, 'webchat.capturing') : t(locale, 'webchat.capture')}
                        </Button>
                        <Button size="xs" variant="ghost" disabled={Boolean(busy)} onPress={() => void webchatCancel(transport)}>
                          {t(locale, 'webchat.cancelLogin')}
                        </Button>
                      </>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={Boolean(busy)}
                      onPress={() => set(webchatPasteFor, read(webchatPasteFor) === transport ? '' : transport)}
                    >
                      {read(webchatPasteFor) === transport ? t(locale, 'webchat.hidePaste') : t(locale, 'webchat.pasteAuth')}
                    </Button>
                  </Row>
                </Stack>
              </Callout>
            ) : connected && !reconnecting ? (
              <Button
                size="xs"
                variant="outline"
                disabled={Boolean(busy)}
                onPress={() => set(webchatReconnectFor, transport)}
              >
                {t(locale, 'webchat.reconnect')}
              </Button>
            ) : connected && reconnecting ? (
              <Callout tone="accent" title={t(locale, 'webchat.reconnectAccount')}>
                <Stack gap="xs">
                  <Text size="sm">
                    Choose how to reconnect {service.name}. The current credentials stay saved until new ones are verified.
                  </Text>
                  <Row gap="xs" wrap>
                    <Button size="xs" variant="solid" tone="accent" disabled={Boolean(busy)} onPress={() => {
                      set(webchatReconnectFor, '')
                      void webchatStart(transport)
                    }}>
                      {t(locale, 'webchat.webLogin')}
                    </Button>
                    <Button size="xs" variant="outline" disabled={Boolean(busy)} onPress={() => {
                      set(webchatReconnectFor, '')
                      set(webchatPasteFor, transport)
                    }}>
                      {t(locale, 'webchat.pasteAuth')}
                    </Button>
                    <Button size="xs" variant="ghost" onPress={() => set(webchatReconnectFor, '')}>
                      {t(locale, 'common.cancel')}
                    </Button>
                  </Row>
                </Stack>
              </Callout>
            ) : (
              <Row gap="xs" wrap>
                <Button size="xs" variant="outline" disabled={Boolean(busy)} onPress={() => void webchatStart(transport)}>
                  {isBusy('login') ? t(locale, 'webchat.openingChrome') : t(locale, 'webchat.webLogin')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={Boolean(busy)}
                  onPress={() => set(webchatPasteFor, read(webchatPasteFor) === transport ? '' : transport)}
                >
                  {read(webchatPasteFor) === transport ? t(locale, 'webchat.hidePaste') : t(locale, 'webchat.pasteAuth')}
                </Button>
              </Row>
            )}

            {read(webchatPasteFor) === transport ? (
              <Stack gap="xs">
                <Textarea
                  label={t(locale, 'webchat.credentialsJson')}
                  placeholder={'{"token":"...","cookie":"..."}'}
                  rows={4}
                  value={read(webchatPasteText)}
                  onChange={(value) => set(webchatPasteText, value)}
                />
                <Row gap="xs" wrap>
                  <Button
                    size="xs"
                    variant="solid"
                    tone="accent"
                    disabled={Boolean(busy) || !read(webchatPasteText).trim()}
                    onPress={() => void webchatPaste(transport)}
                  >
                    {isBusy('paste') ? t(locale, 'common.saving') : t(locale, 'webchat.saveCredentials')}
                  </Button>
                  <Button size="xs" variant="ghost" onPress={() => set(webchatPasteFor, '')}>{t(locale, 'common.cancel')}</Button>
                </Row>
              </Stack>
            ) : null}
          </>
        ) : null}
      </Stack>
    </Box>
  )
}

function WebChat() {
  const locale = currentLocale()
  const connected = WEBCHAT_SERVICES.filter((service) => read(webchatStatus)[service.transport]?.configured).length
  return (
    <Stack gap="sm">
      <Callout tone="neutral" title={t(locale, 'webchat.freeWebSubs')}>
        <Text size="sm">
          {t(locale, 'help.webchatIntro')}
        </Text>
      </Callout>
      <Text size="xs" muted>{connected} of {WEBCHAT_SERVICES.length} connected</Text>
      <Grid columns={2} gap="sm">
        {WEBCHAT_SERVICES.map((service) => <WebChatService key={service.transport} service={service} />)}
      </Grid>
      {/* Status and messages are shown once by StatusBanner — don't duplicate here. */}
    </Stack>
  )
}

function Section() {
  if (!read(loaded)) return <Loading />
  const active = read(tab)
  if (active === 'providers') return <Providers />
  if (active === 'routing') return <Routing />
  if (active === 'profiles') return <Profiles />
  if (active === 'usage') return <Usage />
  if (active === 'logs') return <Logs />
  if (active === 'settings') return <Settings />
  return <Overview />
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------
export default function Panel() {
  if (pageOpen()) return <Section />
  return (
    <Stack gap="md">
      <StatusBanner />
      <Navigation />
      <Section />
    </Stack>
  )
}
