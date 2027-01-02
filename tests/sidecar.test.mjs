// Pure-Node tests for the LLM Router gateway core (no Orca needed).
// Run: node --test tests/
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { connect as netConnect } from 'node:net'
import { randomBytes } from 'node:crypto'
import { gzipSync } from 'node:zlib'

// Activating the worker publishes the global Codex block, the OpenCode
// provider and the per-agent configs, and deactivating it restores them. Those
// paths come from HOME/TMPDIR (captured when worker/main.mjs and
// worker/agent-config.mjs load), so redirect them before the import or a test
// that activates with `enabled: false` rewrites the developer's own
// ~/.codex/config.toml and empties the real agent-config backups.
const sandbox = mkdtempSync(join(tmpdir(), 'orca-sidecar-'))
const sandboxEnv = ['HOME', 'XDG_CONFIG_HOME', 'TMPDIR', 'CODEX_HOME'].map((key) => [key, process.env[key]])
process.env.HOME = sandbox
process.env.XDG_CONFIG_HOME = join(sandbox, 'xdg')
process.env.TMPDIR = join(sandbox, 'tmp')
process.env.CODEX_HOME = join(sandbox, 'codex')
mkdirSync(process.env.TMPDIR, { recursive: true })

const {
  applyCodexGlobal,
  buildCodexManagedConfig,
  packModelsDevCatalog,
  unpackModelsDevCatalog,
  planCodexModel,
  upgradeCompactCatalog,
  registerPanel,
  injectCodexProvider,
  modelsDevCandidates,
  modelsDevIndex,
  modelsDevLimits,
  modelsDevLimitsById,
  modelsDevLimitsForProvider,
  modelsDevName,
  modelsDevNameForProvider,
  modelsDevProtocolsForProvider,
  modelsDevRouteForProvider,
  extractModelName,
  fetchModels,
  restoreCodexGlobal,
  usageMayClearMark,
  usageShowsHeadroom,
  webchatSecretKey,
  deactivate,
  default: activate
} = await import('../worker/main.mjs')
import {
  DEFAULT_CONFIG,
  MODELS_DEV_URL_ALIASES,
  PRESET_OVERRIDES,
  UNSUPPORTED_PRESET_IDS,
  presetSupported,
  CUSTOM_PROVIDER_TEMPLATES,
  allPresets,
  presetFor,
  capabilitiesFromNpm,
  anthropicToOpenAI,
  applyPresetUrls,
  buildAgentLaunchEnv,
  buildOpenCodeConfig,
  buildCodexModelCatalog,
  extractModelLimits,
  resolveModelLimits,
  resolveSelectorLimits,
  mergeOpenCodeConfig,
  convertLegacyConfig,
  convertClaudeCodeRouterConfig,
  convertOmniRouteConfig,
  decryptOmniRouteCredential,
  mergeRouterConfigs,
  detectAndConvertConfig,
  createSidecar,
  deriveAffinityKey,
  requestSessionId,
  isOpenCodeUpstream,
  fetchProviderUsage,
  probeProviderUsage,
  resolveUsageFetch,
  routerModelState,
  routerModelEntriesView,
  normalizeModelOrder,
  safeCaptureBody,
  dayKey,
  geminiResponseToOpenAI,
  identifyAgent,
  joinUpstreamUrl,
  normalizeBaseUrlInput,
  normalizeProvider,
  presetPath,
  matchRoute,
  normalizeConfig,
  resolveModelName,
  catalogModelsForPreset,
  catalogModelProtocols,
  catalogModelApis,
  catalogModeName,
  normalizeResponsesCustomTools,
  openAIResponseToResponses,
  openAIResponseToAnthropic,
  openAIToAnthropic,
  openAIToGemini,
  buildResponsesSse,
  providerFromPreset,
  LEGACY_PRESET_IDS,
  resolvePresetBaseUrl,
  resolvePresetEndpoints,
  presetRoutable,
  resolvePresetDefaultModels,
  resolvedPreset,
  resolveAgentProfile,
  resolveChain,
  buildChainFromFallback,
  responsesToOpenAI,
  openAIToResponses,
  stripPresetUrls,
  webchatCatalog
} from '../worker/sidecar.mjs'
import { createAnthropicSseTranslator } from '../worker/anthropic-stream.mjs'
import {
  classifyKeyFailure,
  createSchedulerState,
  looksLikeCredentialRejection,
  normalizeCircuitBreaker,
  normalizeProviderHealth,
  normalizeScheduler,
  rankProviderTargets,
  resetHeaderMs,
  retryAfterMs,
  selectScheduledKey
} from '../worker/scheduler.mjs'
import {
  compressChatBody,
  normalizeCompression,
  normalizeContextRelay,
  relayChatBody
} from '../worker/transforms.mjs'
import { currentRequestContext } from '../worker/request-context.mjs'
import {
  canonicalCacheKey,
  cosineSimilarity,
  normalizeResponseCache,
  semanticParamsKey,
  shouldCacheRequest
} from '../worker/cache.mjs'
import { createPriceCatalog, priceEntriesFromModelsDev } from '../worker/pricing.mjs'

test.after(() => {
  for (const [key, value] of sandboxEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(sandbox, { recursive: true, force: true })
})

// activate() kicks off a models.dev refresh in the background. Tests must not
// reach the network (and a slow real fetch would leak into later tests), so
// answer the catalog URL locally; everything else keeps the real fetch.
const originalGlobalFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input?.url ?? String(input)
  if (url.includes('models.dev')) {
    return Promise.resolve(new Response(JSON.stringify({
      openai: { api: 'https://api.openai.com/v1', models: { 'gpt-4o': {} } }
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
  }
  return originalGlobalFetch(input, init)
}

const anthropicProvider = {
  name: 'anthropic',
  type: 'preset',
  preset: 'anthropic',
  baseUrl: 'https://api.anthropic.com/v1',
  protocols: ['anthropic'],
  models: [{ id: 'claude-sonnet-4-20250514', description: 'Strong coding model' }],
  keys: []
}

const openaiProvider = {
  name: 'openai',
  type: 'preset',
  preset: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  protocols: ['openai', 'responses'],
  models: [{ id: 'gpt-4o' }],
  keys: []
}

const deepseekProvider = {
  name: 'deepseek',
  type: 'preset',
  preset: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  protocols: ['openai'],
  models: [{ id: 'deepseek-chat' }],
  keys: []
}

function testConfig(overrides = {}) {
  return normalizeConfig({
    version: 3,
    providers: [anthropicProvider, deepseekProvider, openaiProvider],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles,
    ...overrides
  })
}

test('joinUpstreamUrl strips a duplicate /v1', () => {
  assert.equal(joinUpstreamUrl('https://api.openai.com/v1/', '/v1/chat/completions'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(joinUpstreamUrl('https://api.anthropic.com', '/v1/messages'), 'https://api.anthropic.com/v1/messages')
})

test('presetPath drops the version a models.dev base URL already carries', () => {
  assert.equal(presetPath('/v1/chat/completions'), '/chat/completions')
  assert.equal(presetPath('/v1/messages'), '/messages')
  assert.equal(presetPath('/v1beta/models/gemini:generateContent'), '/models/gemini:generateContent')
  assert.equal(presetPath('/health'), '/health')
})

test('a preset base URL is an SDK base: the endpoint path is version-less', async () => {
  const seen = []
  const presetProvider = (name, preset, baseUrl) => ({
    name,
    type: 'preset',
    preset,
    baseUrl,
    endpoints: [{ baseUrl, protocols: ['openai'] }],
    protocols: ['openai'],
    models: [{ id: 'm' }],
    keys: [{ id: 'k1', secretKey: `${name}-key`, enabled: true }]
  })
  const config = testConfig({
    providers: [
      presetProvider('zhipuai', 'zhipuai', 'https://open.bigmodel.cn/api/paas/v4'),
      presetProvider('copilot', 'github-copilot', 'https://api.githubcopilot.com'),
      {
        name: 'custom',
        type: 'custom',
        baseUrl: 'https://api.custom.test',
        protocols: ['openai'],
        models: [{ id: 'm' }],
        keys: [{ id: 'k1', secretKey: 'custom-key', enabled: true }]
      }
    ]
  })
  const reply = () => new Response(JSON.stringify({
    id: 'r', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 }
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  await withSidecar(config, async (url) => {
    seen.push(url)
    return reply()
  }, async (base) => {
    for (const model of ['zhipuai/m', 'copilot/m', 'custom/m']) {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal(res.status, 200)
    }
    assert.deepEqual(seen, [
      'https://open.bigmodel.cn/api/paas/v4/chat/completions',
      'https://api.githubcopilot.com/chat/completions',
      // A custom provider keeps the old join rule: an unversioned base gets /v1.
      'https://api.custom.test/v1/chat/completions'
    ])
  }, { 'zhipuai-key': 'sk-z', 'copilot-key': 'sk-c', 'custom-key': 'sk-x' })
})

test('normalizeBaseUrlInput recovers a base URL from a pasted chat endpoint', () => {
  assert.equal(
    normalizeBaseUrlInput('https://api.numes.ai/api/v1/chat/completions'),
    'https://api.numes.ai/api/v1'
  )
  assert.equal(normalizeBaseUrlInput('https://api.openai.com/v1/'), 'https://api.openai.com/v1')
  assert.equal(normalizeBaseUrlInput('https://api.anthropic.com/v1/messages'), 'https://api.anthropic.com/v1')
  assert.equal(normalizeBaseUrlInput(' https://api.numes.ai/api/v1/chat/completions/ '), 'https://api.numes.ai/api/v1')
})

test('normalizeProvider rewrites endpoint paths pasted into base URLs', () => {
  const provider = normalizeProvider({
    name: 'numes',
    baseUrl: 'https://api.numes.ai/api/v1/chat/completions',
    protocols: ['openai'],
    models: [],
    keys: []
  })
  assert.equal(provider.baseUrl, 'https://api.numes.ai/api/v1')
  assert.deepEqual(provider.endpoints, [{ baseUrl: 'https://api.numes.ai/api/v1', protocols: ['openai'] }])
  // The recovered base URL produces the documented /api/v1/models endpoint.
  assert.equal(
    joinUpstreamUrl(provider.baseUrl, '/v1/models'),
    'https://api.numes.ai/api/v1/models'
  )
})

test('matchRoute: wildcard, prefix and exact (legacy helper)', () => {
  assert.equal(matchRoute('*', 'anything'), true)
  assert.equal(matchRoute('anthropic/*', 'anthropic/claude-x'), true)
  assert.equal(matchRoute('other/y', 'other/y'), true)
  assert.equal(matchRoute('prefix:claude', 'claude-3'), true)
  assert.equal(matchRoute('gpt-4o', 'gpt-4'), false)
})

test('resolveChain: provider prefix, aliases and default', () => {
  const config = testConfig({ aliases: { claude: 'anthropic/claude-sonnet-4-20250514' } })
  assert.deepEqual(resolveChain(config, 'deepseek/deepseek-chat').map((item) => item.provider.name), ['deepseek'])
  assert.deepEqual(resolveChain(config, 'claude').map((item) => item.provider.name), ['anthropic'])
  assert.deepEqual(resolveChain(config, 'gpt-4o').map((item) => item.provider.name), ['openai'])
})

test('routes expand to their ordered provider/model targets', () => {
  const config = testConfig({
    routes: [{
      name: 'fast',
      targets: [
        { provider: 'anthropic', model: 'claude-sonnet-4-20250514' },
        { provider: 'openai', model: 'gpt-4o' }
      ],
      strategy: 'fastest'
    }]
  })
  assert.deepEqual(
    resolveChain(config, 'fast').map((item) => `${item.provider.name}/${item.model}`),
    ['anthropic/claude-sonnet-4-20250514', 'openai/gpt-4o']
  )
})

test('a legacy modelGroups config still normalizes into routes', () => {
  const config = testConfig({
    version: 2,
    modelGroups: [{
      name: 'fast',
      targets: [{ provider: 'anthropic', model: 'claude-sonnet-4-20250514' }],
      strategy: 'ordered'
    }]
  })
  assert.equal(config.routes.length, 1, 'the old field is read once')
  assert.equal(config.routes[0].name, 'fast')
  assert.equal('modelGroups' in config, false, 'saved configs use the routes field')
})

test('legacy aliases still resolve and become ordered one-target routes', () => {
  const config = testConfig({ aliases: { claude: 'anthropic/claude-sonnet-4-20250514' } })
  assert.deepEqual(resolveChain(config, 'claude').map((item) => item.provider.name), ['anthropic'])
  const route = normalizeConfig(config).routes.find((entry) => entry.name === 'claude')
  assert.equal(route.strategy, 'ordered', 'an upgraded alias keeps its single-target order')
  assert.deepEqual(route.targets, [{ provider: 'anthropic', model: 'claude-sonnet-4-20250514' }])
})

test('a policy fallback route expands after the primary and a raw target also expands', () => {
  const config = testConfig({
    routes: [{
      name: 'backup',
      targets: [
        { provider: 'openai', model: 'gpt-4o' },
        { provider: 'deepseek', model: 'deepseek-chat' }
      ],
      strategy: 'ordered'
    }]
  })
  assert.deepEqual(
    buildChainFromFallback(config, 'anthropic/claude-sonnet-4-20250514', { mode: 'provider-chain', models: ['backup'] })
      .map((item) => `${item.provider.name}/${item.model}`),
    [
      'anthropic/claude-sonnet-4-20250514',
      'openai/gpt-4o',
      'deepseek/deepseek-chat'
    ]
  )
  // A policy fallback can name a route or a raw provider/model target. A raw
  // target is resolved directly and appended after the primary.
  assert.deepEqual(
    buildChainFromFallback(config, 'anthropic/claude-sonnet-4-20250514', { mode: 'provider-chain', models: ['openai/gpt-4o'] })
      .map((item) => `${item.provider.name}/${item.model}`),
    ['anthropic/claude-sonnet-4-20250514', 'openai/gpt-4o']
  )
})

test('a route target with no model reuses the primary model on that provider', () => {
  const config = testConfig({
    routes: [{ name: 'backup', targets: [{ provider: 'openai', model: '' }], strategy: 'ordered' }]
  })
  assert.deepEqual(
    buildChainFromFallback(config, 'anthropic/claude-sonnet-4-20250514', { mode: 'provider-chain', models: ['backup'] })
      .map((item) => `${item.provider.name}/${item.model}`),
    ['anthropic/claude-sonnet-4-20250514', 'openai/claude-sonnet-4-20250514'],
    'the same model name is tried on the other provider'
  )
})

test('a legacy global fallback chain is migrated to an opt-in route and stops applying', () => {
  const config = testConfig({ defaultFallback: { mode: 'provider-chain', models: ['deepseek/deepseek-chat'], retryCount: 0 } })
  assert.deepEqual(
    resolveChain(config, 'anthropic/claude-sonnet-4-20250514').map((item) => `${item.provider.name}/${item.model}`),
    ['anthropic/claude-sonnet-4-20250514'],
    'the global chain no longer adds a target to a raw provider/model request'
  )
  const route = config.routes.find((entry) => entry.name === 'default-failover')
  assert.ok(route, 'the chain is preserved as a route')
  assert.deepEqual(route.targets, [{ provider: 'deepseek', model: 'deepseek-chat' }])
  assert.equal(config.migration.at(-1).kind, 'global-chain')
  assert.equal(config.migration.at(-1).to, 'default-failover')
})

test('a legacy rule fallback chain is migrated into an ordered backup route', () => {
  const config = testConfig({
    version: 2,
    routes: [{
      name: 'claude default',
      condition: { source: 'request.body', field: 'model', operator: 'starts-with', value: 'claude-' },
      fallback: { mode: 'provider-chain', models: ['openai/gpt-4o', 'deepseek/deepseek-chat'], retryCount: 1 }
    }]
  })
  const policy = config.policies[0]
  assert.deepEqual(policy.fallback.models, ['claude-default-backups'], 'the policy now points at a route')
  const route = config.routes.find((entry) => entry.name === 'claude-default-backups')
  assert.ok(route)
  assert.deepEqual(route.targets, [
    { provider: 'openai', model: 'gpt-4o' },
    { provider: 'deepseek', model: 'deepseek-chat' }
  ])
  assert.equal(route.strategy, 'ordered')
  assert.equal(route.retries, 1)
  assert.equal(config.migration.at(-1).kind, 'rule-chain')
  // Re-normalizing the migrated config must not create a second route.
  const again = normalizeConfig(config)
  assert.equal(again.routes.filter((entry) => entry.name === 'claude-default-backups').length, 1)
  assert.equal(again.migration.filter((entry) => entry.kind === 'rule-chain').length, 1)
})

test('a provider/model request migrates and normalizes a lowercase provider prefix', () => {
  const config = testConfig({
    routes: [{ name: 'mixed', targets: [{ provider: 'Anthropic', model: '' }], strategy: 'ordered' }]
  })
  assert.deepEqual(config.routes[0].targets, [{ provider: 'anthropic', model: '' }])
})

test('responsesToOpenAI forwards reasoning effort and function tools', () => {
  const translated = responsesToOpenAI({
    model: 'm',
    input: 'read a file',
    reasoning: { effort: 'low' },
    tools: [{ type: 'function', name: 'shell', description: 'run', parameters: { type: 'object' } }]
  })
  assert.equal(translated.reasoning_effort, 'low')
  assert.equal(translated.messages[0].content, 'read a file')
  assert.deepEqual(translated.tools, [{
    type: 'function',
    function: { name: 'shell', description: 'run', parameters: { type: 'object' } }
  }])
})

test('responsesToOpenAI maps Codex custom tools and custom tool history', () => {
  const translated = responsesToOpenAI({
    model: 'm',
    input: [
      { type: 'custom_tool_call', call_id: 'call-1', name: 'apply_patch', input: '*** Begin Patch\n' },
      { type: 'custom_tool_call_output', call_id: 'call-1', output: 'done' }
    ],
    tools: [{ type: 'custom', name: 'apply_patch', description: 'edit files' }]
  })
  assert.equal(translated.tools[0].function.name, 'apply_patch')
  assert.deepEqual(translated.tools[0].function.parameters.required, ['input'])
  assert.deepEqual(translated.messages[0].tool_calls[0].function, {
    name: 'apply_patch',
    arguments: JSON.stringify({ input: '*** Begin Patch\n' })
  })
  assert.deepEqual(translated.messages[1], {
    role: 'tool',
    tool_call_id: 'call-1',
    content: 'done'
  })
})

test('openAIToResponses maps chat messages, tools and reasoning to the Responses shape', () => {
  const translated = openAIToResponses({
    model: 'm',
    messages: [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'read a file' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'shell', arguments: '{"cmd":"ls"}' } }] },
      { role: 'tool', tool_call_id: 'call-1', content: 'ok' }
    ],
    tools: [{ type: 'function', function: { name: 'shell', description: 'run', parameters: { type: 'object' } } }],
    tool_choice: 'auto',
    max_tokens: 512,
    temperature: 0.2,
    reasoning_effort: 'low'
  })
  assert.equal(translated.instructions, 'be brief')
  assert.equal(translated.input[0].content[0].text, 'read a file')
  assert.deepEqual(translated.input[1], { type: 'function_call', call_id: 'call-1', name: 'shell', arguments: '{"cmd":"ls"}' })
  assert.deepEqual(translated.input[2], { type: 'function_call_output', call_id: 'call-1', output: 'ok' })
  assert.deepEqual(translated.tools, [{ type: 'function', name: 'shell', description: 'run', parameters: { type: 'object' } }])
  assert.equal(translated.tool_choice, 'auto')
  assert.equal(translated.max_output_tokens, 512)
  assert.equal(translated.reasoning.effort, 'low')
  assert.equal(translated.messages, undefined, 'chat-shaped fields must not leak into the Responses body')
})

test('openAIResponseToResponses restores a custom apply_patch call', () => {
  const response = openAIResponseToResponses({
    id: 'chatcmpl-1',
    choices: [{
      message: {
        tool_calls: [{
          id: 'call-2',
          type: 'function',
          function: {
            name: 'apply_patch',
            arguments: JSON.stringify({ input: '*** Begin Patch\n*** End Patch\n' })
          }
        }]
      }
    }]
  }, 'pgs/deepseek-v4.1-flash')
  assert.equal(response.output[0].type, 'custom_tool_call')
  assert.equal(response.output[0].name, 'apply_patch')
  assert.equal(response.output[0].input, '*** Begin Patch\n*** End Patch\n')
  const sse = buildResponsesSse(response)
  assert.match(sse, /event: response\.custom_tool_call_input\.done/)
  assert.match(sse, /"type":"custom_tool_call"/)
})

test('anthropic <-> openai translation keeps text and tools', () => {
  const anthropic = {
    model: 'm',
    max_tokens: 8,
    system: 'be brief',
    messages: [
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 't1', name: 'read', input: { file: 'a.ts' } }
        ]
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'done' }, { type: 'text', text: 'go' }] }
    ],
    tools: [{ name: 'read', description: 'r', input_schema: { type: 'object' } }]
  }
  const openai = anthropicToOpenAI(anthropic)
  assert.equal(openai.messages[0].role, 'system')
  assert.equal(openai.messages.find((m) => m.role === 'tool')?.tool_call_id, 't1')
  assert.equal(openai.tools[0].function.name, 'read')

  const back = openAIToAnthropic(openai)
  assert.equal(back.system, 'be brief')
  assert.ok(back.messages.length >= 3)
  assert.equal(back.tools?.[0]?.name, 'read')

  const reply = openAIResponseToAnthropic(
    { id: 'r1', model: 'm', choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 't1', function: { name: 'read', arguments: '{"file":"a.ts"}' } }] } }], usage: { prompt_tokens: 2, completion_tokens: 1 } },
    'm'
  )
  assert.equal(reply.content[0].type, 'tool_use')
  assert.equal(reply.usage.input_tokens, 2)
})

test('normalizeConfig migrates legacy upstreams/routes', () => {
  const normalized = normalizeConfig({
    token: 'orca-router',
    upstreams: [{ name: 'acme', baseUrl: 'https://api.example.com/v1', protocols: ['openai'], keys: [{ id: 'k1', secretKey: 'acme-key' }] }],
    routes: [{ match: 'acme/*', upstream: 'acme', fallback: [] }],
    defaultUpstream: 'acme'
  })
  assert.equal(normalized.providers[0].name, 'acme')
  assert.equal(normalized.policies[0].condition.value, 'acme/')
})

test('a provider has its own switch, separate from its key pool', () => {
  const normalized = normalizeConfig({
    version: 5,
    providers: [
      {
        name: 'keyed',
        baseUrl: 'https://api.example.com/v1',
        enabled: false,
        keys: [
          { id: 'on', secretKey: 'keyed-on', enabled: true },
          { id: 'off', secretKey: 'keyed-off', enabled: false }
        ]
      },
      {
        name: 'all-off',
        baseUrl: 'https://api.example.com/v1',
        enabled: true,
        keys: [{ id: 'off', secretKey: 'all-off-key', enabled: false }]
      },
      { name: 'keyless', baseUrl: 'https://api.example.com/v1', enabled: false }
    ],
    routes: []
  })
  const byName = Object.fromEntries(normalized.providers.map((provider) => [provider.name, provider]))
  assert.equal(byName.keyed.enabled, false, 'the provider switch is not overridden by an enabled key')
  assert.equal(byName['all-off'].enabled, true, 'turning keys off leaves the provider switch alone')
  assert.equal(byName.keyless.enabled, false)
})

test('a switched-off provider is skipped by routes and selectors', () => {
  const config = testConfig({
    providers: [anthropicProvider, { ...openaiProvider, enabled: false }, deepseekProvider],
    routes: [{
      name: 'combo',
      targets: [
        { provider: 'openai', model: 'gpt-4o' },
        { provider: 'deepseek', model: 'deepseek-chat' }
      ],
      strategy: 'ordered',
      enabled: true
    }]
  })
  assert.deepEqual(resolveChain(config, 'gpt-4o'), [], 'a bare model owned only by a switched-off provider resolves to nothing')
  assert.deepEqual(resolveChain(config, 'openai/gpt-4o'), [], 'a raw provider/model selector does not reach a switched-off provider')
  assert.deepEqual(
    resolveChain(config, 'combo').map((item) => `${item.provider.name}/${item.model}`),
    ['deepseek/deepseek-chat'],
    'a route skips the switched-off target and keeps the rest of its chain'
  )
  const allKeysOff = testConfig({
    providers: [{ ...deepseekProvider, keys: [{ id: 'k', secretKey: 'secret', enabled: false }] }],
    routes: []
  })
  assert.deepEqual(
    resolveChain(allKeysOff, 'deepseek/deepseek-chat'),
    [],
    'turning every key off still takes the provider out of routing'
  )
})

test('the preset list is the models.dev catalog plus the local overrides', () => {
  const catalog = {
    openai: { name: 'OpenAI', models: { 'gpt-4o': {} } },
    anthropic: { name: 'Anthropic', api: 'https://api.anthropic.com', npm: '@ai-sdk/anthropic', models: {} },
    deepseek: { name: 'DeepSeek', api: 'https://api.deepseek.com', npm: '@ai-sdk/openai-compatible', models: { 'deepseek-chat': {} } },
    'tiny-provider': { name: 'Tiny', api: 'https://tiny.example/v1', npm: '@ai-sdk/openai-compatible', models: {} }
  }
  const presets = allPresets(catalog)
  const ids = new Set(presets.map((preset) => preset.id))
  for (const id of ['openai', 'anthropic', 'deepseek', 'tiny-provider', 'opencode-go', 'deepseek-web']) {
    assert.ok(ids.has(id), `missing preset ${id}`)
  }
  // A catalog provider becomes a preset: name, api and protocols (from npm).
  const tiny = presetFor('tiny-provider', catalog)
  assert.equal(tiny.name, 'Tiny')
  assert.equal(tiny.baseUrl, 'https://tiny.example/v1')
  assert.deepEqual(tiny.capabilities, ['openai_chat_completions'])
  assert.deepEqual(presetFor('anthropic', catalog).capabilities, ['anthropic_messages'])
  // A provider whose catalog row has no `api` falls back to its local URL.
  assert.equal(presetFor('openai', catalog).baseUrl, 'https://api.openai.com/v1')
  // The catalog's own models are the suggested models.
  assert.deepEqual(resolvePresetDefaultModels(presetFor('openai', catalog), catalog), ['gpt-4o'])
  // Overrides add what models.dev cannot: the usage scrapers.
  assert.ok(presetFor('openrouter', catalog).usage)
  assert.deepEqual(resolvePresetDefaultModels(presetFor('deepseek', catalog), catalog), ['deepseek-chat'])
  // Old, non-models.dev preset ids are not fabricated.
  for (const id of ['gemini', 'bailian', 'siliconflow', 'moonshot']) assert.equal(presetFor(id, catalog), null)
  // Without a catalog only the local overrides remain (web-chat, fallback URLs).
  assert.deepEqual(allPresets({}).map((preset) => preset.id).sort(), PRESET_OVERRIDES.map((preset) => preset.id).sort())
})

test('special-auth presets stay in the catalog but out of the picker', () => {
  const catalog = {
    azure: { name: 'Azure', npm: '@ai-sdk/azure', models: { 'gpt-5': { name: 'GPT-5' } } },
    'github-copilot': { name: 'GitHub Copilot', api: 'https://api.githubcopilot.com', npm: '@ai-sdk/openai-compatible', models: { 'gpt-5': { name: 'GPT-5' } } },
    'cloudflare-workers-ai': {
      name: 'Cloudflare Workers AI',
      api: 'https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/ai/v1',
      npm: '@ai-sdk/openai-compatible',
      models: { '@cf/meta/llama': { name: 'Llama' } }
    }
  }
  for (const id of ['azure', 'github-copilot']) {
    const preset = presetFor(id, catalog)
    assert.ok(preset, `${id} stays in allPresets`)
    assert.equal(presetSupported(preset), false, `${id} is explicitly unsupported`)
  }
  assert.ok(UNSUPPORTED_PRESET_IDS.includes('amazon-bedrock'))
  assert.ok(UNSUPPORTED_PRESET_IDS.includes('gitlab'))
  assert.ok(UNSUPPORTED_PRESET_IDS.includes('sap-ai-core'))
  // A placeholder-only preset is still routable=false and not shown; a normal
  // provider remains supported.
  assert.equal(presetRoutable(presetFor('cloudflare-workers-ai', catalog), catalog), false)
  assert.equal(presetSupported(presetFor('cloudflare-workers-ai', catalog)), true)
  assert.equal(presetSupported(presetFor('openai', catalog)), true)
})

test('a preset with no address is not routable and stays out of the picker', () => {
  const catalog = {
    'sap-ai-core': { name: 'SAP AI Core', npm: 'sap-ai-provider', models: { command: {} } },
    groq: { name: 'Groq', npm: '@ai-sdk/groq', models: { 'llama-3.3-70b': {} } },
    xai: { name: 'xAI', npm: '@ai-sdk/xai', models: {} },
    deepseek: { name: 'DeepSeek', api: 'https://api.deepseek.com', npm: '@ai-sdk/openai-compatible', models: {} },
    openai: { name: 'OpenAI', npm: '@ai-sdk/openai', models: { 'gpt-5': {} } },
    cloudflare: {
      name: 'Cloudflare', api: 'https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/ai/v1',
      npm: '@ai-sdk/openai-compatible', models: {}
    }
  }
  // models.dev carries no `api` for sap-ai-core and there is no local fallback.
  assert.equal(presetRoutable(presetFor('sap-ai-core', catalog), catalog), false)
  // An SDK-only provider whose default URL PRESET_OVERRIDES spells out resolves.
  assert.equal(presetRoutable(presetFor('groq', catalog), catalog), true)
  assert.equal(presetRoutable(presetFor('xai', catalog), catalog), true)
  assert.equal(resolvePresetBaseUrl(presetFor('groq', catalog), catalog), 'https://api.groq.com/openai/v1')
  // A `${VAR}` placeholder from the catalog is not a usable base URL either.
  assert.equal(presetRoutable(presetFor('cloudflare', catalog), catalog), false)
  // A catalog `api` resolves; so does the local fallback when the catalog lacks one.
  assert.equal(presetRoutable(presetFor('deepseek', catalog), catalog), true)
  assert.equal(presetRoutable(presetFor('openai', catalog), catalog), true)
  // The catalog still wins over the fallback URL when it carries one.
  catalog.groq.api = 'https://groq.example.test/v1'
  assert.equal(resolvePresetBaseUrl(presetFor('groq', catalog), catalog), 'https://groq.example.test/v1')
  // Without a catalog no preset has protocols, so none is offered.
  assert.equal(presetRoutable(presetFor('openai', {}), {}), false)
})

test('protocols come from the SDK package the catalog names', () => {
  assert.deepEqual(capabilitiesFromNpm('@ai-sdk/anthropic'), ['anthropic_messages'])
  assert.deepEqual(capabilitiesFromNpm('@ai-sdk/google'), ['gemini_generate_content'])
  assert.deepEqual(capabilitiesFromNpm('@ai-sdk/google-vertex/anthropic'), ['anthropic_messages'])
  assert.deepEqual(capabilitiesFromNpm('@ai-sdk/openai'), ['openai_chat_completions', 'openai_responses'])
  assert.deepEqual(capabilitiesFromNpm('@ai-sdk/openai-compatible'), ['openai_chat_completions'])
  assert.deepEqual(capabilitiesFromNpm(undefined), ['openai_chat_completions'])
})

test('preset base URLs follow the models.dev catalog entry of the same id', () => {
  const catalog = {
    'alibaba-cn': { name: 'Alibaba', api: 'https://dashscope.aliyuncs.com/compatible-mode/v1/', npm: '@ai-sdk/openai-compatible', models: { 'qwen-plus': {} } },
    'kimi-code-plan-cn': { name: 'Kimi', api: 'https://kimi.example.test/v1', npm: '@ai-sdk/openai-compatible', models: { 'kimi-for-coding': {} } },
    google: { name: 'Google', api: 'https://catalog.example.test/v1beta', npm: '@ai-sdk/google', models: { 'gemini-2.5-pro': {} } },
    'opencode-go': { name: 'OpenCode Go', api: 'https://opencode.example.test/go/v1', npm: '@ai-sdk/openai-compatible', models: {} },
    openai: { name: 'OpenAI', models: { 'gpt-4o': {} } }
  }
  const preset = (id) => presetFor(id, catalog)
  // A preset id is the models.dev provider id: no mapping table in between.
  assert.equal(resolvePresetBaseUrl(preset('alibaba-cn'), catalog), 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  assert.equal(resolvePresetBaseUrl(preset('kimi-code-plan-cn'), catalog), 'https://kimi.example.test/v1')
  // models.dev carries no api for openai (SDK default there): the local URL stands.
  assert.equal(resolvePresetBaseUrl(preset('openai'), catalog), 'https://api.openai.com/v1')
  assert.equal(resolvePresetBaseUrl(preset('google'), catalog), 'https://catalog.example.test/v1beta')
  assert.equal(resolvePresetBaseUrl(preset('opencode-go'), catalog), 'https://opencode.example.test/go/v1')
  // Without a catalog only override-backed presets exist, with their fallback URL.
  assert.equal(resolvePresetBaseUrl(presetFor('google', {}), {}), 'https://generativelanguage.googleapis.com/v1beta')
  assert.equal(presetFor('alibaba-cn', {}), null, 'a catalog-only provider has no preset without a catalog')
})

test('third-party gateways models.dev does not list are not presets', () => {
  const ids = new Set(allPresets({}).map((preset) => preset.id))
  for (const id of ['fenno', 'infistar-ai', 'runapi', 'oceantoken', 'unity2', 'code0', 'claudeapi', 'y-api', 'aiapi-network']) {
    assert.ok(!ids.has(id), `${id} is a relay gateway, not a preset`)
  }
  assert.ok(CUSTOM_PROVIDER_TEMPLATES.some((template) => template.id === 'oceantoken'), 'it lives in the custom templates instead')
})

test('minimax presets speak the Anthropic protocol that models.dev registers', () => {
  const catalog = {
    minimax: { name: 'MiniMax', api: 'https://api.minimax.io/anthropic/v1', npm: '@ai-sdk/anthropic', models: { 'MiniMax-M2.7': {}, 'MiniMax-M3': {} } },
    'minimax-cn': { name: 'MiniMax (China)', api: 'https://api.minimax.cn/anthropic/v1', npm: '@ai-sdk/anthropic', models: { 'MiniMax-M3': {} } }
  }
  const provider = providerFromPreset('minimax', { name: 'minimax', catalog })
  assert.deepEqual(provider.protocols, ['anthropic'])
  assert.deepEqual(providerFromPreset('minimax-cn', { name: 'minimax-cn', catalog }).protocols, ['anthropic'])
  const hydrated = applyPresetUrls({ providers: [provider] }, catalog).providers[0]
  assert.equal(hydrated.baseUrl, 'https://api.minimax.io/anthropic/v1')
  assert.deepEqual(hydrated.endpoints, [{ baseUrl: 'https://api.minimax.io/anthropic/v1', protocols: ['anthropic'] }])
  assert.deepEqual(resolvePresetDefaultModels(presetFor('minimax', catalog), catalog), ['MiniMax-M2.7', 'MiniMax-M3'])
})

test('a preset endpoint follows the catalog per-model API (opencode-go Anthropic models)', () => {
  const catalog = {
    'opencode-go': {
      name: 'OpenCode Go',
      api: 'https://opencode.ai/inference/go/openai/v1',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'muse-ember-1.1': { id: 'muse-ember-1.1' },
        // A model's own API, with the SDK package that names its protocol.
        'claude-haiku-5-5': {
          id: 'claude-haiku-5-5',
          provider: { api: 'https://opencode.ai/inference/go/anthropic/v1', npm: '@ai-sdk/anthropic' }
        }
      }
    }
  }
  const preset = presetFor('opencode-go', catalog)
  const endpoints = resolvePresetEndpoints(preset, catalog)
  assert.deepEqual(endpoints, [
    { baseUrl: 'https://opencode.ai/inference/go/openai/v1', protocols: ['openai'] },
    { baseUrl: 'https://opencode.ai/inference/go/anthropic/v1', protocols: ['anthropic'] }
  ])
  const hydrated = applyPresetUrls({ providers: [providerFromPreset('opencode-go', { name: 'opencode-go', catalog })] }, catalog).providers[0]
  assert.equal(hydrated.baseUrl, 'https://opencode.ai/inference/go/openai/v1')
  assert.deepEqual(hydrated.endpoints, endpoints)
})

test('preset protocols follow per-model provider.npm overrides without a per-model api', () => {
  const catalog = {
    opencode: {
      name: 'OpenCode Zen',
      api: 'https://opencode.ai/zen/v1',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'claude-sonnet-4': { name: 'Claude Sonnet 4', provider: { npm: '@ai-sdk/anthropic' } },
        'gemini-3-flash': { name: 'Gemini 3 Flash', provider: { npm: '@ai-sdk/google' } },
        'gpt-5': { name: 'GPT-5', provider: { npm: '@ai-sdk/openai' } },
        'deepseek-v4-flash': { name: 'DeepSeek V4 Flash' }
      }
    }
  }
  const preset = presetFor('opencode', catalog)
  assert.deepEqual([...preset.capabilities].sort(), [
    'anthropic_messages',
    'gemini_generate_content',
    'openai_chat_completions',
    'openai_responses'
  ])
  // All protocols share the provider base URL when models only override npm.
  assert.deepEqual(resolvePresetEndpoints(preset, catalog), [
    { baseUrl: 'https://opencode.ai/zen/v1', protocols: ['openai', 'anthropic', 'gemini', 'responses'] }
  ])
  assert.deepEqual(catalogModelProtocols(catalog.opencode)['claude-sonnet-4'], ['anthropic'])
  assert.deepEqual(catalogModelProtocols(catalog.opencode)['gpt-5'], ['openai', 'responses'])
})

test('catalogModelApis only uses a per-model api when the model names its protocol', () => {
  const entry = {
    api: 'https://api.example.test/v1',
    npm: '@ai-sdk/anthropic',
    models: {
      inherits: { provider: { api: 'https://alt.example.test/v1' } },
      overrides: { provider: { api: 'https://openai.example.test/v1', npm: '@ai-sdk/openai-compatible' } },
      same: { provider: { api: 'https://api.example.test/v1', npm: '@ai-sdk/openai' } }
    }
  }
  assert.deepEqual(catalogModelApis(entry), {
    overrides: { api: 'https://openai.example.test/v1', protocol: 'openai' }
  })
})

test('alibaba-token-plan-cn keeps its compatible-mode endpoint when image models carry /api/v1', () => {
  const catalog = {
    'alibaba-token-plan-cn': {
      name: 'Alibaba Token Plan (China)',
      api: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash' },
        'qwen-image-2.0': {
          name: 'Qwen Image 2.0',
          provider: { api: 'https://token-plan.maas.qianwenaiapi.com/api/v1' }
        },
        'wan2.7-image': {
          name: 'Wan 2.7 Image',
          provider: { api: 'https://token-plan.maas.qianwenaiapi.com/api/v1' }
        }
      }
    }
  }
  const preset = presetFor('alibaba-token-plan-cn', catalog)
  assert.deepEqual(resolvePresetEndpoints(preset, catalog), [
    {
      baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
      protocols: ['openai']
    }
  ])
})

test('preset model lists filter status, disabled aliases and include experimental modes', () => {
  const catalog = {
    openai: {
      name: 'OpenAI',
      api: 'https://api.openai.com/v1',
      npm: '@ai-sdk/openai',
      models: {
        'gpt-5.6': {
          name: 'GPT-5.6',
          status: 'active',
          experimental: {
            modes: {
              fast: { cost: { input: 10, output: 60 }, provider: { body: { service_tier: 'priority' } } },
              pro: { provider: { body: { reasoning: { mode: 'pro' } }, headers: { 'x-pro': '1' } } }
            }
          }
        },
        'old-model': { name: 'Old', status: 'deprecated' },
        'alpha-model': { name: 'Alpha', status: 'alpha' },
        'beta-model': { name: 'Beta', status: 'beta' },
        'gpt-5-chat-latest': { name: 'Chat alias' }
      }
    },
    openrouter: {
      name: 'OpenRouter',
      api: 'https://openrouter.ai/api/v1',
      npm: '@openrouter/ai-sdk-provider',
      models: {
        'gpt-5-chat-latest': { name: 'Chat alias' },
        'openai/gpt-5-chat': { name: 'Chat alias 2' },
        keep: { name: 'Keep' }
      }
    }
  }
  assert.deepEqual(resolvePresetDefaultModels(presetFor('openai', catalog), catalog), [
    'gpt-5.6',
    'gpt-5.6-fast',
    'gpt-5.6-pro',
    'beta-model'
  ])
  assert.deepEqual(catalogModelsForPreset('openai', catalog), {
    models: ['beta-model', 'gpt-5.6', 'gpt-5.6-fast', 'gpt-5.6-pro'],
    names: {
      'beta-model': 'Beta',
      'gpt-5.6': 'GPT-5.6',
      'gpt-5.6-fast': 'GPT-5.6 Fast',
      'gpt-5.6-pro': 'GPT-5.6 Pro'
    }
  })
  assert.deepEqual(catalogModelsForPreset('openrouter', catalog).models, ['keep'])
  assert.equal(catalogModeName('GPT-5.6', 'fast'), 'GPT-5.6 Fast')
})

test('SDK-only preset fallbacks cover v0, merge-gateway and cohere', () => {
  const catalog = {
    v0: { name: 'v0', npm: '@ai-sdk/vercel', env: ['V0_API_KEY'], doc: 'https://sdk.vercel.ai/providers/ai-sdk-providers/vercel', models: { 'v0-1.0-md': { name: 'v0-1.0-md' } } },
    'merge-gateway': { name: 'Merge Gateway', npm: 'merge-gateway-ai-sdk-provider', env: ['MERGE_GATEWAY_API_KEY'], doc: 'https://docs.merge.dev/merge-gateway', models: { 'openai/gpt-5.6-sol': { name: 'GPT-5.6 Sol' } } },
    cohere: { name: 'Cohere', npm: '@ai-sdk/cohere', env: ['COHERE_API_KEY'], doc: 'https://docs.cohere.com/docs/models', models: { 'command-a-03-2025': { name: 'Command A' } } }
  }
  const expected = {
    v0: 'https://api.v0.dev/v1',
    'merge-gateway': 'https://api-gateway.merge.dev/v1/ai-sdk',
    cohere: 'https://api.cohere.ai/compatibility/v1'
  }
  for (const [id, url] of Object.entries(expected)) {
    const preset = presetFor(id, catalog)
    assert.equal(resolvePresetBaseUrl(preset, catalog), url, `${id} base URL`)
    assert.equal(presetRoutable(preset, catalog), true, `${id} is routable`)
    assert.deepEqual(preset.env, catalog[id].env)
    assert.equal(preset.websiteUrl, catalog[id].doc)
  }
})

test('provider integration headers are present for the matching presets', () => {
  const headersFor = (id) => PRESET_OVERRIDES.find((preset) => preset.id === id)?.headers ?? {}
  assert.match(headersFor('anthropic')['anthropic-beta'], /interleaved-thinking/)
  assert.equal(headersFor('cerebras')['X-Cerebras-3rd-Party-Integration'], 'orca-llm-router')
  for (const id of ['kilo', 'llmgateway', 'nvidia', 'vercel', 'zenmux']) {
    assert.ok(Object.keys(headersFor(id)).length, `${id} has default headers`)
  }
})

test('preset suggested models follow the catalog', () => {
  const catalog = {
    xiaomi: { name: 'Xiaomi', api: 'https://api.xiaomimimo.com/v1', npm: '@ai-sdk/openai-compatible', models: { 'mimo-v2.6-pro': {}, 'mimo-v2.6-flash': {} } },
    openrouter: { name: 'OpenRouter', api: 'https://openrouter.ai/api/v1', npm: '@ai-sdk/openai-compatible', models: { a: {}, b: {} } }
  }
  const preset = (id) => presetFor(id, catalog)
  // No curated list: the catalog's own models are the suggestion (as OpenCode).
  assert.deepEqual(resolvePresetDefaultModels(preset('xiaomi'), catalog), ['mimo-v2.6-pro', 'mimo-v2.6-flash'])
  assert.deepEqual(resolvePresetDefaultModels(preset('openrouter'), catalog), ['a', 'b'])
  // A web-chat preset has no models.dev row: its list is the web-chat catalog.
  assert.deepEqual(
    resolvePresetDefaultModels(presetFor('deepseek-web', catalog), catalog),
    webchatCatalog({ transport: 'deepseek-web' }).map((model) => model.id)
  )
  // Without a catalog there is no list to suggest.
  assert.deepEqual(resolvePresetDefaultModels(preset('xiaomi'), {}), [])
})

test('resolvedPreset exposes the catalog URL and suggested models to the panel', () => {
  const catalog = { 'alibaba-cn': { name: 'Alibaba', api: 'https://dashscope.aliyuncs.com/compatible-mode/v1', npm: '@ai-sdk/openai-compatible', models: { 'qwen-plus': {} } } }
  const resolved = resolvedPreset(presetFor('alibaba-cn', catalog), catalog)
  assert.equal(resolved.baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  assert.equal(resolved.name, 'Alibaba')
  assert.equal(resolved.id, 'alibaba-cn')
})

test('preset providers resolve their base URL at runtime and keep none in the config file', () => {
  const catalog = { 'alibaba-cn': { name: 'Alibaba', api: 'https://dashscope.example.test/compatible-mode/v1', npm: '@ai-sdk/openai-compatible', models: { 'qwen-plus': {} } } }
  const provider = providerFromPreset('alibaba-cn', { name: 'alibaba-cn', catalog })
  assert.equal(provider.type, 'preset')
  assert.equal(provider.preset, 'alibaba-cn')
  assert.equal(provider.baseUrl, undefined)
  const hydrated = applyPresetUrls({ providers: [provider] }, catalog)
  assert.equal(hydrated.providers[0].baseUrl, 'https://dashscope.example.test/compatible-mode/v1')
  assert.deepEqual(hydrated.providers[0].endpoints, [{ baseUrl: 'https://dashscope.example.test/compatible-mode/v1', protocols: ['openai'] }])
  const stored = stripPresetUrls(hydrated)
  assert.equal(stored.providers[0].baseUrl, '')
  assert.deepEqual(stored.providers[0].endpoints, [])
  assert.equal(stored.providers[0].preset, 'alibaba-cn')
  // A custom provider keeps its URL through the same pair.
  const custom = { name: 'mine', type: 'custom', baseUrl: 'https://api.example.test/v1', protocols: ['openai'] }
  const mixed = stripPresetUrls(applyPresetUrls({ providers: [provider, custom] }, catalog))
  assert.equal(mixed.providers[1].baseUrl, 'https://api.example.test/v1')
  assert.equal(mixed.providers[1].type, 'custom')
})

test('normalizeProvider keeps old configs as custom and web-chat as webchat', () => {
  const legacy = normalizeProvider({ name: 'old', baseUrl: 'https://api.deepseek.com', protocols: ['openai'], models: [], keys: [] })
  assert.equal(legacy.type, 'custom')
  assert.equal(legacy.baseUrl, 'https://api.deepseek.com')
  const webchat = normalizeProvider({ name: 'ds', transport: 'deepseek-web', protocols: ['openai'], models: [], keys: [] })
  assert.equal(webchat.type, 'webchat')
  assert.equal(webchat.transport, 'deepseek-web')
  const preset = normalizeProvider({ name: 'p', type: 'preset', preset: 'alibaba-cn', protocols: ['openai'], models: [], keys: [] })
  assert.equal(preset.type, 'preset')
  assert.equal(preset.preset, 'alibaba-cn')
  const unknown = normalizeProvider({ name: 'u', type: 'preset', preset: 'no-such-preset', baseUrl: 'https://x.example.test', protocols: ['openai'], models: [], keys: [] })
  // A preset id that is no longer in the catalog is kept (not degraded to a
  // URL-less custom provider) so validateConfig can name it.
  assert.equal(unknown.type, 'preset')
  assert.equal(unknown.preset, 'no-such-preset')
})

test('normalizeConfig stamps a type on every provider so rewritten old data shows custom', () => {
  const normalized = normalizeConfig({
    providers: [
      { name: 'legacy', baseUrl: 'https://api.deepseek.com', protocols: ['openai'], models: [], keys: [] },
      { name: 'web', transport: 'deepseek-web', protocols: ['openai'], models: [], keys: [] },
      { name: 'p', type: 'preset', preset: 'alibaba-cn', protocols: ['openai'], models: [], keys: [] }
    ]
  })
  assert.deepEqual(normalized.providers.map((provider) => provider.type), ['custom', 'webchat', 'preset'])
  // Normalizing again keeps the stamped types.
  assert.deepEqual(normalizeConfig(normalized).providers.map((provider) => provider.type), ['custom', 'webchat', 'preset'])
})

test('a stored preset provider round-trips through normalize, hydrate and strip', () => {
  const catalog = { 'alibaba-cn': { api: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: { 'qwen-plus': {} } } }
  const created = normalizeConfig({ providers: [providerFromPreset('alibaba-cn', { name: 'aliyun', catalog })] })
  const hydrated = applyPresetUrls(created, catalog)
  assert.equal(hydrated.providers[0].baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  const stored = stripPresetUrls(hydrated)
  assert.equal(stored.providers[0].baseUrl, '')
  const reloaded = normalizeConfig(stored)
  assert.equal(reloaded.providers[0].type, 'preset')
  assert.equal(reloaded.providers[0].preset, 'alibaba-cn')
  assert.equal(applyPresetUrls(reloaded, catalog).providers[0].baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
})

test('webchat presets become webchat providers with no URL', () => {
  const provider = providerFromPreset('deepseek-web', { apiKeySecretKey: 'webchat:deepseek-web:auth' })
  assert.equal(provider.type, 'webchat')
  assert.equal(provider.transport, 'deepseek-web')
  assert.equal(provider.preset, undefined)
  assert.equal(provider.baseUrl, undefined)
})

test('providerFromPreset returns the slugged provider name that gets stored', () => {
  const catalog = { 'wafer.ai': { name: 'Wafer', api: 'https://api.wafer.ai/v1', npm: '@ai-sdk/openai-compatible', models: { m: {} } } }
  const provider = providerFromPreset('wafer.ai', { name: 'wafer.ai', catalog })
  assert.equal(provider.name, 'wafer-ai')
  assert.equal(normalizeConfig({ providers: [provider] }).providers[0].name, provider.name)
})

test('a preset usage endpoint follows the hydrated base URL, by preset id only', () => {
  const usage = resolveUsageFetch({ name: 'or', type: 'preset', preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' })
  assert.equal(usage.connectors[0].endpoint, 'https://openrouter.ai/api/v1/credits')
  // A base URL that moved in models.dev moves its usage endpoint too.
  const moved = resolveUsageFetch({ name: 'or', type: 'preset', preset: 'openrouter', baseUrl: 'https://moved.example.test/v1' })
  assert.equal(moved.connectors[0].endpoint, 'https://moved.example.test/v1/credits')
  // No base URL yet (no catalog, no local fallback): nothing to call.
  assert.equal(resolveUsageFetch({ name: 'or', type: 'preset', preset: 'openrouter', baseUrl: '' }), undefined)
  // opencode-go keeps its own usage base: the zen path, not the catalog API.
  const go = resolveUsageFetch({ name: 'go', type: 'preset', preset: 'opencode-go', baseUrl: 'https://opencode.ai/inference/go/openai/v1' })
  assert.equal(go.connectors[0].endpoint, 'https://opencode.ai/zen/go/v1/usage')
  // A provider created through the picker carries the same connector.
  const catalog = { openrouter: { name: 'OpenRouter', api: 'https://openrouter.ai/api/v1', npm: '@openrouter/ai-sdk-provider', models: { a: {} } } }
  const created = providerFromPreset('openrouter', { name: 'or', catalog })
  assert.equal(created.usageFetch.connectors[0].endpoint, 'https://openrouter.ai/api/v1/credits')
})

test('packModelsDevCatalog round-trips the full catalog through storage-sized parts', () => {
  const catalog = {
    openai: {
      id: 'openai', name: 'OpenAI', api: 'https://api.openai.com/v1', npm: '@ai-sdk/openai',
      models: {
        'gpt-4o': { id: 'gpt-4o', limit: { context: 128_000, output: 16_384 }, cost: { input: 1, output: 2, cache_read: 0.5 } },
        // A field the router never reads must survive too: the catalog is kept whole.
        o3: { id: 'o3', limit: { context: 200_000, input: 150_000, output: 100_000 }, modalities: { input: ['text', 'image'] } }
      }
    },
    'opencode-go': {
      id: 'opencode-go', name: 'OpenCode Go', api: 'https://opencode.ai/inference/go/openai/v1', npm: '@ai-sdk/openai-compatible',
      models: { 'claude-haiku-5-5': { id: 'claude-haiku-5-5', provider: { api: 'https://opencode.ai/inference/go/anthropic/v1', npm: '@ai-sdk/anthropic' } } }
    }
  }
  const { manifest, parts } = packModelsDevCatalog(catalog, 42)
  assert.equal(manifest.v, 2)
  assert.equal(manifest.at, 42)
  assert.equal(manifest.parts, 1, 'a catalog this small fits one part')
  assert.equal(manifest.bytes, parts[0].length)
  assert.deepEqual(unpackModelsDevCatalog(manifest, parts), catalog)
  // A missing part or a truncated value yields no catalog rather than half of one.
  assert.deepEqual(unpackModelsDevCatalog(manifest, []), {})
  assert.deepEqual(unpackModelsDevCatalog({ ...manifest, bytes: manifest.bytes + 1 }, parts), {})
  assert.deepEqual(unpackModelsDevCatalog({ ...manifest, parts: 2 }, parts), {})
})

test('packModelsDevCatalog splits a large catalog into parts under the storage value cap', () => {
  // Random text does not compress, so the packed catalog spans several parts.
  const catalog = { p: { id: 'p', name: 'P', api: 'https://p.example.test/v1', models: { big: { id: 'big', description: randomBytes(300_000).toString('base64') } } } }
  const { manifest, parts } = packModelsDevCatalog(catalog, 7)
  assert.ok(parts.length >= 2, `expected several parts, got ${parts.length}`)
  for (const part of parts) assert.ok(part.length <= 240_000, 'a part must stay under the 256 KiB value cap')
  assert.equal(manifest.parts, parts.length)
  assert.deepEqual(unpackModelsDevCatalog(manifest, parts), catalog)
  assert.deepEqual(unpackModelsDevCatalog(manifest, [...parts].reverse()), {}, 'parts are read in order')
})

test('a compact catalog from an older build upgrades to the models.dev shape', () => {
  const compact = {
    'opencode-go': {
      name: 'OpenCode Go',
      api: 'https://opencode.ai/inference/go/openai/v1',
      npm: '@ai-sdk/openai-compatible',
      models: ['muse-ember-1.1', 'claude-haiku-5-5'],
      // Reasoning is part of the tier rates (and has to survive the upgrade).
      costs: { 'muse-ember-1.1': { input: 1, output: 2, cacheRead: 0.5, tiers: [{ size: 1000, input: 3, output: 4, reasoning: 5 }] } },
      modelApis: { 'claude-haiku-5-5': { api: 'https://opencode.ai/inference/go/anthropic/v1', protocol: 'anthropic' } }
    }
  }
  const catalog = upgradeCompactCatalog(compact)
  assert.deepEqual(Object.keys(catalog['opencode-go'].models), ['muse-ember-1.1', 'claude-haiku-5-5'])
  assert.deepEqual(catalog['opencode-go'].models['muse-ember-1.1'].cost, {
    input: 1, output: 2, cache_read: 0.5, tiers: [{ tier: { type: 'context', size: 1000 }, input: 3, output: 4, reasoning: 5 }]
  })
  assert.deepEqual(catalog['opencode-go'].models['claude-haiku-5-5'].provider, {
    api: 'https://opencode.ai/inference/go/anthropic/v1', npm: '@ai-sdk/anthropic'
  })
  // The upgraded row drives the same readers as a synced catalog: preset
  // endpoints, suggested models and prices all still resolve.
  const preset = presetFor('opencode-go', catalog)
  assert.deepEqual(resolvePresetEndpoints(preset, catalog), [
    { baseUrl: 'https://opencode.ai/inference/go/openai/v1', protocols: ['openai'] },
    { baseUrl: 'https://opencode.ai/inference/go/anthropic/v1', protocols: ['anthropic'] }
  ])
  assert.deepEqual(resolvePresetDefaultModels(preset, catalog), ['muse-ember-1.1', 'claude-haiku-5-5'])
  const [priceEntry] = priceEntriesFromModelsDev(catalog)
  assert.equal(`${priceEntry.provider}/${priceEntry.id}`, 'opencode-go/muse-ember-1.1')
  assert.deepEqual(priceEntry.tiers, [{ size: 1000, input: 3, output: 4, reasoning: 5 }])
  // The gzipped compact value an older build stored unpacks through the same path.
  const stored = { at: 5, packed: gzipSync(Buffer.from(JSON.stringify(compact), 'utf8')).toString('base64') }
  assert.deepEqual(unpackModelsDevCatalog(stored), catalog)
})

test('convertLegacyConfig imports providers, rules, keys and profiles', () => {
  const result = convertLegacyConfig({
    Providers: [{
      name: 'DeepSeek',
      api_base_url: 'https://api.deepseek.com',
      api_key: 'sk-deep',
      models: ['deepseek-chat'],
      modelDescriptions: { 'deepseek-chat': 'Cheap and fast' },
      capabilities: [{ baseUrl: 'https://api.deepseek.com', type: 'openai_chat_completions' }]
    }],
    Router: {
      fallback: { mode: 'model-chain', models: ['DeepSeek/deepseek-chat'], retryCount: 0 },
      rules: [{
        name: 'Claude default',
        enabled: true,
        condition: { left: 'request.body.model', operator: 'starts-with', right: 'claude-' },
        rewrites: [{ key: 'request.body.model', operation: 'set', value: 'DeepSeek/deepseek-chat' }]
      }]
    },
    APIKEYS: [{ id: 'laptop', name: 'Claude Code - laptop', key: 'llmr-client', createdAt: '2026-01-01T00:00:00Z' }],
    profile: { profiles: [{ agent: 'claude-code', name: 'Claude Code', model: 'DeepSeek/deepseek-chat', enabled: true, scope: 'ccr' }] }
  })
  assert.equal(result.config.providers[0].name, 'deepseek')
  assert.equal(result.config.policies[0].condition.value, 'claude-')
  assert.equal(result.config.clientKeys[0].id, 'laptop')
  assert.ok(result.secrets.some((entry) => entry.value === 'sk-deep'))
  assert.equal(result.config.agentProfiles[0].agent, 'claude-code')
})

test('resolveAgentProfile matches Orca agent names to client kinds', () => {
  const config = testConfig({
    agentProfiles: [
      { agent: 'generic', name: 'All agents', model: '', enabled: true },
      { agent: 'claude-code', name: 'Claude Code', model: 'anthropic/claude-sonnet-4-20250514', enabled: true }
    ]
  })
  assert.equal(resolveAgentProfile(config, 'claude').model, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(resolveAgentProfile(config, 'unknown').agent, 'generic')
})

test('resolveAgentProfile returns a disabled profile so its toggle can be honored', () => {
  const config = testConfig({ agentProfiles: [{ agent: 'claude', name: 'Claude', model: '', enabled: false }] })
  assert.equal(resolveAgentProfile(config, 'claude')?.enabled, false)
})

test('the default config routes every agent with no explicit entries', () => {
  assert.deepEqual(DEFAULT_CONFIG.agentProfiles, [])
  const config = testConfig({ agentProfiles: [] })
  assert.equal(resolveAgentProfile(config, 'claude'), null)
})

test('buildAgentLaunchEnv routes an agent through the gateway with its profile', () => {
  const config = testConfig({
    agentProfiles: [
      {
        agent: 'claude-code',
        name: 'Claude Code',
        model: 'anthropic/claude-sonnet-4-20250514',
        smallFastModel: 'openai/gpt-4o',
        enabled: true,
        scope: 'system-default',
        env: { ANTHROPIC_MODEL: 'override', CUSTOM_FLAG: 'on' }
      }
    ]
  })
  const { env, model, scope } = buildAgentLaunchEnv(config, 'claude', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    eventEnv: { NO_PROXY: 'example.com' }
  })
  assert.equal(model, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(scope, 'system-default')
  assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18080')
  assert.equal(env.ANTHROPIC_API_BASE_URL, 'http://127.0.0.1:18080')
  assert.equal(env.CLAUDE_AGENT_API_BASE_URL, 'http://127.0.0.1:18080')
  assert.equal(env.OPENAI_BASE_URL, 'http://127.0.0.1:18080/v1')
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'orca-router')
  assert.equal(env.OPENAI_API_KEY, 'orca-router')
  // Claude Code gets the token as auth only, so it never raises the custom-key
  // approval prompt.
  assert.equal(env.ANTHROPIC_API_KEY, '')
  assert.equal(env.ANTHROPIC_SMALL_FAST_MODEL, 'openai/gpt-4o')
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'openai/gpt-4o')
  assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT, '1')
  // Profile env is merged last so it can override a generated value.
  assert.equal(env.ANTHROPIC_MODEL, 'override')
  assert.equal(env.CUSTOM_FLAG, 'on')
  // Loopback is added to an existing NO_PROXY without dropping it.
  assert.equal(env.NO_PROXY, 'example.com,127.0.0.1,localhost,::1')
  assert.equal(env.no_proxy, env.NO_PROXY)
})

test('buildAgentLaunchEnv falls back when a profile small-fast model is no longer routed', () => {
  const withModel = testConfig({
    agentProfiles: [{
      agent: 'claude',
      name: 'Claude Code',
      model: 'anthropic/claude-sonnet-4-20250514',
      smallFastModel: 'openai/removed-small',
      enabled: true,
      scope: 'router-only',
      env: {}
    }]
  })
  const primary = buildAgentLaunchEnv(withModel, 'claude', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(primary.env.ANTHROPIC_SMALL_FAST_MODEL, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(primary.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'anthropic/claude-sonnet-4-20250514')

  const modelFree = testConfig({
    agentProfiles: [{
      agent: 'claude',
      name: 'Claude Code',
      model: '',
      smallFastModel: 'openai/removed-small',
      enabled: true,
      scope: 'router-only',
      env: {}
    }]
  })
  const noPrimary = buildAgentLaunchEnv(modelFree, 'claude', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal('ANTHROPIC_SMALL_FAST_MODEL' in noPrimary.env, false)
  assert.equal('ANTHROPIC_DEFAULT_HAIKU_MODEL' in noPrimary.env, false)
})

test('buildAgentLaunchEnv keeps the agent model for router-only profiles', () => {
  const config = testConfig({
    agentProfiles: [
      { agent: 'codex', name: 'Codex', model: '', enabled: true, scope: 'router-only', env: {} }
    ]
  })
  const { env, model, scope } = buildAgentLaunchEnv(config, 'codex', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(model, '')
  assert.equal(scope, 'router-only')
  assert.equal(env.OPENAI_BASE_URL, 'http://127.0.0.1:18080/v1')
  assert.equal(env.OPENAI_MODEL, undefined)
  assert.equal(env.ANTHROPIC_MODEL, undefined)
})

test('buildAgentLaunchEnv does not pin a profile model the gateway no longer lists', () => {
  const config = testConfig({
    defaultModel: 'anthropic/claude-sonnet-4-20250514',
    agentProfiles: [
      { agent: 'claude', name: 'Claude', model: 'anthropic/claude-gone', enabled: true, scope: 'system-default', env: {} }
    ]
  })
  const { model, env } = buildAgentLaunchEnv(config, 'claude', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(model, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(env.ANTHROPIC_MODEL, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'anthropic/claude-sonnet-4-20250514')
})

test('buildAgentLaunchEnv falls back to the first routable model when the default is stale too', () => {
  const config = testConfig({
    defaultModel: 'anthropic/removed-too',
    agentProfiles: [
      { agent: 'claude', name: 'Claude', model: 'anthropic/removed', enabled: true, scope: 'system-default', env: {} }
    ]
  })
  const { model, env } = buildAgentLaunchEnv(config, 'claude', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(model, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(env.ANTHROPIC_MODEL, 'anthropic/claude-sonnet-4-20250514')
})

test('buildAgentLaunchEnv skips agents whose toggle is off', () => {
  const config = testConfig({
    agentProfiles: [
      { agent: 'generic', name: 'All agents', model: 'openai/gpt-4o', enabled: true, scope: 'system-default', env: {} },
      { agent: 'claude-code', name: 'Claude Code', model: 'anthropic/claude-x', enabled: false, scope: 'system-default', env: {} }
    ]
  })
  const { profile, env, routed } = buildAgentLaunchEnv(config, 'claude', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(routed, false)
  assert.equal(profile.agent, 'claude-code')
  // A disabled agent is passed through untouched: no gateway env at all.
  assert.equal(env.ANTHROPIC_BASE_URL, undefined)
  assert.equal(env.OPENAI_MODEL, undefined)
})

test('buildAgentLaunchEnv routes an agent with no toggle entry by default', () => {
  const config = testConfig({ agentProfiles: [] })
  const { routed, env, model } = buildAgentLaunchEnv(config, 'gemini', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(routed, true)
  assert.equal(model, '')
  assert.equal(env.OPENAI_BASE_URL, 'http://127.0.0.1:18080/v1')
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'orca-router')
})

test('buildOpenCodeConfig publishes the gateway providers and model list', () => {
  const config = testConfig()
  const { document, model, provider } = buildOpenCodeConfig(config, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(provider, 'orca-router')
  // The router never picks a startup model: with no explicit profile model
  // there is no pin, so OpenCode starts on its last-used model.
  assert.equal(model, '')
  assert.equal(document.model, undefined)
  assert.equal(document.small_model, undefined)
  // A stale CCR config would otherwise remain selectable.
  assert.deepEqual(document.disabled_providers, ['claude-code-router'])
  const published = document.provider['orca-router']
  assert.equal(published.name, 'Orca LLM Router')
  assert.equal(published.npm, '@ai-sdk/openai-compatible')
  assert.equal(published.options.baseURL, 'http://127.0.0.1:18080/v1')
  assert.equal(published.options.apiKey, 'orca-router')
  assert.deepEqual(Object.keys(published.models).sort(), [
    'anthropic/claude-sonnet-4-20250514',
    'deepseek/deepseek-chat',
    'openai/gpt-4o'
  ])
  // OpenCode v2 ignores the deprecated `provider` key and reads `providers`
  // with a `settings` block instead of `options`.
  const modern = document.providers['orca-router']
  assert.equal(modern.package, '@ai-sdk/openai-compatible')
  assert.equal(modern.settings.baseURL, 'http://127.0.0.1:18080/v1')
  assert.equal(modern.settings.apiKey, 'orca-router')
  assert.deepEqual(Object.keys(modern.models), Object.keys(published.models))
})

test('buildOpenCodeConfig honors aliases, profiles and disabled providers', () => {
  const config = testConfig({
    aliases: { fast: 'deepseek/deepseek-chat' },
    providers: [
      anthropicProvider,
      deepseekProvider,
      openaiProvider,
      {
        name: 'offline',
        baseUrl: 'https://offline.example.com/v1',
        models: [{ id: 'nope' }],
        keys: [{ id: 'off', secretKey: 'offline-key', enabled: false }]
      }
    ],
    agentProfiles: [
      { agent: 'opencode', name: 'OpenCode', model: 'fast', enabled: true, scope: 'router-only', env: {} }
    ]
  })
  const { document, model } = buildOpenCodeConfig(config, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    agentId: 'opencode'
  })
  assert.equal(model, 'fast')
  assert.equal(document.model, 'orca-router/fast')
  const models = document.provider['orca-router'].models
  assert.deepEqual(Object.keys(models).sort(), [
    'anthropic/claude-sonnet-4-20250514',
    'deepseek/deepseek-chat',
    'fast',
    'openai/gpt-4o'
  ])
  assert.equal(models['offline/nope'], undefined)
})

test('buildCodexModelCatalog publishes the gateway models for the Codex picker', () => {
  const config = testConfig({ aliases: { fast: 'deepseek/deepseek-chat' } })
  const { document, model } = buildCodexModelCatalog(config, { agentId: 'codex' })
  assert.equal(model, '')
  assert.deepEqual(document.models.map((item) => item.slug), [
    'anthropic/claude-sonnet-4-20250514',
    'deepseek/deepseek-chat',
    'openai/gpt-4o',
    'fast'
  ])
  const first = document.models[0]
  assert.equal(first.display_name, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(first.tool_mode, undefined)
  assert.equal(first.use_responses_lite, false)
  assert.equal(first.apply_patch_tool_type, 'freeform')
  assert.equal(first.shell_type, 'shell_command')
  assert.equal(first.base_instructions, 'You are a coding agent.')
  assert.ok(Array.isArray(first.supported_reasoning_levels))
})

test('modelOrder puts the chosen model first in Codex and OpenCode catalogs', () => {
  const config = testConfig({
    modelOrder: ['openai/gpt-4o', 'fast'],
    aliases: { fast: 'deepseek/deepseek-chat' }
  })
  const { document } = buildCodexModelCatalog(config, { agentId: 'codex' })
  assert.deepEqual(document.models.map((item) => item.slug), [
    'openai/gpt-4o',
    'fast',
    'anthropic/claude-sonnet-4-20250514',
    'deepseek/deepseek-chat'
  ])
  assert.equal(document.models[0].priority, 1)

  const opencode = buildOpenCodeConfig(config, { base: 'http://127.0.0.1:18080', token: 'orca-router' })
  assert.deepEqual(Object.keys(opencode.document.provider['orca-router'].models), [
    'openai/gpt-4o',
    'fast',
    'anthropic/claude-sonnet-4-20250514',
    'deepseek/deepseek-chat'
  ])

  // Unlisted models keep their provider order after the listed ones.
  const partial = testConfig({ modelOrder: ['openai/gpt-4o'] })
  assert.deepEqual(
    routerModelEntriesView(partial).map((entry) => entry.selector),
    ['openai/gpt-4o', 'anthropic/claude-sonnet-4-20250514', 'deepseek/deepseek-chat']
  )
})

test('modelOrder drops stale selectors and keeps provider order when empty', () => {
  assert.deepEqual(normalizeModelOrder(['b', 'a', 'b', 'gone'], new Set(['a', 'b'])), ['b', 'a'])
  const config = testConfig({
    providers: [
      { name: 'a', baseUrl: 'https://a.example/v1', models: [{ id: 'one' }, { id: 'two' }], keys: [] },
      { name: 'b', baseUrl: 'https://b.example/v1', models: [{ id: 'three' }], keys: [] }
    ],
    modelOrder: ['gone/model', 'b/three']
  })
  assert.deepEqual(
    routerModelEntriesView(config).map((entry) => entry.selector),
    ['b/three', 'a/one', 'a/two']
  )
  const empty = testConfig({
    providers: [
      { name: 'a', baseUrl: 'https://a.example/v1', models: [{ id: 'one' }], keys: [] },
      { name: 'b', baseUrl: 'https://b.example/v1', models: [{ id: 'two' }], keys: [] }
    ],
    modelOrder: []
  })
  assert.deepEqual(routerModelEntriesView(empty).map((entry) => entry.selector), ['a/one', 'b/two'])
})

test('routerModelEntriesView resolves display names with the models.dev lookup', () => {
  const config = testConfig()
  const lookup = (provider, modelId) => `${provider.name} label · ${modelId}`
  const entries = routerModelEntriesView(config, lookup)
  assert.equal(entries[0].selector, 'anthropic/claude-sonnet-4-20250514')
  assert.equal(entries[0].name, 'anthropic · anthropic label · claude-sonnet-4-20250514')
})

test('GET /v1/models follows modelOrder including aliases', async () => {
  const config = testConfig({
    providers: [
      { name: 'a', baseUrl: 'https://a.example/v1', models: [{ id: 'one' }, { id: 'two' }], keys: [] },
      { name: 'b', baseUrl: 'https://b.example/v1', models: [{ id: 'three' }], keys: [] }
    ],
    aliases: { fast: 'a/one' },
    modelOrder: ['fast', 'b/three']
  })
  await withSidecar(config, async () => new Response('{}'), async (base) => {
    const body = await (await fetch(`${base}/v1/models`)).json()
    assert.deepEqual(body.data.map((model) => model.id), ['fast', 'b/three', 'a/one', 'a/two'])
  })
})

test('buildCodexModelCatalog honors profiles and omits disabled providers', () => {
  const config = testConfig({
    aliases: { fast: 'deepseek/deepseek-chat' },
    providers: [
      anthropicProvider,
      deepseekProvider,
      openaiProvider,
      {
        name: 'offline',
        baseUrl: 'https://offline.example.com/v1',
        models: [{ id: 'nope' }],
        keys: [{ id: 'off', secretKey: 'offline-key', enabled: false }]
      }
    ],
    agentProfiles: [
      { agent: 'codex', name: 'Codex', model: 'fast', enabled: true, scope: 'router-only', env: {} }
    ]
  })
  const { document, model } = buildCodexModelCatalog(config, { agentId: 'codex' })
  assert.equal(model, 'fast')
  assert.ok(document.models.some((item) => item.slug === 'fast'))
  assert.ok(!document.models.some((item) => item.slug === 'offline/nope'))
})

test('injectCodexProvider adds the gateway, catalog, direct model and reasoning effort', () => {
  const command = injectCodexProvider('codex exec "hello"', {
    base: 'http://127.0.0.1:18080',
    catalogPath: '/tmp/orca-llm-router/codex-models.json',
    model: 'pgs/deepseek-v4.1-flash',
    reasoningEffort: 'low'
  })
  assert.match(command, /^codex /)
  assert.match(command, /model_provider="orca-router"/)
  assert.match(command, /model="pgs\/deepseek-v4\.1-flash"/)
  assert.match(command, /model_reasoning_effort="low"/)
  assert.match(command, /model_catalog_json="\/tmp\/orca-llm-router\/codex-models\.json"/)
  assert.match(command, /base_url="http:\/\/127\.0\.0\.1:18080\/v1"/)
  assert.match(command, /experimental_bearer_token="orca-router"/)
  assert.doesNotMatch(command, /env_key=/)
  assert.equal(injectCodexProvider(command, { base: 'http://127.0.0.1:18080' }), command)
})

test('buildCodexManagedConfig installs and removes a marker-delimited block', () => {
  const original = [
    'model = "gpt-5.5"',
    'model_reasoning_effort = "xhigh"',
    '',
    '[subagents]',
    'model = "gpt-5.4-mini"',
    '',
    '[projects."/mnt/e/ecom"]',
    'trust_level = "trusted"',
    ''
  ].join('\n')
  const managed = buildCodexManagedConfig(original, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    catalogPath: '/tmp/orca-llm-router/codex-models.json',
    model: 'tokenharbor/mimo-v2.5:free',
    reasoningEffort: 'xhigh'
  })
  // The model stays a plain top-level key above the block: Codex's own picker
  // writes it, so the managed block holds only what the router owns.
  assert.match(managed, /^model = "tokenharbor\/mimo-v2\.5:free"\nmodel_reasoning_effort = "xhigh"\n# BEGIN Orca LLM Router managed profile/)
  assert.match(managed, /model_provider = "orca-router"/)
  assert.match(managed, /\[model_providers\.orca-router\]/)
  assert.match(managed, /experimental_bearer_token = "orca-router"/)
  assert.match(managed, /\[subagents\]/)
  assert.match(managed, /\[projects\."\/mnt\/e\/ecom"\]/)
  const block = managed.split('# BEGIN Orca LLM Router managed profile\n')[1].split('\n# END Orca LLM Router managed profile')[0]
  assert.doesNotMatch(block, /^(model|model_reasoning_effort) = /m)
  // The original top-level model/reasoning keys are replaced, not duplicated.
  assert.equal((managed.match(/^model = "tokenharbor\/mimo-v2\.5:free"$/gm) ?? []).length, 1)
  assert.equal((managed.match(/^model_reasoning_effort = /gm) ?? []).length, 1)
  // An empty model leaves the person's own line where it is.
  const kept = buildCodexManagedConfig(original, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    catalogPath: '/tmp/orca-llm-router/codex-models.json',
    model: '',
    reasoningEffort: ''
  })
  assert.match(kept, /^model = "gpt-5\.5"$/m)
  assert.match(kept, /^model_reasoning_effort = "xhigh"$/m)
  // Re-applying is idempotent.
  assert.equal(buildCodexManagedConfig(managed, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    catalogPath: '/tmp/orca-llm-router/codex-models.json',
    model: 'tokenharbor/mimo-v2.5:free',
    reasoningEffort: 'xhigh'
  }), managed)
})

function codexGlobalHarness() {
  const home = mkdtempSync(join(tmpdir(), 'orca-codex-global-'))
  const path = join(home, 'config.toml')
  const store = new Map()
  const orca = {
    storage: {
      get: async (key) => store.get(key) ?? null,
      set: async (key, value) => { store.set(key, value) },
      delete: async (key) => { store.delete(key) }
    }
  }
  const previousHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = home
  return {
    path,
    store,
    orca,
    options: {
      base: 'http://127.0.0.1:18080',
      token: 'orca-router',
      catalogPath: '/tmp/orca-llm-router/codex-models.json',
      model: 'pgs/deepseek-v4.1-flash',
      reasoningEffort: 'low'
    },
    cleanup() {
      if (previousHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previousHome
      rmSync(home, { recursive: true, force: true })
    }
  }
}

// A router config that serves `pgs/<id>` for each id.
function codexModelConfig(models = ['deepseek-v4.1-flash'], overrides = {}) {
  const provider = {
    name: 'pgs',
    baseUrl: 'https://api.example.com/v1',
    models: models.map((id) => ({ id })),
    keys: [],
    ...(overrides.provider ?? {})
  }
  return normalizeConfig({
    ...structuredClone(DEFAULT_CONFIG),
    providers: [provider],
    routes: overrides.routes ?? []
  })
}

test('routerModelState tells a live router model from a paused or removed one', () => {
  const config = normalizeConfig({
    ...structuredClone(DEFAULT_CONFIG),
    providers: [
      { name: 'pgs', baseUrl: 'https://api.example.com/v1', models: [{ id: 'deepseek-v4.1-flash' }], keys: [] },
      { name: 'off', baseUrl: 'https://off.example.com/v1', models: [{ id: 'nope' }], keys: [], enabled: false },
      { name: 'nokey', baseUrl: 'https://nokey.example.com/v1', models: [{ id: 'stuck' }], keys: [{ id: 'k', secretKey: 'k', enabled: false }] }
    ],
    routes: [
      { name: 'fast', targets: [{ provider: 'pgs', model: 'deepseek-v4.1-flash' }], enabled: true },
      { name: 'slow', targets: [{ provider: 'pgs', model: 'deepseek-v4.1-flash' }], enabled: false }
    ]
  })
  // A selector, a bare model id and a route name all resolve.
  assert.deepEqual(routerModelState(config, 'pgs/deepseek-v4.1-flash'), { state: 'routable', selector: 'pgs/deepseek-v4.1-flash' })
  assert.deepEqual(routerModelState(config, 'deepseek-v4.1-flash'), { state: 'routable', selector: 'pgs/deepseek-v4.1-flash' })
  assert.deepEqual(routerModelState(config, 'fast'), { state: 'routable', selector: 'fast' })
  // Still configured, just switched off: it comes back when the switch does.
  assert.deepEqual(routerModelState(config, 'off/nope'), { state: 'paused', selector: 'off/nope' })
  assert.deepEqual(routerModelState(config, 'nope'), { state: 'paused', selector: 'off/nope' })
  assert.deepEqual(routerModelState(config, 'nokey/stuck'), { state: 'paused', selector: 'nokey/stuck' })
  assert.deepEqual(routerModelState(config, 'slow'), { state: 'paused', selector: 'slow' })
  // Removed from the config (or never there at all).
  assert.equal(routerModelState(config, 'pgs/gone').state, 'gone')
  assert.equal(routerModelState(config, 'gpt-5.5').state, 'gone')
  assert.equal(routerModelState(config, '').state, 'empty')
})

test('planCodexModel keeps a router model but replaces one the router dropped', () => {
  // Nothing set yet: seed the fallback.
  assert.deepEqual(planCodexModel({ existing: '', state: 'empty', fallback: 'pgs/m2' }), { state: 'empty', write: true, value: 'pgs/m2' })
  // Live router model (Codex's own picker wrote it): the router leaves it.
  assert.deepEqual(planCodexModel({ existing: 'pgs/m1', state: 'routable', fallback: 'pgs/m2' }), { state: 'routable', write: false, value: 'pgs/m1' })
  // Switched-off provider or route is not in /v1/models: repair a published model.
  assert.deepEqual(planCodexModel({ existing: 'pgs/m1', state: 'paused', fallback: 'pgs/m2', published: ['pgs/m1'] }), { state: 'gone', write: true, value: 'pgs/m2' })
  assert.deepEqual(planCodexModel({ existing: 'pgs/m1', state: 'paused', fallback: 'pgs/m2', published: [] }), { state: 'foreign', write: false, value: 'pgs/m1' })
  // Published by the router once, gone now: repair to the fallback.
  assert.deepEqual(planCodexModel({ existing: 'pgs/m1', state: 'gone', fallback: 'pgs/m2', published: ['pgs/m1'] }), { state: 'gone', write: true, value: 'pgs/m2' })
  // A model the router never published is the person's own.
  assert.deepEqual(planCodexModel({ existing: 'gpt-5.5', state: 'gone', fallback: 'pgs/m2', published: ['pgs/m1'] }), { state: 'foreign', write: false, value: 'gpt-5.5' })
  // First takeover: the model belongs to the provider the router replaces.
  assert.deepEqual(planCodexModel({ existing: 'gpt-5.5', state: 'gone', fallback: 'pgs/m2', published: [], managed: false }), { state: 'takeover', write: true, value: 'pgs/m2' })
  // No routable model to switch to: keep the value, write nothing.
  assert.deepEqual(planCodexModel({ existing: 'pgs/m1', state: 'gone', fallback: '', published: ['pgs/m1'] }), { state: 'gone', write: false, value: 'pgs/m1' })
})

test('applyCodexGlobal leaves the model Codex picks and only repairs a removed router model', async () => {
  const harness = codexGlobalHarness()
  try {
    const options = { ...harness.options, model: '', config: codexModelConfig(['deepseek-v4.1-flash', 'deepseek-v4.1-pro']) }
    // Fresh file: the router seeds its first routable model.
    writeFileSync(harness.path, '[projects."/tmp/x"]\ntrust_level = "trusted"\n')
    await applyCodexGlobal(harness.orca, options)
    assert.match(readFileSync(harness.path, 'utf8'), /^model = "pgs\/deepseek-v4\.1-flash"$/m)

    // Codex's /model picker writes its choice back to config.toml. The next
    // sync must not reset it to the profile model.
    writeFileSync(harness.path, readFileSync(harness.path, 'utf8')
      .replace('model = "pgs/deepseek-v4.1-flash"', 'model = "pgs/deepseek-v4.1-pro"'))
    await applyCodexGlobal(harness.orca, options)
    assert.match(readFileSync(harness.path, 'utf8'), /^model = "pgs\/deepseek-v4\.1-pro"$/m)

    // The provider drops that model (the 1017 -> 1214 edit): repair it.
    const without = { ...options, config: codexModelConfig(['deepseek-v4.1-flash']) }
    await applyCodexGlobal(harness.orca, without)
    assert.match(readFileSync(harness.path, 'utf8'), /^model = "pgs\/deepseek-v4\.1-flash"$/m)

    // A model the router never published is the person's own: left alone.
    writeFileSync(harness.path, readFileSync(harness.path, 'utf8')
      .replace('model = "pgs/deepseek-v4.1-flash"', 'model = "my-own-model" # mine'))
    await applyCodexGlobal(harness.orca, without)
    await applyCodexGlobal(harness.orca, without)
    assert.match(readFileSync(harness.path, 'utf8'), /^model = "my-own-model" # mine$/m)
    assert.doesNotMatch(readFileSync(harness.path, 'utf8'), /^model = "pgs\//m)
  } finally {
    harness.cleanup()
  }
})

test('applyCodexGlobal repairs a model whose provider is switched off', async () => {
  const harness = codexGlobalHarness()
  try {
    const twoProviders = (enabled) => normalizeConfig({
      ...structuredClone(DEFAULT_CONFIG),
      providers: [
        { name: 'pgs', baseUrl: 'https://api.example.com/v1', models: [{ id: 'deepseek-v4.1-flash' }], keys: [], enabled },
        { name: 'other', baseUrl: 'https://other.example.com/v1', models: [{ id: 'm2' }], keys: [] }
      ]
    })
    const options = { ...harness.options, model: '', config: twoProviders(true) }
    writeFileSync(harness.path, 'model = "pgs/deepseek-v4.1-flash"\n')
    await applyCodexGlobal(harness.orca, options)
    const off = { ...options, config: twoProviders(false) }
    await applyCodexGlobal(harness.orca, off)
    assert.match(readFileSync(harness.path, 'utf8'), /^model = "other\/m2"$/m)
    assert.match(readFileSync(harness.path, 'utf8'), /# BEGIN Orca LLM Router managed profile/)
  } finally {
    harness.cleanup()
  }
})

test('restoreCodexGlobal puts the person model back only while it is still what the router wrote', async () => {
  const harness = codexGlobalHarness()
  try {
    const options = { ...harness.options, model: '', config: codexModelConfig(['deepseek-v4.1-flash']) }
    writeFileSync(harness.path, 'model = "gpt-5.5"\n\n[projects."/tmp/x"]\ntrust_level = "trusted"\n')
    await applyCodexGlobal(harness.orca, options)
    assert.match(readFileSync(harness.path, 'utf8'), /^model = "pgs\/deepseek-v4\.1-flash"$/m)
    await restoreCodexGlobal(harness.orca)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "gpt-5\.5"$/m)
    assert.doesNotMatch(restored, /orca-router/)
    assert.doesNotMatch(restored, /model_reasoning_effort/)
  } finally {
    harness.cleanup()
  }
  // A model changed after the router wrote it is the person's: restore leaves it.
  const second = codexGlobalHarness()
  try {
    const options = { ...second.options, model: '', config: codexModelConfig(['deepseek-v4.1-flash']) }
    writeFileSync(second.path, 'model = "gpt-5.5"\n')
    await applyCodexGlobal(second.orca, options)
    writeFileSync(second.path, readFileSync(second.path, 'utf8')
      .replace('model = "pgs/deepseek-v4.1-flash"', 'model = "my-own-model"'))
    await restoreCodexGlobal(second.orca)
    const restored = readFileSync(second.path, 'utf8')
    assert.match(restored, /^model = "my-own-model"$/m)
    assert.doesNotMatch(restored, /orca-router/)
  } finally {
    second.cleanup()
  }
})

test('restoreCodexGlobal puts the original model back when Codex picked another router model', async () => {
  const harness = codexGlobalHarness()
  try {
    const options = { ...harness.options, model: '', config: codexModelConfig(['deepseek-v4.1-flash', 'deepseek-v4.1-pro']) }
    writeFileSync(harness.path, 'model = "gpt-5.5"\n')
    await applyCodexGlobal(harness.orca, options)
    writeFileSync(harness.path, readFileSync(harness.path, 'utf8')
      .replace('model = "pgs/deepseek-v4.1-flash"', 'model = "pgs/deepseek-v4.1-pro"'))
    await applyCodexGlobal(harness.orca, options)
    await restoreCodexGlobal(harness.orca)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "gpt-5\.5"$/m)
    assert.doesNotMatch(restored, /model_provider = "orca-router"/)
  } finally {
    harness.cleanup()
  }
})

test('applyCodexGlobal keeps the original backup across a Codex rewrite', async () => {
  const harness = codexGlobalHarness()
  try {
    writeFileSync(harness.path, [
      'model = "gpt-5.5"',
      'model_reasoning_effort = "xhigh"',
      '',
      '[subagents]',
      'model = "gpt-5.4-mini"',
      ''
    ].join('\n'))
    assert.equal(await applyCodexGlobal(harness.orca, harness.options), harness.path)
    assert.match(readFileSync(harness.path, 'utf8'), /# BEGIN Orca LLM Router managed profile/)
    assert.equal(harness.store.get('router.codexConfigBackup').keys.model, 'model = "gpt-5.5"')

    // Codex rewrites config.toml to record a project trust entry. Its writer
    // drops our block, and it also drops the top-level keys we replaced.
    writeFileSync(harness.path, [
      '[subagents]',
      'model = "gpt-5.4-mini"',
      '',
      '[projects."/tmp/new-project"]',
      'trust_level = "trusted"',
      ''
    ].join('\n'))
    await applyCodexGlobal(harness.orca, harness.options)
    const backup = harness.store.get('router.codexConfigBackup')
    assert.equal(backup.keys.model, 'model = "gpt-5.5"')
    assert.equal(backup.keys.model_reasoning_effort, 'model_reasoning_effort = "xhigh"')
    assert.match(readFileSync(harness.path, 'utf8'), /# BEGIN Orca LLM Router managed profile/)

    await restoreCodexGlobal(harness.orca)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "gpt-5.5"/m)
    assert.match(restored, /^model_reasoning_effort = "xhigh"/m)
    assert.match(restored, /\[projects\."\/tmp\/new-project"\]/)
    assert.equal(harness.store.has('router.codexConfigBackup'), false)
  } finally {
    harness.cleanup()
  }
})

test('restoreCodexGlobal restores original keys even after Codex drops the block', async () => {
  const harness = codexGlobalHarness()
  try {
    writeFileSync(harness.path, [
      'model = "gpt-5.5"',
      'model_reasoning_effort = "xhigh"',
      '',
      '[projects."/mnt/e/ecom"]',
      'trust_level = "trusted"',
      ''
    ].join('\n'))
    await applyCodexGlobal(harness.orca, harness.options)

    // Simulate a crash after Codex rewrote the file, so the managed block is
    // gone but the backup still holds the person's original values.
    writeFileSync(harness.path, [
      '[projects."/mnt/e/ecom"]',
      'trust_level = "trusted"',
      ''
    ].join('\n'))
    await restoreCodexGlobal(harness.orca)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "gpt-5.5"/m)
    assert.match(restored, /^model_reasoning_effort = "xhigh"/m)
    assert.match(restored, /\[projects\."\/mnt\/e\/ecom"\]/)
    assert.equal(harness.store.has('router.codexConfigBackup'), false)
  } finally {
    harness.cleanup()
  }
})

test('applyCodexGlobal merges a partial Codex rewrite with the original keys', async () => {
  const harness = codexGlobalHarness()
  try {
    writeFileSync(harness.path, [
      'model = "gpt-5.5"',
      'model_reasoning_effort = "xhigh"',
      '',
      '[projects."/mnt/e/ecom"]',
      'trust_level = "trusted"',
      ''
    ].join('\n'))
    await applyCodexGlobal(harness.orca, harness.options)

    // Codex keeps the model key but drops the reasoning key while rewriting.
    writeFileSync(harness.path, [
      'model = "gpt-5.5"',
      '',
      '[projects."/tmp/new-project"]',
      'trust_level = "trusted"',
      ''
    ].join('\n'))
    await applyCodexGlobal(harness.orca, harness.options)
    const backup = harness.store.get('router.codexConfigBackup')
    assert.equal(backup.keys.model, 'model = "gpt-5.5"')
    assert.equal(backup.keys.model_reasoning_effort, 'model_reasoning_effort = "xhigh"')

    await restoreCodexGlobal(harness.orca)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "gpt-5.5"/m)
    assert.match(restored, /^model_reasoning_effort = "xhigh"/m)
    assert.match(restored, /\[projects\."\/tmp\/new-project"\]/)
  } finally {
    harness.cleanup()
  }
})

test('restoreCodexGlobal uses the in-memory backup when storage is unavailable', async () => {
  const harness = codexGlobalHarness()
  try {
    writeFileSync(harness.path, [
      'model = "gpt-5.5"',
      'model_reasoning_effort = "xhigh"',
      '',
      '[projects."/mnt/e/ecom"]',
      'trust_level = "trusted"',
      ''
    ].join('\n'))
    await applyCodexGlobal(harness.orca, harness.options)

    // Orca tears down the worker's storage before deactivate runs.
    harness.orca.storage.get = async () => { throw new Error('host gone') }
    harness.orca.storage.delete = async () => { throw new Error('host gone') }
    await restoreCodexGlobal(harness.orca)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "gpt-5.5"/m)
    assert.match(restored, /^model_reasoning_effort = "xhigh"/m)
    assert.match(restored, /\[projects\."\/mnt\/e\/ecom"\]/)
  } finally {
    harness.cleanup()
  }
})

test('restoreCodexGlobal keeps user lines written after the managed provider block', async () => {
  const harness = codexGlobalHarness()
  try {
    writeFileSync(harness.path, [
      'model = "gpt-5.5"',
      '',
      '[subagents]',
      'model = "gpt-5.4-mini"',
      ''
    ].join('\n'))
    await applyCodexGlobal(harness.orca, harness.options)
    // The provider block is appended last, so anything a person (or Codex)
    // writes afterwards lives after its END marker. It must survive a restore.
    writeFileSync(harness.path, [
      readFileSync(harness.path, 'utf8').replace(/\n+$/, ''),
      '',
      '[projects."/tmp/added-later"]',
      'trust_level = "trusted"',
      ''
    ].join('\n'))
    await restoreCodexGlobal(harness.orca)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "gpt-5\.5"$/m)
    assert.match(restored, /\[projects\."\/tmp\/added-later"\]/)
    assert.match(restored, /^trust_level = "trusted"$/m)
    assert.doesNotMatch(restored, /orca-router/)
  } finally {
    harness.cleanup()
  }
})

test('restoreCodexGlobal leaves a managed block alone when no backup is available', async () => {
  const harness = codexGlobalHarness()
  try {
    // 2026-12-14: a test activated the worker against the real home with a fake
    // store, so the restore had a block to strip and nothing to put back. That
    // dropped the model pin and reasoning effort the block alone carried.
    writeFileSync(harness.path, buildCodexManagedConfig('', harness.options))
    const before = readFileSync(harness.path, 'utf8')
    assert.equal(await restoreCodexGlobal(harness.orca), false)
    assert.equal(readFileSync(harness.path, 'utf8'), before)
    assert.equal(harness.store.size, 0)
  } finally {
    harness.cleanup()
  }
})

test('a fallback record lets restore withdraw the managed block instead of leaving it stale', async () => {
  const harness = codexGlobalHarness()
  try {
    // applyCodexGlobal writes this when it finds our block but could not read
    // what the person had before it. Older versions left such a record behind
    // forever, so the block kept pointing at a closed gateway.
    harness.store.set('router.codexConfigBackup', {
      path: harness.path,
      keys: {},
      providerTable: null,
      appliedAt: new Date().toISOString(),
      fallback: true
    })
    writeFileSync(harness.path, buildCodexManagedConfig('', harness.options))
    assert.equal(await restoreCodexGlobal(harness.orca), true)
    assert.doesNotMatch(readFileSync(harness.path, 'utf8'), /orca-router/)
    assert.equal(harness.store.has('router.codexConfigBackup'), false)
  } finally {
    harness.cleanup()
  }
})

test('a fallback record leaves the model line alone because it cannot replace it', async () => {
  const harness = codexGlobalHarness()
  try {
    harness.store.set('router.codexConfigBackup', {
      path: harness.path,
      keys: {},
      providerTable: null,
      published: [],
      applied: {},
      appliedAt: new Date().toISOString(),
      fallback: true
    })
    writeFileSync(harness.path, buildCodexManagedConfig('model = "pgs/deepseek-v4.1-flash"\n', harness.options))
    assert.equal(await restoreCodexGlobal(harness.orca), true)
    const restored = readFileSync(harness.path, 'utf8')
    assert.match(restored, /^model = "pgs\/deepseek-v4\.1-flash"$/m)
    assert.doesNotMatch(restored, /orca-router/)
  } finally {
    harness.cleanup()
  }
})

test('applyCodexGlobal keeps a .orca-backup sidecar so a cleared store can still restore', async () => {
  const first = codexGlobalHarness()
  try {
    writeFileSync(first.path, 'model = "gpt-5.5"\n')
    await applyCodexGlobal(first.orca, first.options)
    assert.equal(readFileSync(`${first.path}.orca-backup`, 'utf8'), 'model = "gpt-5.5"\n')
  } finally {
    first.cleanup()
  }
  // A different config path is enough to make the in-memory backup irrelevant,
  // as it is after the worker restarts with an empty plugin store.
  const second = codexGlobalHarness()
  try {
    writeFileSync(second.path, buildCodexManagedConfig('', second.options))
    writeFileSync(`${second.path}.orca-backup`, 'model = "gpt-5.5"\nmodel_reasoning_effort = "xhigh"\n')
    assert.equal(await restoreCodexGlobal(second.orca), true)
    const restored = readFileSync(second.path, 'utf8')
    assert.match(restored, /^model = "gpt-5\.5"$/m)
    assert.match(restored, /^model_reasoning_effort = "xhigh"$/m)
    assert.doesNotMatch(restored, /orca-router/)
    assert.equal(existsSync(`${second.path}.orca-backup`), false)
  } finally {
    second.cleanup()
  }
})

test('a fresh install keeps an empty .orca-backup so a cleared store can still withdraw the block', async () => {
  const first = codexGlobalHarness()
  try {
    // No ~/.codex/config.toml exists yet.
    await applyCodexGlobal(first.orca, first.options)
    assert.match(readFileSync(first.path, 'utf8'), /orca-router/)
    assert.equal(readFileSync(`${first.path}.orca-backup`, 'utf8'), '')
  } finally {
    first.cleanup()
  }
  // A worker with an empty store sees only the sidecar: the block held no
  // values of the person's, so stripping it is the whole restore.
  const second = codexGlobalHarness()
  try {
    writeFileSync(second.path, buildCodexManagedConfig('', second.options))
    writeFileSync(`${second.path}.orca-backup`, '')
    assert.equal(await restoreCodexGlobal(second.orca), true)
    assert.doesNotMatch(readFileSync(second.path, 'utf8'), /orca-router/)
    assert.equal(existsSync(`${second.path}.orca-backup`), false)
  } finally {
    second.cleanup()
  }
})

test('restoreCodexGlobal does not create an empty config.toml for a stale record', async () => {
  const harness = codexGlobalHarness()
  try {
    harness.store.set('router.codexConfigBackup', {
      path: harness.path,
      keys: {},
      providerTable: null,
      appliedAt: new Date().toISOString(),
      fallback: true
    })
    assert.equal(await restoreCodexGlobal(harness.orca), false)
    assert.equal(existsSync(harness.path), false)
    assert.equal(harness.store.has('router.codexConfigBackup'), false)
  } finally {
    harness.cleanup()
  }
})

test('a pre-existing managed block records an empty .orca-backup so a cleared store can restore', async () => {
  const first = codexGlobalHarness()
  try {
    writeFileSync(first.path, buildCodexManagedConfig('', first.options))
    await applyCodexGlobal(first.orca, first.options)
    // No record of what the person had before our block: the fallback record
    // says so, and the sidecar says there is nothing of theirs to put back.
    assert.equal(first.store.get('router.codexConfigBackup').fallback, true)
    assert.equal(readFileSync(`${first.path}.orca-backup`, 'utf8'), '')
  } finally {
    first.cleanup()
  }
  const second = codexGlobalHarness()
  try {
    writeFileSync(second.path, buildCodexManagedConfig('', second.options))
    writeFileSync(`${second.path}.orca-backup`, '')
    assert.equal(await restoreCodexGlobal(second.orca), true)
    assert.doesNotMatch(readFileSync(second.path, 'utf8'), /orca-router/)
    assert.equal(existsSync(`${second.path}.orca-backup`), false)
  } finally {
    second.cleanup()
  }
})

test('normalizeResponsesCustomTools turns grammar tools into text for third-party providers', () => {
  const body = {
    model: 'm',
    tools: [
      { type: 'custom', name: 'apply_patch', format: { type: 'grammar', syntax: 'lark', definition: 'start: x' } },
      { type: 'function', name: 'shell', parameters: { type: 'object' } }
    ]
  }
  const normalized = normalizeResponsesCustomTools(body)
  assert.deepEqual(normalized.tools[0].format, { type: 'text' })
  assert.deepEqual(normalized.tools[1], body.tools[1])
  // Grammar-capable providers keep the original tool definition.
  assert.equal(normalizeResponsesCustomTools(body, { supportsGrammar: true }), body)
  // Bodies without grammar tools are returned untouched.
  const plain = { tools: [{ type: 'function', name: 'shell' }] }
  assert.equal(normalizeResponsesCustomTools(plain), plain)
})

test('mergeOpenCodeConfig replaces CCR and repoints its model references', () => {
  const config = testConfig({ aliases: { fast: 'deepseek/deepseek-chat' } })
  const { document: generated } = buildOpenCodeConfig(config, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  const existing = {
    $schema: 'https://opencode.ai/config.json',
    model: 'claude-code-router/anthropic/claude-sonnet-4-20250514',
    small_model: 'claude-code-router/retired-model',
    agents: {
      title: { model: { providerID: 'claude-code-router', model: 'openai/gpt-4o' } },
      other: { model: { providerID: 'pgs', model: 'keep-me' } }
    },
    mcp: { servers: { docs: { type: 'remote', url: 'https://example.com/mcp' } } },
    provider: {
      'claude-code-router': { name: 'Claude Code Router', options: {} },
      keep: { name: 'Keep', options: { baseURL: 'https://keep.example.com/v1' } }
    }
  }
  const merged = mergeOpenCodeConfig(existing, generated)
  assert.equal(merged.provider['claude-code-router'], undefined)
  assert.deepEqual(merged.provider.keep, existing.provider.keep)
  assert.equal(merged.provider['orca-router'].options.baseURL, 'http://127.0.0.1:18080/v1')
  // Known targets keep their model; unknown ones fall back to the router default.
  assert.equal(merged.model, 'orca-router/anthropic/claude-sonnet-4-20250514')
  assert.equal(merged.small_model, 'orca-router/anthropic/claude-sonnet-4-20250514')
  assert.deepEqual(merged.agents.title.model, { providerID: 'orca-router', model: 'openai/gpt-4o' })
  assert.deepEqual(merged.agents.other.model, { providerID: 'pgs', model: 'keep-me' })
  assert.deepEqual(merged.mcp, existing.mcp)
  // The caller's document is untouched (the sync merges a clone).
  assert.ok(existing.provider['claude-code-router'])
})

test('mergeOpenCodeConfig does not invent a model for the user', () => {
  const config = testConfig()
  const { document: generated } = buildOpenCodeConfig(config, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  const existing = {
    $schema: 'https://opencode.ai/config.json',
    mcp: { servers: { docs: { type: 'remote', url: 'https://example.com/mcp' } } },
    provider: {}
  }
  const merged = mergeOpenCodeConfig(existing, generated)
  assert.equal(merged.model, undefined)
  assert.equal(merged.small_model, undefined)
})

test('mergeOpenCodeConfig drops a stale orca-router model pin', () => {
  const config = testConfig()
  const { document: generated } = buildOpenCodeConfig(config, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  const existing = {
    $schema: 'https://opencode.ai/config.json',
    model: 'orca-router/retired/model',
    small_model: 'orca-router/deepseek/deepseek-chat',
    provider: {}
  }
  const merged = mergeOpenCodeConfig(existing, generated)
  assert.equal(merged.model, undefined, 'a removed router model pin is dropped')
  assert.equal(merged.small_model, 'orca-router/deepseek/deepseek-chat', 'a live router model pin stays')
})

test('buildAgentLaunchEnv does not fall back to a router default model', () => {
  const config = testConfig({
    defaultModel: 'anthropic/claude-sonnet-4-20250514',
    agentProfiles: [
      { agent: 'claude', name: 'Claude Code', model: '', enabled: true, scope: 'system-default', env: {} }
    ]
  })
  const { env, model } = buildAgentLaunchEnv(config, 'claude', {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router'
  })
  assert.equal(model, '')
  assert.equal(env.ANTHROPIC_MODEL, undefined)
  assert.equal(env.OPENAI_MODEL, undefined)
  assert.equal(env.MODEL, undefined)
})

test('buildCodexManagedConfig leaves the user model untouched when no pin is given', () => {
  const base = 'http://127.0.0.1:18080'
  const original = [
    'model = "gpt-5.5"',
    'model_reasoning_effort = "xhigh"',
    '',
    '[projects."/tmp/new-project"]',
    'trust_level = "trusted"',
    ''
  ].join('\n')
  const options = { base, token: 'orca-router', catalogPath: '/tmp/orca-llm-router/codex-models.json' }
  const managed = buildCodexManagedConfig(original, options)
  // The user's own keys survive and the block adds routing only.
  assert.equal((managed.match(/^model = "gpt-5\.5"$/gm) ?? []).length, 1)
  assert.equal((managed.match(/^model_reasoning_effort = "xhigh"$/gm) ?? []).length, 1)
  assert.doesNotMatch(managed, /^model_reasoning_effort = "high"$/m)
  assert.match(managed, /model_provider = "orca-router"/)
  assert.match(managed, /model_catalog_json = "\/tmp\/orca-llm-router\/codex-models\.json"/)
  // Re-applying is idempotent.
  assert.equal(buildCodexManagedConfig(managed, options), managed)
})

// An SSE body that emits each frame after its own delay. Used to prove the
// gateway forwards the first translated event before the upstream ends.
function scriptedSseResponse(frames) {
  const encoder = new TextEncoder()
  let index = 0
  return new Response(new ReadableStream({
    async pull(controller) {
      const frame = frames[index]
      if (!frame) {
        controller.close()
        return
      }
      index++
      if (frame.delayMs) await new Promise((resolve) => setTimeout(resolve, frame.delayMs))
      controller.enqueue(encoder.encode(frame.data))
    }
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function parseSseFrames(body) {
  return body.split('\n\n')
    .map((frame) => frame.split('\n').find((line) => line.startsWith('data:')))
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line.slice(5).trim()) } catch { return null }
    })
    .filter(Boolean)
}

// Costs come from the runtime models.dev catalog; tests inject a tiny one.
const testPriceCatalog = createPriceCatalog(priceEntriesFromModelsDev({
  deepseek: { models: { 'deepseek-chat': { cost: { input: 0.29, output: 1.16, cache_read: 0.29, reasoning: 1.16 } } } },
  anthropic: { models: { 'claude-sonnet-4-20250514': { cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 } } } },
  openai: { models: { 'gpt-4o': { cost: { input: 2.5, output: 10, cache_read: 1.25, cache_write: 2.5 } } } }
}))

async function withSidecar(config, fetchImpl, fn, secrets = {}, options = {}) {
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: (key) => secrets[key] ?? null,
    fetchImpl,
    getPriceCatalog: () => testPriceCatalog,
    onLog: () => {},
    ...options
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  const base = `http://127.0.0.1:${addr.port}`
  try {
    await fn(base, sidecar)
  } finally {
    await sidecar.stop()
  }
}

test('a start rejected synchronously does not wedge the next start', async () => {
  const sidecar = createSidecar({
    getConfig: () => testConfig(),
    getSecret: () => null,
    fetchImpl: async () => { throw new Error('unused') },
    onLog: () => {}
  })
  try {
    await assert.rejects(() => sidecar.start('127.0.0.1', -1))
    const addr = await sidecar.start('127.0.0.1', 0)
    assert.ok(addr && addr.port > 0)
  } finally {
    await sidecar.stop()
  }
})

test('stop() drops sockets that keep an in-flight request open', async () => {
  let started
  const requestStarted = new Promise((resolve) => { started = resolve })
  const sidecar = createSidecar({
    getConfig: () => testConfig(),
    getSecret: () => null,
    fetchImpl: () => {
      started()
      return new Promise(() => {}) // an upstream that never answers
    },
    onLog: () => {}
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  const pending = fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
  }).then((res) => res.text()).catch(() => '')
  await requestStarted
  const at = Date.now()
  await sidecar.stop()
  assert.ok(Date.now() - at < 1500, `stop() waited ${Date.now() - at}ms for an in-flight request`)
  assert.equal(sidecar.status().running, false)
  await pending
})

test('a server started while an older stop drains keeps its own sockets', async () => {
  let calls = 0
  let firstEntered, thirdEntered
  const firstStarted = new Promise((resolve) => { firstEntered = resolve })
  const thirdStarted = new Promise((resolve) => { thirdEntered = resolve })
  const completion = {
    id: 'chatcmpl-grace', object: 'chat.completion', created: 0, model: 'deepseek-chat',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
  }
  const sidecar = createSidecar({
    getConfig: () => testConfig(),
    getSecret: () => null,
    fetchImpl: async () => {
      calls += 1
      if (calls === 1) {
        firstEntered()
        return new Promise(() => {})
      }
      if (calls === 3) {
        thirdEntered()
        return new Promise(() => {})
      }
      await new Promise((resolve) => setTimeout(resolve, 800))
      return new Response(JSON.stringify(completion), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    onLog: () => {}
  })
  const body = JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
  const send = (port) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body
  })
  const a = await sidecar.start('127.0.0.1', 0)
  const hanging = send(a.port).then((res) => res.text()).catch(() => '')
  await firstStarted
  const stopA = sidecar.stop()
  const b = await sidecar.start('127.0.0.1', 0)
  const res = await send(b.port)
  assert.equal(res.status, 200, 'the new server outlives the old stop grace')
  await res.text()
  // Hold a request open on the new server so its own stop has to drain, then
  // a concurrent second stop must wait for that drain, not return at once.
  const hanging2 = send(b.port).then((r) => r.text()).catch(() => '')
  await thirdStarted
  const at = Date.now()
  const stop1 = sidecar.stop()
  const stop2 = sidecar.stop()
  await stop2
  assert.ok(Date.now() - at >= 400, `a concurrent stop returned after ${Date.now() - at}ms`)
  assert.equal(sidecar.status().running, false)
  await Promise.all([stopA, stop1, hanging, hanging2])
})

test('provider health normalization clamps its bounds', () => {
  assert.deepEqual(normalizeProviderHealth(), { enabled: false, smoothing: 0.3, staleMs: 300_000 })
  assert.deepEqual(normalizeProviderHealth({ enabled: true, smoothing: 5, staleMs: 1 }), { enabled: true, smoothing: 0.9, staleMs: 30_000 })
})

test('rankProviderTargets orders fastest healthy first and keeps failure last', () => {
  const target = (name) => ({ provider: { name }, model: 'm' })
  const targets = [target('slow'), target('fast'), target('broken')]
  const health = new Map([
    ['slow', { latencyMs: 900, samples: 5, failures: 0, lastSuccessAt: 1000 }],
    ['fast', { latencyMs: 120, samples: 5, failures: 0, lastSuccessAt: 1000 }],
    ['broken', { latencyMs: 100, samples: 5, failures: 3, lastSuccessAt: 1000, lastFailureAt: 2000 }]
  ])
  const ranked = rankProviderTargets({
    targets,
    health,
    config: { circuitBreaker: { failureThreshold: 3 } },
    enabled: true,
    timestamp: 2500
  })
  assert.deepEqual(ranked.map((item) => item.provider.name), ['fast', 'slow', 'broken'])
})

test('rankProviderTargets honors an open circuit and a live session pin', () => {
  const target = (name) => ({ provider: { name }, model: 'm' })
  const targets = [target('a'), target('b')]
  const health = new Map([
    ['a', { latencyMs: 100, samples: 4, failures: 0, lastSuccessAt: 1000 }],
    ['b', { latencyMs: 400, samples: 4, failures: 0, lastSuccessAt: 1000 }]
  ])
  const config = {
    circuitBreaker: { failureThreshold: 3, cooldownMs: 60_000 },
    scheduler: { cacheAffinity: true, cacheAffinityTtlMs: 600_000 }
  }
  const open = new Map([['a', { state: 'open', openUntil: 90_000 }]])
  assert.deepEqual(
    rankProviderTargets({ targets, health, circuits: open, config, enabled: true, timestamp: 10_000 }).map((item) => item.provider.name),
    ['b', 'a']
  )
  assert.deepEqual(
    rankProviderTargets({ targets, health, affinity: { provider: 'b', at: 9_000 }, config, enabled: true, timestamp: 10_000 }).map((item) => item.provider.name),
    ['b', 'a']
  )
})

test('rankProviderTargets only ranks when explicitly enabled', () => {
  const target = (name) => ({ provider: { name }, model: 'm' })
  const targets = [target('slow'), target('fast')]
  const health = new Map([
    ['slow', { latencyMs: 900, samples: 5, failures: 0, lastSuccessAt: 1000 }],
    ['fast', { latencyMs: 120, samples: 5, failures: 0, lastSuccessAt: 1000 }]
  ])
  assert.deepEqual(
    rankProviderTargets({ targets, health, config: {}, enabled: true, timestamp: 2000 }).map((item) => item.provider.name),
    ['fast', 'slow'],
    'a fastest route ranks its targets'
  )
  assert.deepEqual(
    rankProviderTargets({ targets, health, config: {}, enabled: false, timestamp: 2000 }).map((item) => item.provider.name),
    ['slow', 'fast'],
    'an ordered route keeps its listed order'
  )
  assert.deepEqual(
    rankProviderTargets({ targets, health, config: {}, timestamp: 2000 }).map((item) => item.provider.name),
    ['slow', 'fast'],
    'ranking is off unless a route opts in'
  )
})

test('a fastest route tries the healthiest provider first', async () => {
  const slow = { name: 'slow', baseUrl: 'https://slow.example.test/v1', protocols: ['openai'], models: [{ id: 'shared-model' }], keys: [] }
  const fast = { name: 'fast', baseUrl: 'https://fast.example.test/v1', protocols: ['openai'], models: [{ id: 'shared-model' }], keys: [] }
  const config = testConfig({
    providers: [slow, fast],
    routes: [{
      name: 'shared-model',
      targets: [
        { provider: 'slow', model: 'shared-model' },
        { provider: 'fast', model: 'shared-model' }
      ],
      strategy: 'fastest'
    }]
  })
  const calls = []
  await withSidecar(config, async (url) => {
    calls.push(String(url))
    return new Response(JSON.stringify({ id: 'r1', model: 'shared-model', choices: [{ message: { content: 'hi' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }, async (base, sidecar) => {
    // Prime both providers the way a manual speed test does.
    sidecar.recordProbes([
      { provider: 'slow', ok: true, latencyMs: 900 },
      { provider: 'fast', ok: true, latencyMs: 100 }
    ])
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'shared-model', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.match(calls[0], /fast\.example\.test/, 'the faster provider is tried first')
    assert.equal(sidecar.logs[0].resolvedProvider, 'fast')
    const health = sidecar.status().providers.find((provider) => provider.name === 'fast').health
    assert.equal(health.state, 'healthy')
    assert.ok(health.latencyMs != null)
  })
})

test('an ordered route keeps its listed order despite faster health', async () => {
  const slow = { name: 'slow', baseUrl: 'https://slow.example.test/v1', protocols: ['openai'], models: [{ id: 'shared-model' }], keys: [] }
  const fast = { name: 'fast', baseUrl: 'https://fast.example.test/v1', protocols: ['openai'], models: [{ id: 'shared-model' }], keys: [] }
  const config = testConfig({
    providers: [slow, fast],
    routes: [{
      name: 'shared-model',
      targets: [
        { provider: 'slow', model: 'shared-model' },
        { provider: 'fast', model: 'shared-model' }
      ],
      strategy: 'ordered'
    }]
  })
  const calls = []
  await withSidecar(config, async (url) => {
    calls.push(String(url))
    return new Response(JSON.stringify({ id: 'r1', model: 'shared-model', choices: [{ message: { content: 'hi' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }, async (base, sidecar) => {
    sidecar.recordProbes([
      { provider: 'slow', ok: true, latencyMs: 900 },
      { provider: 'fast', ok: true, latencyMs: 100 }
    ])
    await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'shared-model', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.match(calls[0], /slow\.example\.test/, 'the configured order is kept')
  })
})

test('normalizes Codex grammar custom tools for a third-party responses provider', async () => {
  const responsesConfig = (supportsCustomToolGrammar) => testConfig({
    providers: [{
      name: 'responses',
      baseUrl: 'https://responses.example.test/v1',
      protocols: ['responses'],
      models: [{ id: 'm' }],
      keys: [],
      ...(supportsCustomToolGrammar ? { supportsCustomToolGrammar: true } : {})
    }],
    defaultModel: 'responses/m'
  })
  const body = {
    model: 'responses/m',
    input: 'hi',
    tools: [{ type: 'custom', name: 'apply_patch', format: { type: 'grammar', syntax: 'lark', definition: 'start: x' } }]
  }
  let seen
  await withSidecar(responsesConfig(false), async (url, init) => {
    seen = JSON.parse(init.body)
    return new Response(JSON.stringify({
      id: 'resp_1',
      object: 'response',
      status: 'completed',
      output: [{ type: 'custom_tool_call', id: 'call_1', call_id: 'call_1', name: 'apply_patch', input: '*** Begin Patch\n' }],
      usage: { input_tokens: 1, output_tokens: 1 }
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    assert.equal(res.status, 200)
    assert.deepEqual(seen.tools[0].format, { type: 'text' })
    const payload = await res.json()
    assert.equal(payload.output[0].type, 'custom_tool_call')
  })

  await withSidecar(responsesConfig(true), async (url, init) => {
    seen = JSON.parse(init.body)
    return new Response(JSON.stringify({ id: 'resp_2', object: 'response', status: 'completed', output: [], usage: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }, async (base) => {
    const res = await fetch(`${base}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    assert.equal(res.status, 200)
    assert.equal(seen.tools[0].format.type, 'grammar')
  })
})

test('chat completions sent to a responses-only provider translate both request and response', async () => {
  const config = testConfig({
    providers: [{
      name: 'responses',
      baseUrl: 'https://responses.example.test/v1',
      protocols: ['responses'],
      models: [{ id: 'm' }],
      keys: []
    }],
    defaultModel: 'responses/m'
  })
  let seen
  await withSidecar(config, async (url, init) => {
    seen = { url, body: JSON.parse(init.body) }
    return new Response(JSON.stringify({
      id: 'resp_1',
      object: 'response',
      status: 'completed',
      output: [{ type: 'message', id: 'msg_1', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] }],
      usage: { input_tokens: 7, output_tokens: 3 }
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'responses/m', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.match(seen.url, /\/v1\/responses$/)
    assert.equal(seen.body.input[0].content[0].text, 'hi')
    assert.equal(seen.body.messages, undefined)
    const payload = await res.json()
    assert.equal(payload.choices[0].message.content, 'hello')
    assert.equal(payload.usage.prompt_tokens, 7)
  })
})

test('proxies chat completions directly to the resolved provider and logs the route', async () => {
  const seen = []
  await withSidecar(testConfig(), async (url, init) => {
    seen.push({ url, init })
    return new Response(
      JSON.stringify({ id: 'r1', model: 'deepseek-chat', choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.equal(seen.length, 1)
    assert.match(seen[0].url, /api\.deepseek\.com\/chat\/completions/)
    assert.equal(sidecar.logs.length, 1)
    assert.equal(sidecar.logs[0].resolvedProvider, 'deepseek')
    assert.equal(sidecar.logs[0].route, null)
    assert.equal(sidecar.logs[0].requestModel, 'deepseek/deepseek-chat')
    assert.equal(sidecar.logs[0].stream, false)
    // The provider must receive its own bare model id, not the routing prefix.
    assert.equal(JSON.parse(seen[0].init.body).model, 'deepseek-chat')
    // Usage and the resolved model are recorded after the body is read.
    assert.equal(sidecar.logs[0].resolvedModel, 'deepseek-chat')
    assert.deepEqual(sidecar.logs[0].tokens, { input: 7, output: 3, cache: 0 })
    const usage = sidecar.usage()
    assert.equal(usage.totalTokens, 10)
    assert.deepEqual(usage.byModel, [{ model: 'deepseek-chat', count: 1 }])
  })
})

test('spend is attributed to the requested route, agent and key across a failover', async () => {
  const config = testConfig({
    providers: [
      anthropicProvider,
      { ...deepseekProvider, keys: [{ id: 'backup-key', secretKey: 'backup-secret', enabled: true }] }
    ],
    routes: [{
      name: 'backup-route',
      targets: [
        { provider: 'anthropic', model: 'claude-sonnet-4-20250514' },
        { provider: 'deepseek', model: 'deepseek-chat' }
      ],
      strategy: 'ordered',
      retries: 0
    }]
  })
  const completion = {
    id: 'chatcmpl-failover', object: 'chat.completion', created: 0, model: 'deepseek-chat',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }
  }
  await withSidecar(
    config,
    async (url) => url.includes('anthropic.com')
      ? new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } })
      : new Response(JSON.stringify(completion), { status: 200, headers: { 'content-type': 'application/json' } }),
    async (base, sidecar) => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-orca-agent': 'Claude Code', 'user-agent': 'node' },
        body: JSON.stringify({ model: 'backup-route', messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal(res.status, 200)
      const entry = sidecar.logs[0]
      assert.equal(entry.route, 'backup-route', 'the requested route is kept even though the backup served it')
      assert.equal(entry.agent, 'claude-code')
      assert.equal(entry.credential, 'backup-key')
      assert.equal(entry.failedOver, true)
      assert.match(entry.attempts.at(-1), /deepseek/)

      const usage = sidecar.usage()
      assert.equal(usage.byRoute.length, 1)
      assert.equal(usage.byRoute[0].route, 'backup-route')
      assert.equal(usage.byRoute[0].requests, 1)
      assert.equal(usage.byRoute[0].failovers, 1)
      assert.equal(usage.byRoute[0].tokens, 1100)
      assert.ok(usage.byRoute[0].cost > 0)
      assert.equal(usage.byAgent[0].agent, 'claude-code')
      assert.ok(Math.abs(usage.byAgent[0].cost - usage.byRoute[0].cost) < 1e-12)
      assert.equal(usage.byKey[0].credential, 'backup-key')
      assert.ok(Math.abs(usage.byKey[0].cost - usage.byRoute[0].cost) < 1e-12)
    },
    { 'backup-secret': 'sk-test' }
  )
})

test('usage buckets tokens and cost by local day and by provider', async () => {
  let clock = new Date(2026, 10, 20, 10, 0, 0).getTime()
  const sidecar = createSidecar({
    getConfig: () => testConfig(),
    getSecret: () => null,
    getPriceCatalog: () => testPriceCatalog,
    fetchImpl: async () => new Response(JSON.stringify({
      id: 'chatcmpl-day', object: 'chat.completion', created: 0, model: 'deepseek-chat',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
    now: () => clock,
    onLog: () => {}
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    const base = `http://127.0.0.1:${addr.port}`
    const send = async () => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal(res.status, 200)
      await res.text()
    }
    await send()
    clock = new Date(2026, 10, 21, 9, 0, 0).getTime()
    await send()

    const usage = sidecar.usage({ window: '7d', now: clock })
    assert.deepEqual(usage.daily.map((day) => day.day), ['2026-11-20', '2026-11-21'])
    assert.equal(usage.daily[0].requests, 1)
    assert.equal(usage.daily[0].input, 1000)
    assert.equal(usage.daily[0].output, 100)
    assert.ok(usage.daily[0].cost > 0)
    assert.equal(usage.daily[1].input, 1000)
    assert.equal(usage.cachedTokens, 0)
    assert.equal(usage.uncachedTokens, 2200)
    assert.equal(usage.modelUsage.length, 1)
    assert.equal(usage.modelUsage[0].model, 'deepseek-chat')
    assert.equal(usage.modelUsage[0].requests, 2)
    assert.equal(usage.modelUsage[0].input, 2000)
    assert.equal(usage.modelUsage[0].output, 200)
    assert.equal(usage.byProviderSpend[0].provider, 'deepseek')
    assert.equal(usage.byProviderSpend[0].requests, 2)
    assert.equal(usage.byProviderSpend[0].tokens, 2200)
    assert.ok(Math.abs(usage.byProviderSpend[0].cost - usage.daily[0].cost - usage.daily[1].cost) < 1e-12)
  } finally {
    await sidecar.stop()
  }
})

test('usage supports a rolling 1h window', async () => {
  let clock = new Date(2026, 10, 20, 10, 0, 0).getTime()
  const sidecar = createSidecar({
    getConfig: () => testConfig(),
    getSecret: () => null,
    fetchImpl: async () => new Response(JSON.stringify({
      id: 'chatcmpl-1h', object: 'chat.completion', created: 0, model: 'deepseek-chat',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
    now: () => clock,
    onLog: () => {}
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    const base = `http://127.0.0.1:${addr.port}`
    const send = async () => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal(res.status, 200)
      await res.text()
    }
    await send()
    clock += 2 * 3_600_000
    await send()
    const usage = sidecar.usage({ window: '1h', now: clock })
    assert.equal(usage.requests, 1, 'the two-hour-old request falls outside the 1h window')
    assert.equal(usage.inputTokens, 10)
    assert.equal(sidecar.usage({ window: '24h', now: clock }).requests, 2, '24h stays available for older callers')
  } finally {
    await sidecar.stop()
  }
})

test('prices a request from the catalog and flags unpriced models', async () => {
  const completion = (cached) => ({
    id: 'chatcmpl-test', object: 'chat.completion', created: 0, model: 'deepseek-chat',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100,
      ...(cached ? { prompt_tokens_details: { cached_tokens: 500 } } : {})
    }
  })
  await withSidecar(testConfig(), async () => new Response(JSON.stringify(completion(true)), {
    status: 200, headers: { 'content-type': 'application/json' }
  }), async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.equal(sidecar.logs[0].priceSource, 'catalog')
    // prompt_tokens includes the 500 cached tokens: 500 billed input + 100
    // output + 500 cached reads at deepseek-chat's listed rates.
    assert.ok(Math.abs(sidecar.logs[0].cost - (500 * 0.29 + 100 * 1.16 + 500 * 0.29) / 1e6) < 1e-12)
    assert.deepEqual(sidecar.logs[0].tokens, { input: 1000, output: 100, cache: 500, cacheRead: 500 })
    assert.equal(sidecar.usage().unpricedRequests, 0)
  })
  const unpricedProvider = {
    name: 'unknown-vendor',
    baseUrl: 'https://example.test/v1',
    protocols: ['openai'],
    models: [{ id: 'not-in-the-catalog-xyz' }],
    keys: []
  }
  await withSidecar(testConfig({ providers: [unpricedProvider] }), async () => new Response(JSON.stringify(completion(false)), {
    status: 200, headers: { 'content-type': 'application/json' }
  }), async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'unknown-vendor/not-in-the-catalog-xyz', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.equal(sidecar.logs[0].priceSource, null)
    assert.equal(sidecar.logs[0].cost, null)
    assert.equal(sidecar.usage().unpricedRequests, 1)
  })
})

test('prices preset providers by preset id and never prices custom providers from models.dev', async () => {
  const completion = {
    id: 'chatcmpl-preset', object: 'chat.completion', created: 0, model: 'deepseek-chat',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }
  }
  const reply = () => new Response(JSON.stringify(completion), { status: 200, headers: { 'content-type': 'application/json' } })
  const send = (base, model) => fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] })
  })

  // A renamed preset provider is still priced by its preset id, not its name.
  const renamed = { ...deepseekProvider, name: 'my-gateway' }
  await withSidecar(testConfig({ providers: [renamed] }), reply, async (base, sidecar) => {
    const res = await send(base, 'my-gateway/deepseek-chat')
    assert.equal(res.status, 200)
    assert.equal(sidecar.logs[0].priceSource, 'catalog')
    assert.ok(sidecar.logs[0].cost > 0)
  })

  // A custom provider whose name happens to match a models.dev id is not
  // priced from models.dev: only preset providers are.
  const custom = { ...deepseekProvider, type: 'custom', preset: undefined, name: 'deepseek' }
  await withSidecar(testConfig({ providers: [custom] }), reply, async (base, sidecar) => {
    const res = await send(base, 'deepseek/deepseek-chat')
    assert.equal(res.status, 200)
    assert.equal(sidecar.logs[0].priceSource, null)
    assert.equal(sidecar.logs[0].cost, null)
    assert.equal(sidecar.usage().unpricedRequests, 1)
  })
})

test('a model entry cost prices a custom provider model and provider.pricing still wins', async () => {
  const completion = {
    id: 'chatcmpl-model-cost', object: 'chat.completion', created: 0, model: 'model-cost',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }
  }
  const reply = () => new Response(JSON.stringify(completion), { status: 200, headers: { 'content-type': 'application/json' } })
  const send = (base, model) => fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] })
  })

  // The model's own cost uses the models.dev / OpenCode shape.
  const provider = {
    name: 'local-vendor',
    baseUrl: 'https://example.test/v1',
    protocols: ['openai'],
    keys: [],
    models: [{ id: 'model-cost', cost: { input: 1, output: 2, cache_read: 0.5 } }]
  }
  await withSidecar(testConfig({ providers: [provider] }), reply, async (base, sidecar) => {
    const res = await send(base, 'local-vendor/model-cost')
    assert.equal(res.status, 200)
    assert.equal(sidecar.logs[0].priceSource, 'model')
    assert.ok(Math.abs(sidecar.logs[0].cost - (1000 * 1 + 100 * 2) / 1e6) < 1e-12)
    assert.equal(sidecar.usage().unpricedRequests, 0)
  })

  // An explicit provider.pricing entry still beats the model cost.
  const override = {
    ...provider,
    pricing: { 'model-cost': { inputUsdPerMillionTokens: 5, outputUsdPerMillionTokens: 6 } }
  }
  await withSidecar(testConfig({ providers: [override] }), reply, async (base, sidecar) => {
    const res = await send(base, 'local-vendor/model-cost')
    assert.equal(res.status, 200)
    assert.equal(sidecar.logs[0].priceSource, 'override')
    assert.ok(Math.abs(sidecar.logs[0].cost - (1000 * 5 + 100 * 6) / 1e6) < 1e-12)
  })
})

test('records usage from a same-protocol streaming response', async () => {
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":11,"output_tokens":0}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  ].join('')
  await withSidecar(testConfig(), async () => new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  }), async (base, sidecar) => {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'anthropic/claude-sonnet-4-20250514', max_tokens: 8, stream: true, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.match(await res.text(), /message_start/)
    assert.deepEqual(sidecar.logs[0].tokens, { input: 11, output: 2, cache: 0 })
    assert.equal(sidecar.logs[0].stream, true)
    assert.equal(sidecar.usage().totalTokens, 13)
  })
})

test('records a streaming request even when the provider sends no usage', async () => {
  const config = pooledConfig([{ id: 'primary', secretKey: 'deepseek-key-1', enabled: true }])
  const sse = 'data: {"id":"r1","choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
  await withSidecar(
    config,
    async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    async (base, sidecar) => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'deepseek/deepseek-chat', stream: true, messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal(res.status, 200)
      await res.text()
      const key = sidecar.status().providers.find((provider) => provider.name === 'deepseek').keyUsage[0]
      assert.equal(key.requests.day, 1, 'the request is counted without a usage block')
      assert.equal(key.tokens.day, 0, 'unknown tokens stay zero')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('resolves an alias and forwards the provider bare model', async () => {
  const config = testConfig({ aliases: { fast: 'deepseek/deepseek-chat' } })
  let forwarded = null
  await withSidecar(config, async (url, init) => {
    forwarded = JSON.parse(init.body).model
    return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'hi' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fast', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.equal(forwarded, 'deepseek-chat')
  })
})

test('translates Anthropic messages to an OpenAI provider', async () => {
  await withSidecar(testConfig(), async (url, init) => {
    assert.match(url, /api\.deepseek\.com\/chat\/completions/)
    const payload = JSON.parse(init.body)
    assert.equal(payload.model, 'deepseek-chat')
    assert.equal(payload.messages[0].role, 'system')
    return new Response(
      JSON.stringify({ id: 'r1', model: 'deepseek-chat', choices: [{ message: { content: 'translated' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }, async (base) => {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', system: 'be brief', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    const json = await res.json()
    assert.equal(json.type, 'message')
    assert.equal(json.content[0].text, 'translated')
  })
})

test('falls back to a synthesized Anthropic stream when a cross-protocol provider ignores stream', async () => {
  let forwarded = null
  await withSidecar(testConfig(), async (url, init) => {
    forwarded = JSON.parse(init.body)
    return new Response(JSON.stringify({
      id: 'r1',
      model: 'deepseek-chat',
      choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2 }
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', max_tokens: 8, stream: true, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
    const body = await res.text()
    assert.match(body, /hello/)
    // The request asks for a stream; a provider that answers with plain JSON
    // is still translated, but only once its body is complete.
    assert.equal(forwarded.stream, true)
    assert.equal(forwarded.model, 'deepseek-chat')
    assert.deepEqual(sidecar.logs[0].tokens, { input: 4, output: 2, cache: 0 })
  })
})

test('streams a cross-protocol Anthropic response before the upstream ends', async () => {
  const encoder = (payload) => `data: ${JSON.stringify(payload)}\n\n`
  const frames = [
    { data: encoder({ id: 'r1', choices: [{ index: 0, delta: { role: 'assistant', content: 'Hel' } }] }) },
    { delayMs: 400, data: encoder({ id: 'r1', choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: 'stop' }] }) },
    { data: encoder({ id: 'r1', choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }) },
    { data: 'data: [DONE]\n\n' }
  ]
  let forwarded = null
  await withSidecar(testConfig(), async (url, init) => {
    assert.match(url, /api\.deepseek\.com\/chat\/completions/)
    forwarded = JSON.parse(init.body)
    return scriptedSseResponse(frames)
  }, async (base, sidecar) => {
    const started = Date.now()
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', max_tokens: 8, stream: true, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let body = ''
    let firstDeltaAt = null
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      body += decoder.decode(value, { stream: true })
      if (firstDeltaAt == null && body.includes('"text_delta"')) firstDeltaAt = Date.now() - started
    }
    // The upstream holds its second frame for 400 ms; if the gateway buffered
    // the body the first delta could not arrive before then.
    assert.ok(firstDeltaAt != null, 'content delta was translated')
    assert.ok(firstDeltaAt < 250, `first delta arrived after ${firstDeltaAt} ms`)
    const frames = parseSseFrames(body)
    const text = frames
      .filter((frame) => frame.type === 'content_block_delta' && frame.delta?.type === 'text_delta')
      .map((frame) => frame.delta.text)
      .join('')
    assert.equal(text, 'Hello')
    assert.ok(frames.some((frame) => frame.type === 'message_start'))
    assert.ok(frames.some((frame) => frame.type === 'message_delta' && frame.delta?.stop_reason === 'end_turn'))
    assert.ok(frames.some((frame) => frame.type === 'message_stop'))
    assert.equal(forwarded.stream, true, 'the upstream request streamed')
    // OpenAI-compatible providers only send the final usage chunk on request;
    // without it the translator would never see token counts.
    assert.equal(forwarded.stream_options?.include_usage, true)
    assert.equal(forwarded.model, 'deepseek-chat')
    // Usage is aggregated from the stream and applied once it ends.
    assert.deepEqual(sidecar.logs[0].tokens, { input: 5, output: 2, cache: 0 })
    assert.equal(sidecar.logs[0].stream, true)
  })
})

test('translates a Responses stream into Anthropic text and tool_use events', async () => {
  const provider = {
    name: 'aliyun',
    baseUrl: 'https://aliyun.example.test/v1',
    protocols: ['responses'],
    models: [{ id: 'deepseek-v4.1-flash-1017' }],
    keys: []
  }
  const frame = (type, payload) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
  const frames = [
    { data: frame('response.created', { response: { id: 'resp_1', model: 'deepseek-v4.1-flash-1017', status: 'in_progress' } }) },
    { data: frame('response.output_text.delta', { item_id: 'msg_1', delta: 'Plan' }) },
    { data: frame('response.output_item.added', { item: { id: 'fc_1', call_id: 'call_1', type: 'function_call', name: 'shell', arguments: '' } }) },
    { data: frame('response.function_call_arguments.delta', { item_id: 'fc_1', delta: '{"command":' }) },
    { delayMs: 250, data: frame('response.function_call_arguments.delta', { item_id: 'fc_1', delta: '"ls"}' }) },
    { data: frame('response.completed', { response: { id: 'resp_1', status: 'completed', usage: { input_tokens: 7, output_tokens: 3, input_tokens_details: { cached_tokens: 2 } } } }) }
  ]
  let forwarded = null
  await withSidecar(testConfig({ providers: [provider] }), async (url, init) => {
    assert.match(url, /aliyun\.example\.test\/v1\/responses/)
    forwarded = JSON.parse(init.body)
    return scriptedSseResponse(frames)
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'aliyun/deepseek-v4.1-flash-1017', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'plan it' }] })
    })
    assert.equal(res.status, 200)
    const body = await res.text()
    const frames = parseSseFrames(body)
    assert.equal(frames.find((frame) => frame.type === 'message_start').message.model, 'deepseek-v4.1-flash-1017')
    const toolStart = frames.find((frame) => frame.type === 'content_block_start' && frame.content_block?.type === 'tool_use')
    assert.equal(toolStart.content_block.name, 'shell')
    assert.equal(toolStart.content_block.id, 'call_1')
    const partials = frames
      .filter((frame) => frame.delta?.type === 'input_json_delta')
      .map((frame) => frame.delta.partial_json)
      .join('')
    assert.equal(partials, '{"command":"ls"}')
    assert.equal(frames.find((frame) => frame.type === 'message_delta').delta.stop_reason, 'tool_use')
    assert.equal(forwarded.stream, true)
    assert.equal(forwarded.model, 'deepseek-v4.1-flash-1017')
    assert.deepEqual(sidecar.logs[0].tokens, { input: 7, output: 3, cache: 2, cacheRead: 2 })
  })
})

test('pings and fails a silent cross-protocol stream after the first-event timeout', async () => {
  let cancelled = false
  const config = testConfig({ providers: [deepseekProvider], streamFirstByteTimeoutMs: 150 })
  await withSidecar(config, async () => new Response(new ReadableStream({
    pull() { /* never emit: the provider accepted the request then went silent */ },
    cancel() { cancelled = true }
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } }), async (base, sidecar) => {
    const started = Date.now()
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', max_tokens: 8, stream: true, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    const body = await res.text()
    assert.ok(Date.now() - started < 2_000, 'the first-event timeout ends the request')
    assert.match(body, /event: ping/)
    assert.match(body, /event: error/)
    assert.match(body, /no stream event within 150 ms/)
    assert.equal(cancelled, true, 'the silent upstream body is cancelled')
    assert.match(sidecar.logs[0].error ?? '', /no stream event within 150 ms/)
  })
})

test('translates chat-completions reasoning and tool calls into Anthropic blocks', () => {
  const translator = createAnthropicSseTranslator({ model: 'm', upstreamProtocol: 'openai' })
  const frame = (payload) => `data: ${JSON.stringify(payload)}\n\n`
  let body = translator.start()
  body += translator.push(frame({ choices: [{ index: 0, delta: { reasoning_content: 'think' } }] })).text
  body += translator.push(frame({ choices: [{ index: 0, delta: { content: 'He' } }] })).text
  body += translator.push(frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'shell', arguments: '{"a":' } }] } }] })).text
  body += translator.push(frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, finish_reason: 'tool_calls' }] })).text
  body += translator.finish()
  const frames = parseSseFrames(body)
  const thinking = frames.filter((item) => item.delta?.type === 'thinking_delta').map((item) => item.delta.thinking).join('')
  assert.equal(thinking, 'think')
  const text = frames.filter((item) => item.delta?.type === 'text_delta').map((item) => item.delta.text).join('')
  assert.equal(text, 'He')
  const tool = frames.find((item) => item.type === 'content_block_start' && item.content_block?.type === 'tool_use')
  assert.equal(tool.content_block.name, 'shell')
  assert.equal(tool.content_block.id, 'call_1')
  const partials = frames.filter((item) => item.delta?.type === 'input_json_delta').map((item) => item.delta.partial_json).join('')
  assert.equal(partials, '{"a":1}')
  assert.equal(frames.find((item) => item.type === 'message_delta').delta.stop_reason, 'tool_use')
})

test('a failed cross-protocol stream is not stored in the response cache', async () => {
  const config = pooledConfig([{ id: 'k', secretKey: 'deepseek-key-1', enabled: true }])
  config.responseCache = normalizeResponseCache({ enabled: true, mode: 'exact', ttlMs: 60_000, maxEntries: 10 })
  config.streamFirstByteTimeoutMs = 120
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(new ReadableStream({ pull() {} }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    async (base, sidecar) => {
      const body = { model: 'deepseek/deepseek-chat', max_tokens: 8, stream: true, messages: [{ role: 'user', content: 'do not cache an error' }] }
      for (let round = 1; round <= 2; round++) {
        const res = await fetch(`${base}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
        assert.equal(res.status, 200)
        assert.match(await res.text(), /event: error/)
        assert.notEqual(res.headers.get('x-router-cache'), 'hit', `round ${round} was served from the cache`)
      }
      assert.equal(calls, 2, 'the upstream was called for both requests')
      assert.equal(sidecar.stats.cacheHits, 0)
      assert.match(sidecar.logs[0].error ?? '', /no stream event within 120 ms/)
    },
    { 'deepseek-key-1': 'secret' }
  )
})

test('streamFirstByteTimeoutMs is clamped to the node timer range', () => {
  assert.equal(normalizeConfig({ streamFirstByteTimeoutMs: 1e12 }).streamFirstByteTimeoutMs, 2_147_483_647)
  assert.equal(normalizeConfig({ streamFirstByteTimeoutMs: 0 }).streamFirstByteTimeoutMs, DEFAULT_CONFIG.streamFirstByteTimeoutMs)
})

test('translator serializes parallel tool calls into non-overlapping blocks', () => {
  const translator = createAnthropicSseTranslator({ model: 'm', upstreamProtocol: 'openai' })
  const frame = (payload) => `data: ${JSON.stringify(payload)}\n\n`
  let body = translator.start()
  body += translator.push(frame({ choices: [{ index: 0, delta: { tool_calls: [
    { index: 0, id: 'call_a', function: { name: 'alpha', arguments: '{"a"' } },
    { index: 1, id: 'call_b', function: { name: 'beta', arguments: '{"b"' } }
  ] } }] })).text
  body += translator.push(frame({ choices: [{ index: 0, delta: { tool_calls: [
    { index: 0, function: { arguments: ':1}' } },
    { index: 1, function: { arguments: ':2}' } }
  ] }, finish_reason: 'tool_calls' }] })).text
  body += translator.finish()
  const frames = parseSseFrames(body)
  // Anthropic clients read one content block at a time.
  let open = null
  for (const item of frames) {
    if (item.type === 'content_block_start') {
      assert.equal(open, null, `block ${item.index} started while ${open} was still open`)
      open = item.index
    } else if (item.type === 'content_block_stop') {
      assert.equal(item.index, open)
      open = null
    }
  }
  assert.equal(open, null)
  const starts = frames.filter((item) => item.type === 'content_block_start')
  assert.deepEqual(starts.map((item) => item.content_block.name), ['alpha', 'beta'])
  const args = Object.fromEntries(starts.map((block) => [
    block.index,
    frames
      .filter((item) => item.type === 'content_block_delta' && item.index === block.index)
      .map((item) => item.delta.partial_json)
      .join('')
  ]))
  assert.deepEqual(args, { [starts[0].index]: '{"a":1}', [starts[1].index]: '{"b":2}' })
})

test('translator keeps text after a tool in its own block and drains a trailing line', () => {
  const translator = createAnthropicSseTranslator({ model: 'm', upstreamProtocol: 'openai' })
  const frame = (payload) => `data: ${JSON.stringify(payload)}\n\n`
  let body = translator.start()
  body += translator.push(frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'shell', arguments: '{}' } }] } }] })).text
  body += translator.push(frame({ choices: [{ index: 0, delta: { content: 'after' } }] })).text
  // The final event arrives without a trailing newline.
  body += translator.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}`).text
  body += translator.finish()
  const frames = parseSseFrames(body)
  const blockEvents = frames.filter((item) => item.type.startsWith('content_block_')).map((item) => item.type)
  assert.deepEqual(blockEvents, [
    'content_block_start', 'content_block_delta', 'content_block_stop',
    'content_block_start', 'content_block_delta', 'content_block_stop'
  ])
  assert.equal(frames.find((item) => item.type === 'content_block_start' && item.content_block.type === 'text').index, 1)
  assert.equal(frames.find((item) => item.type === 'message_delta').delta.stop_reason, 'max_tokens')
})

test('translator reports an error payload carried inside an HTTP 200 chat stream', () => {
  const translator = createAnthropicSseTranslator({ model: 'm', upstreamProtocol: 'openai' })
  let body = translator.start()
  body += translator.push(`data: ${JSON.stringify({ error: { message: 'quota exhausted' } })}\n\n`).text
  body += translator.finish()
  const frames = parseSseFrames(body)
  assert.equal(frames.at(-1).type, 'error')
  assert.match(frames.at(-1).error.message, /quota exhausted/)
  assert.equal(frames.some((item) => item.type === 'message_stop'), false)
  assert.equal(translator.failed, true)
})

test('translator matches a Responses function call that only carries call_id', () => {
  const translator = createAnthropicSseTranslator({ model: 'm', upstreamProtocol: 'responses' })
  const frame = (type, payload) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
  let body = translator.start()
  body += translator.push(frame('response.output_item.added', { output_index: 1, item: { call_id: 'call_1', type: 'function_call', name: 'shell', arguments: '' } })).text
  body += translator.push(frame('response.function_call_arguments.delta', { output_index: 1, delta: '{"cmd":"ls"}' })).text
  body += translator.push(frame('response.completed', { response: { status: 'completed' } })).text
  body += translator.finish()
  const frames = parseSseFrames(body)
  const start = frames.find((item) => item.type === 'content_block_start' && item.content_block?.type === 'tool_use')
  assert.equal(start.content_block.id, 'call_1')
  assert.equal(start.content_block.name, 'shell')
  const partial = frames.filter((item) => item.delta?.type === 'input_json_delta').map((item) => item.delta.partial_json).join('')
  assert.equal(partial, '{"cmd":"ls"}')
})

test('conditional rules rewrite the model before forwarding', async () => {
  const config = testConfig({
    policies: [{
      name: 'Claude -> DeepSeek',
      enabled: true,
      condition: { source: 'request.body', field: 'model', operator: 'starts-with', value: 'claude-' },
      rewrites: [{ key: 'request.body.model', operation: 'set', value: 'deepseek/deepseek-chat' }]
    }]
  })
  await withSidecar(config, async (url, init) => {
    assert.match(url, /api\.deepseek\.com/)
    assert.equal(JSON.parse(init.body).model, 'deepseek-chat')
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
  })
})

test('a route fails over to the backup provider after a 502', async () => {
  const config = testConfig({
    routes: [{
      name: 'claude-backup',
      targets: [
        { provider: 'anthropic', model: 'claude-sonnet-4-20250514' },
        { provider: 'deepseek', model: 'deepseek-chat' }
      ],
      strategy: 'ordered'
    }]
  })
  const urls = []
  await withSidecar(config, async (url) => {
    urls.push(url)
    if (url.includes('anthropic.com')) {
      return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-backup', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.ok(urls.length >= 2, `expected fallback, got ${urls.length}`)
    assert.equal(sidecar.logs.length, 1, 'one HTTP request is one log entry even when it tries several models')
    const lastLog = sidecar.logs.at(-1)
    const trail = lastLog.attempts
    assert.equal(trail.filter((item) => item === 'anthropic/claude-sonnet-4-20250514#502').length, 3, 'retries on the failing target stay in the same entry')
    assert.equal(trail.at(-1), 'deepseek/deepseek-chat', 'the successful hop names the full target')
    assert.equal(lastLog.failures.length, 3)
    assert.equal(lastLog.failures[0].provider, 'anthropic')
    assert.equal(lastLog.failures[0].model, 'claude-sonnet-4-20250514')
    assert.equal(lastLog.route, 'claude-backup')
    assert.equal(lastLog.requestModel, 'claude-backup')
    assert.equal(lastLog.resolvedProvider, 'deepseek')
    assert.equal(lastLog.resolvedModel, 'deepseek-chat')
    assert.equal(lastLog.failedOver, true, 'a recovered 200 is flagged as a failover')
    assert.equal(sidecar.status().routeFailovers['claude-backup'], 1)
    assert.equal(sidecar.status().routeRequests['claude-backup'], 1)
  })
})

test('a route stays on its serving target until that target fails', async () => {
  const config = testConfig({
    routes: [{
      name: 'sticky',
      targets: [
        { provider: 'anthropic', model: 'claude-sonnet-4-20250514' },
        { provider: 'deepseek', model: 'deepseek-chat' }
      ],
      strategy: 'ordered',
      retries: 0
    }]
  })
  let failPrimary = false
  const used = []
  await withSidecar(config, async (url) => {
    used.push(url.includes('anthropic.com') ? 'anthropic' : 'deepseek')
    if (url.includes('anthropic.com') && failPrimary) {
      return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base, sidecar) => {
    const send = () => fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'sticky', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal((await send()).status, 200)
    assert.equal((await send()).status, 200)
    assert.deepEqual(used.slice(0, 2), ['anthropic', 'anthropic'], 'the route stays pinned until a failure')

    failPrimary = true
    assert.equal((await send()).status, 200)
    assert.deepEqual(used.slice(2), ['anthropic', 'deepseek'], 'a failed target falls over to the backup')
    assert.equal(sidecar.logs.at(-1).failedOver, true)

    failPrimary = false
    assert.equal((await send()).status, 200)
    assert.equal(used.at(-1), 'deepseek', 'the route stays on the new target after failover')
    assert.equal(sidecar.status().routeRequests.sticky, 4)
    sidecar.clearLogs()
    assert.deepEqual(sidecar.status().routeRequests, {})
    assert.deepEqual(sidecar.status().routeFailovers, {})
  })
})

test('a raw provider/model request does not fail over to another provider', async () => {
  const config = testConfig()
  const urls = []
  await withSidecar(config, async (url) => {
    urls.push(url)
    return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'anthropic/claude-sonnet-4-20250514', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 502)
    assert.ok(urls.every((url) => url.includes('anthropic.com')), 'only the requested provider is tried')
  })
})

test('an unknown chat model returns 404 instead of mapping to a default provider', async () => {
  const config = testConfig()
  let called = false
  await withSidecar(config, async () => {
    called = true
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'not-a-real-model', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 404)
    assert.equal((await res.json()).error.code, 'model_not_found')
    const prefixed = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'nope/model', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(prefixed.status, 404, 'an unknown provider prefix is not routed to the default provider')
    assert.equal(called, false, 'no provider is contacted for an unknown model')
    assert.equal(sidecar.logs.at(-1).status, 404)
    assert.equal(sidecar.logs.at(-1).errorCode, 'model_not_found')
    assert.equal(sidecar.logs.at(-1).route, null)
  })
})

test('a route uses its own retry count per target', async () => {
  const config = testConfig({
    retries: 0,
    routes: [{ name: 'try-twice', targets: [{ provider: 'deepseek', model: 'deepseek-chat' }], strategy: 'ordered', retries: 1 }],
    baseDelayMs: 1
  })
  let calls = 0
  await withSidecar(config, async () => {
    calls++
    if (calls === 1) return new Response('temporary', { status: 502, headers: { 'content-type': 'text/plain' } })
    return new Response(JSON.stringify({ id: 'r', choices: [{ message: { content: 'ok' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'try-twice', messages: [] })
    })
    assert.equal(res.status, 200)
    assert.equal(calls, 2, 'the route retried the same target once')
  })
})

test('fetchProviderUsage reads configured connectors instead of dropping them', async () => {
  const seen = []
  const provider = {
    name: 'metered',
    keys: [{ secretKey: 'metered-key' }],
    usageFetch: {
      connectors: [{
        endpoint: 'https://usage.example.test/balance',
        mapping: { meters: [{ id: 'usd', kind: 'balance', limit: 10, used: '$.spent', unit: '$.currency' }] }
      }]
    }
  }
  const result = await fetchProviderUsage(provider, {
    getSecret: () => 'sk-metered',
    fetchImpl: async (url, init) => {
      seen.push({ url, authorization: init.headers.authorization })
      return new Response(JSON.stringify({ spent: 3, currency: 'CNY' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
  })
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.meters[0], {
    id: 'usd',
    kind: 'balance',
    label: 'usd',
    unit: 'CNY',
    limit: 10,
    used: 3,
    remaining: 7
  })
  assert.deepEqual(seen, [{ url: 'https://usage.example.test/balance', authorization: 'Bearer sk-metered' }])
})

test('fetchProviderUsage never emits undefined-valued meter fields', async () => {
  // Orca's panel bridge parses handler results with z.json(), which rejects an
  // object that owns an `undefined` value, so unset fields must be omitted.
  const provider = {
    name: 'metered',
    keys: [{ secretKey: 'metered-key' }],
    usageFetch: {
      connectors: [{
        endpoint: 'https://usage.example.test/balance',
        mapping: {
          meters: [
            { id: 'spent', kind: 'balance', used: '$.spent', unit: 'USD' },
            { id: 'left', kind: 'balance', remaining: '$.left', unit: 'USD' }
          ]
        }
      }]
    }
  }
  const result = await fetchProviderUsage(provider, {
    getSecret: () => 'sk-metered',
    fetchImpl: async () => new Response(JSON.stringify({ spent: 3, left: 5 }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  })
  for (const meter of result.meters) {
    const undefinedKeys = Object.entries(meter).filter(([, value]) => value === undefined).map(([key]) => key)
    assert.deepEqual(undefinedKeys, [], `${meter.id} carries undefined fields`)
    assert.deepEqual(JSON.parse(JSON.stringify(meter)), meter)
  }
})

test('fetchProviderUsage targets a specific pool key', async () => {
  const provider = {
    name: 'metered',
    keys: [{ secretKey: 'first-key' }, { secretKey: 'second-key' }],
    usageFetch: {
      connectors: [{
        endpoint: 'https://usage.example.test/balance',
        mapping: { meters: [{ id: 'usd', kind: 'balance', limit: 10, used: '$.spent' }] }
      }]
    }
  }
  const asked = []
  let authorization = ''
  const result = await fetchProviderUsage(provider, {
    secretKey: 'second-key',
    getSecret: (key) => {
      asked.push(key)
      return key === 'second-key' ? 'sk-second' : 'sk-first'
    },
    fetchImpl: async (url, init) => {
      authorization = init.headers.authorization
      return new Response(JSON.stringify({ spent: 2 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
  })
  assert.deepEqual(asked, ['second-key'], 'only the requested key is resolved')
  assert.equal(authorization, 'Bearer sk-second')
  assert.equal(result.secretKey, 'second-key')
  assert.equal(result.meters[0].used, 2)
})

test('probeProviderUsage detects a known balance shape and returns a connector', async () => {
  const provider = {
    name: 'probe',
    baseUrl: 'https://api.example.test/v1',
    keys: [{ secretKey: 'probe-key' }]
  }
  const seen = []
  const result = await probeProviderUsage(provider, {
    getSecret: () => 'sk-probe',
    fetchImpl: async (url) => {
      seen.push(url)
      if (url === 'https://api.example.test/v1/credits') {
        return new Response(JSON.stringify({ data: { total_credits: 10, total_usage: 3 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
    }
  })
  assert.equal(result.ok, true)
  assert.equal(result.endpoint, 'https://api.example.test/v1/credits')
  assert.equal(result.secretKey, 'probe-key')
  assert.equal(result.connector.mapping.meters[0].id, 'balance')
  assert.equal(result.meters[0].remaining, 7, 'remaining is derived from the mapped values')
  assert.ok(result.tried.some((entry) => entry.url === result.endpoint))
  assert.ok(seen.includes(result.endpoint))
})

test('probeProviderUsage never invents a quota from an unknown body', async () => {
  const provider = {
    name: 'probe',
    baseUrl: 'https://api.example.test',
    keys: [{ secretKey: 'probe-key' }]
  }
  const result = await probeProviderUsage(provider, {
    getSecret: () => 'sk-probe',
    fetchImpl: async () => new Response(JSON.stringify({ hello: 'world' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'not-found')
  assert.equal(result.meters.length, 0)
  assert.ok(result.tried.length > 0, 'the attempted endpoints are reported')
})

test('probeProviderUsage only calls the provider base, never a preset vendor host', async () => {
  const seen = []
  await probeProviderUsage({
    name: 'probe',
    baseUrl: 'https://api.example.test/v1',
    keys: [{ secretKey: 'probe-key' }]
  }, {
    getSecret: () => 'sk-probe',
    fetchImpl: async (url) => {
      seen.push(String(url))
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
    }
  })
  assert.ok(seen.length > 0, 'the probe tried the known balance paths')
  assert.ok(seen.every((url) => url.startsWith('https://api.example.test/')), 'a key must not be sent to another vendor host')
})

test('probeProviderUsage reports missing keys instead of calling out', async () => {
  const result = await probeProviderUsage({
    name: 'probe',
    baseUrl: 'https://api.example.test',
    keys: []
  }, { getSecret: () => null })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'no-keys')
})

test('resolveUsageFetch is by preset id only, never by base URL', () => {
  // A custom provider that happens to use a preset's URL inherits no connector.
  assert.equal(resolveUsageFetch({ baseUrl: 'https://api.deepseek.com', keys: [] }), undefined)
  const configured = { enabled: true, connectors: [{ endpoint: 'https://custom.example.test/usage' }] }
  assert.equal(resolveUsageFetch({ baseUrl: 'https://custom.example.test', usageFetch: configured }), configured)
  assert.equal(resolveUsageFetch({ baseUrl: 'https://unknown.example.test', keys: [] }), undefined)
})

test('health endpoint reports providers', async () => {
  await withSidecar(testConfig(), async () => new Response('{}'), async (base) => {
    const res = await fetch(`${base}/health`)
    const json = await res.json()
    assert.equal(json.ok, true)
    assert.deepEqual(json.providers, ['anthropic', 'deepseek', 'openai'])
  })
})

test('client API keys are enforced when configured', async () => {
  const config = testConfig({
    clientKeys: [{ id: 'laptop', name: 'Laptop', secretKey: 'client-laptop', enabled: true }]
  })
  await withSidecar(config, async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }), async (base) => {
    const denied = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal(denied.status, 401)
    const allowed = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer orca-router' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal(allowed.status, 200)
  })
})

test('rejects an expired client API key', async () => {
  const config = testConfig({
    clientKeys: [{ id: 'old', name: 'Old', secretKey: 'client-old', enabled: true, expiresAt: new Date(Date.now() - 60_000).toISOString() }]
  })
  await withSidecar(config, async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }), async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-old' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal(res.status, 401)
  }, { 'client-old': 'sk-old' })
})

test('enforces a client API key request limit', async () => {
  const config = testConfig({
    clientKeys: [{ id: 'metered', name: 'Metered', secretKey: 'client-metered', enabled: true, limits: { rpm: 1 } }]
  })
  await withSidecar(config, async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }), async (base) => {
    const call = () => fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-metered' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal((await call()).status, 200)
    assert.equal((await call()).status, 429)
  }, { 'client-metered': 'sk-metered' })
})

test('retries a retryable upstream failure and succeeds', async () => {
  let calls = 0
  const config = testConfig({ retries: 2, baseDelayMs: 1 })
  await withSidecar(config, async () => {
    calls++
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ id: 'r', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal(res.status, 200)
    assert.equal(calls, 2)
    assert.equal(sidecar.logs[0].attempts.length, 2)
  })
})

function pooledConfig(keys) {
  const provider = {
    name: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    protocols: ['openai'],
    models: [{ id: 'deepseek-chat' }],
    keys
  }
  return normalizeConfig({
    providers: [provider],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })
}

async function proxy(base) {
  return fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
  })
}

test('credential pool rotates to the next key after an auth error', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  const used = []
  await withSidecar(
    config,
    async (url, init) => {
      used.push(init.headers.authorization)
      if (init.headers.authorization === 'Bearer sk-first') {
        return new Response('bad key', { status: 401, headers: { 'content-type': 'text/plain' } })
      }
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      const res = await proxy(base)
      assert.equal(res.status, 200)
      assert.deepEqual(used, ['Bearer sk-first', 'Bearer sk-second'])
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('a 401 that only says the key is invalid in its message rotates', async () => {
  const config = pooledConfig([
    { id: 'bad', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'good', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'Invalid API key provided' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      assert.equal((await proxy(base)).status, 200, 'the second credential serves it')
      assert.equal(calls, 2)
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('credential pool round-robins between keys across requests', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.scheduler.cacheAffinity = false
  const used = []
  await withSidecar(
    config,
    async (url, init) => {
      used.push(init.headers.authorization)
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      for (let i = 0; i < 4; i++) assert.equal((await proxy(base)).status, 200)
      assert.deepEqual(used, ['Bearer sk-first', 'Bearer sk-second', 'Bearer sk-first', 'Bearer sk-second'])
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('credential pool keeps lower-priority keys idle until the preferred tier is unavailable', async () => {
  const config = pooledConfig([
    { id: 'preferred', secretKey: 'deepseek-key-1', enabled: true, priority: 0 },
    { id: 'spillover', secretKey: 'deepseek-key-2', enabled: true, priority: 1 }
  ])
  const used = []
  await withSidecar(
    config,
    async (url, init) => {
      used.push(init.headers.authorization)
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      for (let i = 0; i < 3; i++) assert.equal((await proxy(base)).status, 200)
      assert.deepEqual(used, ['Bearer sk-first', 'Bearer sk-first', 'Bearer sk-first'])
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )

  const spilled = pooledConfig([
    { id: 'preferred', secretKey: 'deepseek-key-1', enabled: false, priority: 0 },
    { id: 'spillover', secretKey: 'deepseek-key-2', enabled: true, priority: 1 }
  ])
  used.length = 0
  await withSidecar(
    spilled,
    async (url, init) => {
      used.push(init.headers.authorization)
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      assert.equal((await proxy(base)).status, 200)
      assert.deepEqual(used, ['Bearer sk-second'])
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('normalizeConfig keeps scheduler settings', () => {
  const config = normalizeConfig(testConfig({
    scheduler: { priorityTiers: false, utilizationAware: false, allKeysExhausted: 'overflow', exhaustedStatus: 429 }
  }))
  assert.equal(config.scheduler.priorityTiers, false)
  assert.equal(config.scheduler.utilizationAware, false)
  assert.equal(config.scheduler.allKeysExhausted, 'overflow')
  assert.equal(config.scheduler.exhaustedStatus, 429)
})

test('scheduler distributes traffic by weight', () => {
  const state = createSchedulerState()
  const candidates = [
    { id: 'heavy', weight: 3 },
    { id: 'light', weight: 1 }
  ]
  const counts = { heavy: 0, light: 0 }
  for (let i = 0; i < 400; i++) {
    const chosen = selectScheduledKey({ providerName: 'weighted', candidates, scheduler: {}, state })
    counts[chosen.id]++
  }
  assert.deepEqual(counts, { heavy: 300, light: 100 })
})

test('scheduler prefers lower priority tiers and lower utilization', () => {
  const state = createSchedulerState()
  const tiers = [
    { id: 'preferred', priority: 0, weight: 1, utilization: 0.1 },
    { id: 'spillover', priority: 1, weight: 1, utilization: 0 }
  ]
  for (let i = 0; i < 5; i++) {
    assert.equal(selectScheduledKey({ providerName: 'tiers', candidates: tiers, scheduler: {}, state }).id, 'preferred')
  }
  assert.equal(
    selectScheduledKey({ providerName: 'tiers', candidates: [tiers[1]], scheduler: {}, state }).id,
    'spillover'
  )

  const spilled = createSchedulerState()
  const tiered = [
    { id: 'main', priority: 0, weight: 1, utilization: 0.95 },
    { id: 'backup', priority: 1, weight: 1, utilization: 0.1 }
  ]
  assert.equal(
    selectScheduledKey({ providerName: 'tier-spill', candidates: tiered, scheduler: {}, state: spilled }).id,
    'backup'
  )

  const headroom = createSchedulerState()
  const nearLimit = { id: 'near', weight: 10, utilization: 0.95 }
  const roomy = { id: 'roomy', weight: 1, utilization: 0.1 }
  for (let i = 0; i < 6; i++) {
    assert.equal(
      selectScheduledKey({ providerName: 'headroom', candidates: [nearLimit, roomy], scheduler: {}, state: headroom }).id,
      'roomy'
    )
  }
})

test('scheduler normalization and Retry-After parsing are bounded', () => {
  assert.equal(normalizeScheduler({ exhaustedStatus: 429 }).exhaustedStatus, 429)
  assert.equal(normalizeScheduler({ exhaustedStatus: 420 }).exhaustedStatus, 420, '420 stays as an explicit legacy opt-in')
  assert.equal(normalizeScheduler({ exhaustedStatus: 500 }).exhaustedStatus, 429)
  assert.equal(normalizeScheduler({ utilizationThreshold: 5 }).utilizationThreshold, 1)
  assert.equal(retryAfterMs('2'), 2000)
  const dateDelay = retryAfterMs(new Date(Date.now() + 5000).toUTCString())
  assert.ok(dateDelay > 3000 && dateDelay <= 5000, `expected a valid HTTP-date delay, got ${dateDelay}`)
  assert.equal(retryAfterMs('not-a-date'), 0)
})

test('a v3 config migrates its legacy 420 exhausted status to 429', () => {
  const migrated = normalizeConfig({ version: 3, scheduler: { exhaustedStatus: 420 } })
  assert.equal(migrated.version, 5)
  assert.equal(migrated.scheduler.exhaustedStatus, 429)
  const explicit = normalizeConfig({ version: 4, scheduler: { exhaustedStatus: 420 } })
  assert.equal(explicit.version, 5)
  assert.equal(explicit.scheduler.exhaustedStatus, 420, 'a v4 config can still opt into 420 explicitly')
})

test('a pre-v5 keyed provider switch migrates to the independent switch', () => {
  const legacy = normalizeConfig({
    version: 4,
    providers: [{
      name: 'keyed',
      baseUrl: 'https://api.example.com/v1',
      enabled: false,
      keys: [{ id: 'off', secretKey: 'keyed-off', enabled: false }]
    }]
  })
  assert.equal(legacy.version, 5)
  assert.equal(legacy.providers[0].enabled, true, 'a pre-v5 keyed flag was derived from the keys, not a provider switch')
  const explicit = normalizeConfig({ version: 5, providers: [{ ...legacy.providers[0], enabled: false }] })
  assert.equal(explicit.providers[0].enabled, false, 'a v5 provider switch is explicit')
})

test('classifyKeyFailure reads quota, window, auth and unknown failures apart', () => {
  const now = 1_000_000
  assert.deepEqual(
    classifyKeyFailure({ status: 429, code: 'insufficient_quota', now }),
    { reason: 'quota', code: 'insufficient_quota', until: now + 30 * 60_000 }
  )
  assert.deepEqual(
    classifyKeyFailure({ status: 429, type: 'rate_limit_error', reason: 'enforced_spend_limit_reached', now }),
    { reason: 'quota', code: 'rate_limit_error', until: now + 30 * 60_000 }
  )
  // DashScope's AllocationQuota is documented as both a purchased-quota and a
  // per-minute limit, so the code alone is not treated as a spent balance.
  assert.equal(classifyKeyFailure({ status: 429, code: 'Throttling.AllocationQuota', now }), null)
  // Its message can settle it: an explicit exhausted quota is a spent balance.
  assert.deepEqual(
    classifyKeyFailure({
      status: 429,
      code: 'Throttling.AllocationQuota',
      message: 'Your token-plan quota has been exhausted.',
      now
    }),
    { reason: 'quota', code: 'Throttling.AllocationQuota', until: now + 30 * 60_000 }
  )
  assert.equal(
    classifyKeyFailure({
      status: 429,
      code: 'Throttling.AllocationQuota',
      message: 'You exceeded your current quota',
      now
    }),
    null
  )
  // A rolling-window message and a negated one are not spent balances.
  assert.equal(
    classifyKeyFailure({
      status: 429,
      code: 'Throttling.AllocationQuota',
      message: 'You have spent your request quota for this minute',
      now
    }),
    null,
    'a rolling-window message stays a plain 429'
  )
  assert.equal(
    classifyKeyFailure({
      status: 429,
      code: 'Throttling.AllocationQuota',
      message: 'You have exhausted your quota for this minute',
      now
    }),
    null,
    'a windowed exhausted message stays a plain 429'
  )
  assert.equal(
    classifyKeyFailure({
      status: 429,
      code: 'Throttling.AllocationQuota',
      message: 'Your quota has not been exhausted',
      now
    }),
    null,
    'a negated message stays a plain 429'
  )
  // Without the ambiguous code, a 429 is a plain 429 even when the body uses
  // the words; the provider may be describing a rolling window.
  assert.equal(
    classifyKeyFailure({ status: 429, message: 'Your token-plan quota has been exhausted.', now }),
    null,
    'a plain 429 with no quota code stays unmarked'
  )
  // A rolling limit with a stated reset is a window, not a spent balance.
  assert.deepEqual(
    classifyKeyFailure({ status: 429, code: 'Throttling.RateQuota', retryAfter: '20', now }),
    { reason: 'window', code: 'Throttling.RateQuota', until: now + 20_000 }
  )
  assert.deepEqual(
    classifyKeyFailure({ status: 429, resets: ['6m0s'], now }),
    { reason: 'window', code: '', until: now + 360_000 }
  )
  // Several spent counters: the earliest reset wins. Hiding a usable key costs
  // a failed request; probing early only costs one cheap 429.
  assert.deepEqual(
    classifyKeyFailure({ status: 429, resets: ['1s', '60s'], now }),
    { reason: 'window', code: '', until: now + 1000 }
  )
  // An explicit Retry-After outranks a per-counter reset header.
  assert.deepEqual(
    classifyKeyFailure({ status: 429, retryAfter: '20', resets: ['1s'], now }),
    { reason: 'window', code: '', until: now + 20_000 }
  )
  assert.equal(classifyKeyFailure({ status: 402, now }).reason, 'quota')
  // A 5xx that merely relays a quota error must not hide a working key, and a
  // 400/403 that mentions quota is not a balance verdict either.
  assert.equal(classifyKeyFailure({ status: 502, code: 'insufficient_quota', now }), null)
  assert.equal(classifyKeyFailure({ status: 500, code: 'spend_limit_exceeded', now }), null)
  assert.equal(classifyKeyFailure({ status: 400, code: 'quota_exceeded', now }), null)
  assert.equal(classifyKeyFailure({ status: 403, code: 'insufficient_quota', now }), null)
  assert.deepEqual(
    classifyKeyFailure({ status: 401, code: 'invalid_api_key', now }),
    { reason: 'auth', code: 'invalid_api_key', until: null }
  )
  // Some gateways answer a 401 with nothing but a message.
  assert.deepEqual(
    classifyKeyFailure({ status: 401, message: 'Invalid API key provided', now }),
    { reason: 'auth', code: '', until: null }
  )
  // 403 can mean a model or region permission, so a message there is not a key verdict.
  assert.equal(classifyKeyFailure({ status: 403, message: 'Invalid API key provided', now }), null)
  assert.equal(classifyKeyFailure({ status: 403, code: 'API_KEY_INVALID', message: 'API key not valid. Please pass a valid API key.', now }), null)
  // The same Gemini wording on a 401 is a rejected credential.
  assert.equal(
    classifyKeyFailure({ status: 401, code: 'API_KEY_INVALID', message: 'API key not valid. Please pass a valid API key.', now }).reason,
    'auth'
  )
  assert.equal(classifyKeyFailure({ status: 401, message: 'Your API token has expired', now }).reason, 'auth')
  // Project- and service-level prose at 401 is not a verdict about the key; a
  // match here would mean a permanent mark for the whole pool. A bare
  // "Unauthorized" prose line is still not a verdict, but the code is.
  assert.equal(classifyKeyFailure({ status: 401, message: 'The token exchange failed because the service is disabled', now }), null)
  assert.equal(classifyKeyFailure({ status: 401, message: 'Unauthorized: the token exchange failed because the service is disabled', now }), null)
  assert.equal(classifyKeyFailure({ status: 401, code: 'unauthorized', now }).reason, 'auth')
  assert.equal(classifyKeyFailure({ status: 401, message: 'The Secret Manager API is disabled for this project', now }), null)
  assert.equal(classifyKeyFailure({ status: 401, message: 'Invalid request: token budget exceeded for this organization', now }), null)
  assert.equal(classifyKeyFailure({ status: 401, message: 'model not enabled for this region', now }), null)
  assert.equal(
    looksLikeCredentialRejection({ message: 'Unauthorized: the token exchange failed because the service is disabled' }),
    false
  )
  assert.equal(looksLikeCredentialRejection({ code: 'unauthorized' }), true, 'a bare unauthorized code still counts')
  // Rolling-window wording and negations are not spent balances, including
  // the forms that name the next/current window explicitly.
  for (const message of [
    '当前分钟配额不足',
    '本小时配额已用完',
    '配额没有耗尽',
    'You have exhausted your quota for the next minute',
    'You have used up your quota for the current 60 seconds',
    'Your quota is exhausted for the next minute'
  ]) {
    assert.equal(
      classifyKeyFailure({ status: 429, code: 'Throttling.AllocationQuota', message, now }),
      null,
      `rolling or negated wording stays a plain 429: ${message}`
    )
  }
  // Nothing to act on: forwarded as-is, remembered as nothing.
  assert.equal(classifyKeyFailure({ status: 429, now }), null)
  assert.equal(classifyKeyFailure({ status: 429, code: 'rate_limit_error', now }), null)
  assert.equal(classifyKeyFailure({ status: 403, code: 'permission_denied', now }), null)
  assert.equal(classifyKeyFailure({ status: 500, now }), null)
})

test('resetHeaderMs parses the x-ratelimit-reset duration forms', () => {
  assert.equal(resetHeaderMs('20ms'), 20)
  assert.equal(resetHeaderMs('1s'), 1000)
  assert.equal(resetHeaderMs('6m0s'), 360_000)
  assert.equal(resetHeaderMs('1h2m'), 3_720_000)
  assert.equal(resetHeaderMs(''), 0)
  assert.equal(resetHeaderMs('not-a-duration'), 0)
  assert.equal(resetHeaderMs('2026-12-05T13:24:08Z', Date.parse('2026-12-05T13:24:00Z')), 8000)
})

test('deriveAffinityKey prefers explicit headers, then body ids, then a stable prompt hash', () => {
  const body = { model: 'm', messages: [{ role: 'user', content: 'hi' }] }
  assert.equal(deriveAffinityKey({ 'x-orca-session-id': 'one', 'x-session-id': 'two' }, body), 'header:x-orca-session-id:one')
  assert.equal(deriveAffinityKey({ 'x-session-id': 'two' }, body), 'header:x-session-id:two')
  assert.equal(deriveAffinityKey({}, { ...body, metadata: { user_id: 'user-7' } }), 'body:user-7')
  const first = deriveAffinityKey({}, body)
  const reordered = deriveAffinityKey({}, { messages: [{ content: 'hi', role: 'user' }], model: 'm' })
  assert.equal(first, reordered)
  assert.notEqual(first, deriveAffinityKey({}, { ...body, messages: [{ role: 'user', content: 'bye' }] }))
  assert.equal(deriveAffinityKey({}, { model: 'm' }), '')
})

test('requestSessionId picks native agent session headers and metadata', () => {
  const body = { prompt_cache_key: 'pc-1', metadata: { session_id: 'meta-1' } }
  assert.equal(requestSessionId({ 'x-opencode-session': 'oc-1', session_id: 'codex-1' }, body), 'oc-1')
  assert.equal(requestSessionId({ 'session-id': 'codex-dash' }, body), 'codex-dash')
  assert.equal(requestSessionId({ session_id: 'codex-under' }, body), 'codex-under')
  assert.equal(requestSessionId({ 'x-session-affinity': 'oc-ses' }, body), 'oc-ses')
  assert.equal(requestSessionId({ 'x-claude-code-session-id': 'claude-ses' }, body), 'claude-ses')
  assert.equal(requestSessionId({}, body), 'pc-1')
  assert.equal(requestSessionId({}, { metadata: { session_id: 'meta-1' } }), 'meta-1')
  assert.equal(requestSessionId({}, { model: 'm' }), '')
  assert.equal(deriveAffinityKey({ session_id: 'codex-1' }, body), 'header:session_id:codex-1')
  assert.equal(deriveAffinityKey({ 'x-session-affinity': 'oc-1' }, body), 'header:x-session-affinity:oc-1')
  assert.equal(deriveAffinityKey({}, body), 'body:pc-1')
})

test('isOpenCodeUpstream recognizes presets and OpenCode hosts', () => {
  assert.equal(isOpenCodeUpstream({ preset: 'opencode' }), true)
  assert.equal(isOpenCodeUpstream({ preset: 'opencode-go' }), true)
  assert.equal(isOpenCodeUpstream({ type: 'custom', baseUrl: 'https://opencode.ai/inference/go/openai/v1' }), true)
  assert.equal(isOpenCodeUpstream({ type: 'custom', endpoints: [{ baseUrl: 'https://api.opencode.ai/v1' }] }), true)
  assert.equal(isOpenCodeUpstream({ type: 'custom', baseUrl: 'https://api.example.test/v1' }), false)
})

test('dayKey buckets timestamps into local calendar days', () => {
  const date = new Date(2026, 10, 20, 23, 59, 59)
  assert.equal(dayKey(date.getTime()), '2026-11-20')
  assert.equal(dayKey(new Date(2026, 10, 21, 0, 0, 1).getTime()), '2026-11-21')
  assert.equal(dayKey(new Date(2026, 0, 2, 12).getTime()), '2026-01-02')
})

test('identifyAgent uses explicit headers, session hints and User-Agent', () => {
  assert.equal(identifyAgent({ 'x-orca-agent': 'My Agent' }), 'my-agent')
  assert.equal(identifyAgent({ 'x-router-agent': 'codex' }), 'codex')
  assert.equal(identifyAgent({ 'x-claude-code-session-id': 'abc' }), 'claude-code')
  assert.equal(identifyAgent({ 'user-agent': 'Claude-Code/1.2' }), 'claude-code')
  assert.equal(identifyAgent({ 'user-agent': 'node' }, { metadata: { agent: 'Cursor' } }), 'cursor')
  assert.equal(identifyAgent({}), null)
})

test('circuit breaker normalization is bounded', () => {
  assert.equal(normalizeCircuitBreaker({ failureThreshold: 0 }).failureThreshold, 1)
  assert.equal(normalizeCircuitBreaker({ cooldownMs: 10 }).cooldownMs, 1000)
  assert.equal(normalizeCircuitBreaker({ enabled: false }).enabled, false)
})

test('OpenCode Go upstream gets x-opencode-session from the agent session header', async () => {
  const config = testConfig({
    providers: [{
      name: 'opencode-go',
      type: 'preset',
      preset: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      protocols: ['openai'],
      models: [{ id: 'glm-5.4' }],
      keys: [{ id: 'k1', secretKey: 'opencode-key', enabled: true }]
    }]
  })
  const seen = []
  await withSidecar(
    config,
    async (url, init) => {
      seen.push({ url, headers: init.headers })
      return new Response(JSON.stringify({ id: 'r', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      const send = (headers, body = {}) => fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({
          model: 'opencode-go/glm-5.4',
          messages: [{ role: 'user', content: 'hi' }],
          ...body
        })
      })
      assert.equal((await send({ session_id: 'codex-session-1', 'user-agent': 'codex_cli_rs/0.180.0' })).status, 200)
      assert.equal((await send({ 'x-session-affinity': 'opencode-session-2' })).status, 200)
      assert.equal((await send({ 'x-opencode-session': 'explicit-3' })).status, 200)
      assert.equal((await send({ session_id: 'codex-session-4' }, { prompt_cache_key: 'pc-4' })).status, 200)
      assert.equal(seen[0].headers['x-opencode-session'], 'codex-session-1')
      assert.equal(seen[0].headers['user-agent'], 'codex_cli_rs/0.180.0')
      assert.equal(seen[1].headers['x-opencode-session'], 'opencode-session-2')
      assert.equal(seen[2].headers['x-opencode-session'], 'explicit-3')
      assert.equal(seen[3].headers['x-opencode-session'], 'codex-session-4')
    },
    { 'opencode-key': 'oc_sk_test' }
  )
})

test('preset per-model protocols route a model to its native upstream protocol', async () => {
  const config = testConfig({
    providers: [{
      name: 'opencode-go',
      type: 'preset',
      preset: 'opencode-go',
      baseUrl: 'https://opencode.ai/zen/go/v1',
      endpoints: [{ baseUrl: 'https://opencode.ai/zen/go/v1', protocols: ['openai', 'anthropic'] }],
      protocols: ['openai', 'anthropic'],
      models: [{ id: 'minimax-m2.5' }, { id: 'deepseek-v4-flash' }],
      keys: [{ id: 'k1', secretKey: 'opencode-key', enabled: true }]
    }]
  })
  const seen = []
  await withSidecar(
    config,
    async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) })
      if (url.endsWith('/messages')) {
        return new Response(JSON.stringify({
          id: 'msg', type: 'message', role: 'assistant', model: 'minimax-m2.5',
          content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 }
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        id: 'r', choices: [{ message: { role: 'assistant', content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (base) => {
      const send = (model) => fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal((await send('opencode-go/minimax-m2.5')).status, 200)
      assert.equal((await send('opencode-go/deepseek-v4-flash')).status, 200)
      assert.match(seen[0].url, /\/zen\/go\/v1\/messages$/)
      assert.equal(seen[0].body.model, 'minimax-m2.5')
      assert.match(seen[1].url, /\/zen\/go\/v1\/chat\/completions$/)
      assert.equal(seen[1].body.model, 'deepseek-v4-flash')
    },
    { 'opencode-key': 'oc_sk_test' },
    { getModelProtocols: (provider, modelId) => modelId === 'minimax-m2.5' ? ['anthropic'] : ['openai'] }
  )
})

test('experimental mode models send the base upstream id with mode headers and body', async () => {
  const config = testConfig({
    providers: [{
      name: 'openai',
      type: 'preset',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      protocols: ['openai', 'responses'],
      models: [{ id: 'gpt-5.6-fast' }],
      keys: [{ id: 'k1', secretKey: 'openai-key', enabled: true }]
    }]
  })
  const seen = []
  await withSidecar(
    config,
    async (url, init) => {
      seen.push({ url, headers: init.headers, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({
        id: 'r', choices: [{ message: { role: 'assistant', content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (base) => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'openai/gpt-5.6-fast',
          reasoning: { effort: 'low' },
          messages: [{ role: 'user', content: 'hi' }]
        })
      })
      assert.equal(res.status, 200)
      assert.equal(seen[0].body.model, 'gpt-5.6')
      assert.equal(seen[0].body.service_tier, 'priority')
      assert.deepEqual(seen[0].body.reasoning, { effort: 'low', mode: 'pro' })
      assert.equal(seen[0].headers['x-mode'], 'fast')
      assert.match(seen[0].url, /\/v1\/chat\/completions$/)
    },
    { 'openai-key': 'sk-test' },
    {
      getModelRoute: (provider, modelId) => modelId === 'gpt-5.6-fast'
        ? { upstreamId: 'gpt-5.6', headers: { 'x-mode': 'fast' }, body: { service_tier: 'priority', reasoning: { mode: 'pro' } } }
        : null
    }
  )
})

test('configured model headers and body apply to outbound requests', async () => {
  const config = testConfig({
    providers: [{
      name: 'openai',
      type: 'preset',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      protocols: ['openai', 'responses'],
      models: [{
        id: 'gpt-4o',
        headers: { 'X-Config': 'yes' },
        body: { service_tier: 'flex', metadata: { tag: 'a' } }
      }],
      keys: [{ id: 'k1', secretKey: 'openai-key', enabled: true }]
    }]
  })
  const seen = []
  await withSidecar(
    config,
    async (url, init) => {
      seen.push({ headers: init.headers, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({
        id: 'r', choices: [{ message: { role: 'assistant', content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (base) => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'openai/gpt-4o',
          messages: [{ role: 'user', content: 'hi' }],
          bodyModeIgnored: true
        })
      })
      assert.equal(res.status, 200)
    },
    { 'openai-key': 'sk-test' }
  )
  assert.equal(seen[0].headers['x-config'], 'yes')
  assert.equal(seen[0].body.service_tier, 'flex')
  assert.deepEqual(seen[0].body.metadata, { tag: 'a' })
})

test('preset default headers reach the upstream', async () => {
  const config = testConfig({
    providers: [{
      name: 'anthropic',
      type: 'preset',
      preset: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      protocols: ['anthropic'],
      models: [{ id: 'claude-sonnet-4-5' }],
      keys: [{ id: 'k1', secretKey: 'anthropic-key', enabled: true }]
    }]
  })
  let seenHeaders = null
  await withSidecar(
    config,
    async (url, init) => {
      seenHeaders = init.headers
      return new Response(JSON.stringify({
        id: 'msg', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 }
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (base) => {
      const res = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: 'anthropic/claude-sonnet-4-5',
          max_tokens: 10,
          messages: [{ role: 'user', content: 'hi' }]
        })
      })
      assert.equal(res.status, 200)
    },
    { 'anthropic-key': 'sk-ant-test' }
  )
  assert.equal(
    seenHeaders['anthropic-beta'],
    'interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14'
  )
})

test('cache affinity keeps a session on the same key, then rebinds a new session', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  const used = []
  const call = (base, session) => fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(session ? { 'x-orca-session-id': session } : {}) },
    body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
  })
  await withSidecar(
    config,
    async (url, init) => {
      used.push(init.headers.authorization)
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      assert.equal((await call(base, 'session-a')).status, 200)
      assert.equal((await call(base, 'session-a')).status, 200)
      assert.equal((await call(base, 'session-b')).status, 200)
      assert.deepEqual(used, ['Bearer sk-first', 'Bearer sk-first', 'Bearer sk-second'])
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('prompt hashing keeps identical prompts on one key without a session header', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  const used = []
  const call = (base, prompt) => fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: prompt }] })
  })
  await withSidecar(
    config,
    async (url, init) => {
      used.push(init.headers.authorization)
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      assert.equal((await call(base, 'same prompt')).status, 200)
      assert.equal((await call(base, 'same prompt')).status, 200)
      assert.equal((await call(base, 'different prompt')).status, 200)
      assert.deepEqual(used, ['Bearer sk-first', 'Bearer sk-first', 'Bearer sk-second'])
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('credential pool skips a key that reached its request limit', async () => {
  const config = pooledConfig([
    { id: 'metered', secretKey: 'deepseek-key-1', enabled: true, limits: { rpm: 1 } },
    { id: 'spare', secretKey: 'deepseek-key-2', enabled: true }
  ])
  const used = []
  await withSidecar(
    config,
    async (url, init) => {
      used.push(init.headers.authorization)
      return new Response(
        JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
    async (base) => {
      assert.equal((await proxy(base)).status, 200)
      assert.equal((await proxy(base)).status, 200)
      assert.equal(used[0], 'Bearer sk-first')
      assert.equal(used[1], 'Bearer sk-second')
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('status reports rolling per-key usage and quota meters for the panel', async () => {
  const config = pooledConfig([
    { id: 'primary', secretKey: 'deepseek-key-1', enabled: true, limits: { rpm: 10, rpd: 100 } },
    { id: 'backup', secretKey: 'deepseek-key-2', enabled: false, limits: { rpm: 5 } }
  ])
  let currentTime = 1_000_000
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: (key) => key === 'deepseek-key-1' ? 'sk-first' : 'sk-second',
    fetchImpl: async () => new Response(
      JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    ),
    onLog: () => {},
    now: () => currentTime
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    assert.equal((await proxy(`http://127.0.0.1:${addr.port}`)).status, 200)

    const primary = sidecar.status().providers[0].keyUsage.find((key) => key.secretKey === 'deepseek-key-1')
    assert.ok(primary, 'primary key has a usage snapshot')
    assert.equal(primary.enabled, true)
    assert.equal(primary.state, 'ready')
    assert.equal(primary.requests.minute, 1)
    assert.equal(primary.requests.day, 1)
    assert.equal(primary.tokens.day, 10)
    assert.deepEqual(
      primary.meters.map((meter) => [meter.field, meter.used, meter.limit]),
      [['rpm', 1, 10], ['rpd', 1, 100]]
    )
    assert.equal(primary.utilization, 0.1)

    const backup = sidecar.status().providers[0].keyUsage.find((key) => key.secretKey === 'deepseek-key-2')
    assert.ok(backup, 'disabled key still has a usage snapshot')
    assert.equal(backup.enabled, false)
    assert.equal(backup.state, 'disabled')
    assert.equal(backup.requests.day, 0)

    currentTime += 61_000
    const later = sidecar.status().providers[0].keyUsage.find((key) => key.secretKey === 'deepseek-key-1')
    assert.equal(later.requests.minute, 0, 'the minute window rolls over')
    assert.equal(later.requests.hour, 1, 'the hourly window still includes the request')
    assert.equal(later.requests.day, 1, 'the daily window still includes the request')
  } finally {
    await sidecar.stop()
  }
})

test('runtime snapshot survives a sidecar restart without storing secret values', async () => {
  const config = pooledConfig([{ id: 'primary', secretKey: 'deepseek-key-1', enabled: true }])
  const currentTime = 1_000_000
  const fetchImpl = async () => new Response(
    JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
  let snapshot
  const first = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl,
    onLog: () => {},
    now: () => currentTime,
    persistState: (value) => { snapshot = value }
  })
  const addr = await first.start('127.0.0.1', 0)
  try {
    assert.equal((await proxy(`http://127.0.0.1:${addr.port}`)).status, 200)
  } finally {
    await first.stop()
  }
  first.flushRuntime()
  assert.ok(snapshot, 'a runtime snapshot was written')
  assert.equal(snapshot.version, 1)
  assert.ok(snapshot.keyStates.some(([id]) => id === 'deepseek-key-1'), 'usage is keyed by secret name')
  assert.equal(JSON.stringify(snapshot).includes('sk-first'), false, 'the snapshot holds no secret value')

  // A plugin restart creates a fresh sidecar that only has the snapshot to go on.
  const second = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl,
    onLog: () => {},
    now: () => currentTime,
    initialState: snapshot
  })
  const restored = second.status().providers[0]
  const key = restored.keyUsage.find((item) => item.secretKey === 'deepseek-key-1')
  assert.equal(key.requests.day, 1, '24h request count survives the restart')
  assert.equal(key.tokens.day, 10, '24h token count survives the restart')
  assert.equal(restored.health.state, 'healthy', 'health badge survives the restart')
  assert.equal(restored.health.samples, 1)
})

test('runtime restore prunes stale windows and expired circuits and ignores legacy cooldowns', () => {
  const config = pooledConfig([{ id: 'primary', secretKey: 'deepseek-key-1', enabled: true }])
  const current = 10_000_000
  const now = () => current
  const stale = current - 2 * 86_400_000
  const snapshot = {
    version: 1,
    savedAt: stale,
    keyStates: [['deepseek-key-1', {
      requests: [stale, current - 1000],
      tokens: [{ at: stale, tokens: 198 }, { at: current - 1000, tokens: 5 }],
      images: [stale]
    }]],
    keyCooldowns: [['deepseek-key-1', current - 100]],
    providerHealth: [['deepseek', { latencyMs: 120, samples: 3, failures: 0, successes: 3, lastSuccessAt: current - 1000, lastFailureAt: 0 }]],
    providerCircuits: [['deepseek', { failures: 3, state: 'open', openUntil: current - 100, probeInFlight: true }]],
    stats: { requests: 5, errors: 1, inputTokens: 2, outputTokens: 3, cost: 0.1, latencyMsTotal: 50, byProvider: { deepseek: 5 }, byModel: { model: 5 } }
  }
  const sidecar = createSidecar({ getConfig: () => config, getSecret: () => 'sk', now, initialState: snapshot })
  const view = sidecar.status().providers[0]
  const key = view.keyUsage.find((item) => item.secretKey === 'deepseek-key-1')
  assert.equal(key.requests.day, 1, 'stale request timestamps are dropped')
  assert.equal(key.tokens.day, 5, 'only fresh token entries are kept')
  assert.equal(key.images.day, 0, 'stale image timestamps are dropped')
  assert.equal(key.cooldownUntil, undefined, 'legacy cooldowns are not restored')
  assert.equal(key.state, 'ready', 'a legacy cooldown never blocks a key')
  assert.equal(view.health.state, 'healthy', 'an expired circuit does not keep the provider open')
  assert.equal(view.health.latencyMs, 120)
  const restored = sidecar.runtimeSnapshot()
  assert.equal(restored.providerCircuits[0][1].state, 'closed', 'expired open circuit is closed on restore')
  assert.equal(restored.providerCircuits[0][1].probeInFlight, false, 'no in-flight probe survives a restart')
  assert.equal(restored.stats.requests, 5, 'aggregate stats are restored')
})

test('runtime persistence is throttled and flushes on demand', async () => {
  const config = pooledConfig([{ id: 'primary', secretKey: 'deepseek-key-1', enabled: true }])
  const currentTime = 1_000_000
  let writes = 0
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk',
    fetchImpl: async () => new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
      status: 200, headers: { 'content-type': 'application/json' }
    }),
    onLog: () => {},
    now: () => currentTime,
    persistState: () => { writes++ }
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    for (let i = 0; i < 5; i++) assert.equal((await proxy(`http://127.0.0.1:${addr.port}`)).status, 200)
    // All requests share one injected timestamp, so only the first change
    // writes immediately; the rest coalesce into the pending trailing flush.
    assert.equal(writes, 1)
    sidecar.flushRuntime()
    assert.equal(writes, 2, 'an explicit flush persists the pending changes')
  } finally {
    await sidecar.stop()
  }
})

test('a keyed provider retries a transient 5xx', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.retries = 1
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) return new Response('temporary', { status: 502, headers: { 'content-type': 'text/plain' } })
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 2)
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('a single keyed provider forwards the upstream 429 and Retry-After without retrying the same key', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.retries = 2
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response('slow down', {
        status: 429,
        headers: { 'content-type': 'text/plain', 'retry-after': '0.001' }
      })
    },
    async (base, sidecar) => {
      const res = await proxy(base)
      assert.equal(res.status, 429)
      assert.equal(res.headers.get('retry-after'), '0.001', 'the upstream Retry-After reaches the agent')
      assert.equal(calls, 1, 'the only key is not retried on 429')
      const failure = sidecar.logs.at(-1).failures.at(-1)
      assert.equal(failure.credential, 'only')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('a forwarded 429 keeps the provider error code in the log and its limit headers on the wire', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  const body = JSON.stringify({
    code: 'Throttling.AllocationQuota',
    message: 'You exceeded your current quota',
    request_id: 'req-1'
  })
  const logged = []
  await withSidecar(
    config,
    async () => new Response(body, {
      status: 429,
      headers: {
        'content-type': 'application/json',
        'retry-after': '20',
        'x-ratelimit-remaining-requests': '0',
        'x-ratelimit-reset-requests': '20s'
      }
    }),
    async (base, sidecar) => {
      const res = await proxy(base)
      assert.equal(res.status, 429)
      // The agent gets the provider's own headers, not a router guess.
      assert.equal(res.headers.get('retry-after'), '20')
      assert.equal(res.headers.get('x-ratelimit-remaining-requests'), '0')
      const record = sidecar.logs.at(-1)
      assert.deepEqual(record.upstreamError, { code: 'Throttling.AllocationQuota', message: 'You exceeded your current quota' })
      assert.equal(record.upstreamRateHeaders['x-ratelimit-remaining-requests'], '0')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('an upstream error record is emitted once, after its body is known', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  const emitted = []
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl: async () => new Response('{"error":{"type":"insufficient_quota"}}', {
      status: 429,
      headers: { 'content-type': 'application/json' }
    }),
    onLog: (entry) => emitted.push({ status: entry.status, error: entry.upstreamError })
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 429)
    await res.text()
  } finally {
    await sidecar.stop()
  }
  assert.equal(emitted.length, 1, 'one HTTP request stays one log entry')
  assert.deepEqual(emitted[0], { status: 429, error: { type: 'insufficient_quota' } })
})

test('a keyed provider rotates to another key on 429', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) {
        return new Response('slow down', {
          status: 429,
          headers: { 'content-type': 'text/plain', 'retry-after': '0.001' }
        })
      }
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 2)
      assert.equal(sidecar.logs.at(-1).failures[0].credential, 'first')
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('returns 429 when every key is over its configured limit', async () => {
  const config = pooledConfig([
    { id: 'metered', secretKey: 'deepseek-key-1', enabled: true, limits: { rpm: 1 } }
  ])
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(
        JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 200)
      const exhausted = await proxy(base)
      assert.equal(exhausted.status, 429)
      assert.equal((await exhausted.json()).error.code, 'all_keys_exhausted')
      assert.equal(calls, 1, 'the exhausted request never reaches upstream')
      assert.equal(sidecar.logs.at(-1).status, 429)
      assert.equal(sidecar.logs.at(-1).errorCode, 'all_keys_exhausted')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('a single-key 429 with no reset hint leaves no state behind', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.retries = 2
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(`upstream-${calls}`, { status: 429, headers: { 'content-type': 'text/plain' } })
    },
    async (base, sidecar) => {
      const first = await proxy(base)
      assert.equal(first.status, 429)
      assert.equal(await first.text(), 'upstream-1')
      const second = await proxy(base)
      assert.equal(second.status, 429)
      assert.equal(await second.text(), 'upstream-2', 'the next request reaches upstream instead of a router error')
      assert.equal(calls, 2)
      assert.deepEqual(sidecar.keyBlocks(), [], 'an unclassified 429 is not remembered')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('a 429 with Retry-After marks the key until that time, then tries it again', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.retries = 0
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { message: 'slow down', type: 'rate_limit_error' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '1' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 429)
      const blocked = await proxy(base)
      assert.equal(blocked.status, 429)
      assert.equal(calls, 1, 'the marked credential is not called again inside the window')
      const retryAfter = Number(blocked.headers.get('retry-after'))
      assert.ok(retryAfter >= 1 && retryAfter <= 2, `the router repeats the upstream wait (${retryAfter})`)
      assert.equal((await blocked.json()).error.code, 'all_keys_exhausted')
      assert.equal(sidecar.keyBlocks()[0].reason, 'window')
      await new Promise((resolve) => setTimeout(resolve, 1100))
      assert.equal((await proxy(base)).status, 429)
      assert.equal(calls, 2, 'the block expired on its own')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('a transient 429 is not rotated to another key and leaves no mark', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 2
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { message: 'Too many requests', type: 'rate_limit_error' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      const res = await proxy(base)
      assert.equal(res.status, 429)
      assert.equal(calls, 1, 'a plain throttle is the agent\'s to retry, not another credential\'s')
      assert.equal((await res.json()).error.type, 'rate_limit_error', 'the provider body reaches the agent unchanged')
      assert.deepEqual(sidecar.keyBlocks(), [])
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('an exhausted balance moves the request to the next key and keeps the first marked', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  await withSidecar(
    config,
    async (_url, init) => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'Your token-plan quota has been exhausted.', type: 'insufficient_quota', code: 'insufficient_quota' } }), {
          status: 429,
          headers: { 'content-type': 'application/json' }
        })
      }
      assert.match(String(init?.headers?.authorization ?? init?.headers?.Authorization ?? ''), /sk-second/)
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 2)
      const blocks = sidecar.keyBlocks()
      assert.equal(blocks.length, 1)
      assert.equal(blocks[0].credential, 'deepseek-key-1')
      assert.equal(blocks[0].reason, 'quota')
      assert.equal(blocks[0].code, 'insufficient_quota')
      // The marked key stays out of the pool, so the next request skips it.
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 3)
      assert.equal(sidecar.logs.at(-1).failures.length, 0, 'no failed hop in the clean request')
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('a DashScope AllocationQuota with an exhausted message marks the key', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  await withSidecar(
    config,
    async (_url, init) => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({
          code: 'Throttling.AllocationQuota',
          message: 'Your token-plan quota has been exhausted.',
          request_id: 'req-1'
        }), {
          status: 429,
          headers: { 'content-type': 'application/json' }
        })
      }
      assert.match(String(init?.headers?.authorization ?? init?.headers?.Authorization ?? ''), /sk-second/)
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 2)
      const blocks = sidecar.keyBlocks()
      assert.equal(blocks.length, 1)
      assert.equal(blocks[0].credential, 'deepseek-key-1')
      assert.equal(blocks[0].reason, 'quota')
      assert.equal(blocks[0].code, 'Throttling.AllocationQuota')
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('every key marked exhausted answers 429 with the earliest reset and no upstream call', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.retries = 0
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 429)
      const blocked = await proxy(base)
      assert.equal(blocked.status, 429)
      assert.equal(calls, 1, 'the marked key is not called')
      const body = await blocked.json()
      assert.equal(body.error.code, 'all_keys_exhausted')
      assert.match(body.error.message, /marked unusable until its limit resets/)
      const retryAfter = Number(blocked.headers.get('retry-after'))
      assert.ok(retryAfter > 1700 && retryAfter <= 1800, `the lease is the advertised wait (${retryAfter})`)
      // No upstream call was made, so the trail must not pretend a hop answered 429.
      assert.deepEqual(sidecar.logs.at(-1).attempts, ['deepseek/deepseek-chat#exhausted'])
      // Clearing the mark (a top-up) makes the key usable again immediately.
      assert.equal(sidecar.clearKeyBlock('deepseek', 'deepseek-key-1'), true)
      assert.equal((await proxy(base)).status, 429)
      assert.equal(calls, 2)
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

// A route is the failover unit: it may move to another *target*, but never
// retry the same target with another key, and never wait out a wait that only
// applied to the credential it just left.
function routeConfig(keys, retries = 2) {
  return normalizeConfig({
    version: 4,
    providers: [{ name: 'p', baseUrl: 'https://p.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys }],
    routes: [{ name: 'r', targets: [{ provider: 'p', model: 'm' }], strategy: 'ordered', retries }],
    retries,
    aliases: [],
    clientKeys: []
  })
}
const routeSend = (base) => fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'r', messages: [] })
})

test('a route does not rotate to another key on a plain 429', async () => {
  const config = routeConfig([
    { id: 'k1', secretKey: 'p-1', enabled: true },
    { id: 'k2', secretKey: 'p-2', enabled: true }
  ])
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { message: 'slow down' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      const started = Date.now()
      const res = await routeSend(base)
      assert.equal(res.status, 429)
      assert.equal(calls, 1, 'a transient throttle is the agent\'s to retry')
      assert.deepEqual(await res.json(), { error: { message: 'slow down' } })
      assert.deepEqual(sidecar.keyBlocks(), [])
      assert.ok(Date.now() - started < 1000, 'no retry delay is paid')
    },
    { 'p-1': 'sk-1', 'p-2': 'sk-2' }
  )
})

test('a route answers a 429 with Retry-After instead of waiting it out', async () => {
  const config = routeConfig([{ id: 'k1', secretKey: 'p-1', enabled: true }])
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { message: 'slow down' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '5' }
      })
    },
    async (base, sidecar) => {
      const started = Date.now()
      const res = await routeSend(base)
      assert.equal(res.status, 429)
      assert.equal(res.headers.get('retry-after'), '5', 'the provider\'s wait reaches the agent')
      assert.equal(calls, 1)
      assert.ok(Date.now() - started < 1000, 'the router does not sleep before answering')
      assert.equal(sidecar.keyBlocks()[0].reason, 'window')
    },
    { 'p-1': 'sk-1' }
  )
})

test('a route returns an exhausted balance immediately, not after a retry delay', async () => {
  const config = routeConfig([{ id: 'k1', secretKey: 'p-1', enabled: true }])
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '5' }
      })
    },
    async (base, sidecar) => {
      const started = Date.now()
      const res = await routeSend(base)
      assert.equal(res.status, 429)
      assert.deepEqual(await res.json(), { error: { code: 'insufficient_quota' } }, 'the provider body is untouched')
      assert.equal(calls, 1)
      assert.ok(Date.now() - started < 1000, 'one key, so nothing to rotate to')
      assert.equal(sidecar.keyBlocks()[0].reason, 'quota')
    },
    { 'p-1': 'sk-1' }
  )
})

test('a 5xx that relays a quota body does not hide the key', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.retries = 0
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { type: 'insufficient_quota', message: 'quota' } }), {
        status: 502,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 502)
      assert.deepEqual(sidecar.keyBlocks(), [], 'a relayed body is not a verdict about the credential')
      assert.equal((await proxy(base)).status, 502)
      assert.equal(calls, 2, 'the next request still reaches upstream instead of a synthesized 429')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('a 401 about a disabled service does not lock the pool', async () => {
  const config = pooledConfig([
    { id: 'k1', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'k2', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  const body = JSON.stringify({ error: { code: 401, message: 'The token exchange failed because the service is disabled' } })
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(body, { status: 401, headers: { 'content-type': 'application/json' } })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 401)
      assert.equal(calls, 2, 'both keys are tried once in the request')
      assert.deepEqual(sidecar.keyBlocks(), [], 'a service-level 401 is not a credential verdict')
      assert.equal((await proxy(base)).status, 401)
      assert.equal(calls, 4, 'the next request reaches upstream instead of all_keys_exhausted')
    },
    { 'deepseek-key-1': 'a', 'deepseek-key-2': 'b' }
  )
})

test('a 403 that names a rejected credential still moves to the next key', async () => {
  const config = pooledConfig([
    { id: 'bad', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'good', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'Invalid API key provided', type: 'permission_error' } }), {
          status: 403,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ id: 'r', choices: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 200, 'the second credential serves it')
      assert.equal(calls, 2)
      assert.deepEqual(sidecar.keyBlocks(), [], 'a 403 still writes no mark')
    },
    { 'deepseek-key-1': 'a', 'deepseek-key-2': 'b' }
  )
})

test('a Gemini-style 403 saying the key is not valid rotates too', async () => {
  const config = pooledConfig([
    { id: 'bad', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'good', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  const gemini = JSON.stringify({
    error: {
      code: 403,
      message: 'API key not valid. Please pass a valid API key.',
      status: 'PERMISSION_DENIED',
      details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }]
    }
  })
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) {
        return new Response(gemini, { status: 403, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ id: 'r', choices: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 2)
      assert.deepEqual(sidecar.keyBlocks(), [])
    },
    { 'deepseek-key-1': 'a', 'deepseek-key-2': 'b' }
  )
})

test('a 402 payment-required rotates to the next key in the same request', async () => {
  const config = pooledConfig([
    { id: 'broke', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'funded', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'Payment required', code: 'payment_required' } }), {
          status: 402,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ id: 'r', choices: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      assert.equal((await proxy(base)).status, 200, 'the funded key serves it without a second request')
      assert.equal(calls, 2)
      assert.equal(sidecar.keyBlocks()[0].reason, 'quota')
    },
    { 'deepseek-key-1': 'a', 'deepseek-key-2': 'b' }
  )
})

test('a 403 is forwarded instead of burning one call per key', async () => {
  const config = pooledConfig([
    { id: 'k1', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'k2', secretKey: 'deepseek-key-2', enabled: true },
    { id: 'k3', secretKey: 'deepseek-key-3', enabled: true }
  ])
  config.retries = 2
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(JSON.stringify({ error: { code: 'permission_denied', message: 'model not enabled for this region' } }), {
        status: 403,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base, sidecar) => {
      const res = await proxy(base)
      assert.equal(res.status, 403)
      assert.equal(calls, 1, 'a permission error is not a reason to try every credential')
      assert.deepEqual(sidecar.keyBlocks(), [])
    },
    { 'deepseek-key-1': 'a', 'deepseek-key-2': 'b', 'deepseek-key-3': 'c' }
  )
})

test('a route fails over on 429 without waiting it out or rotating keys', async () => {
  const build = () => normalizeConfig({
    version: 4,
    providers: [
      { name: 'a', baseUrl: 'https://a.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys: [{ id: 'a1', secretKey: 'a-1', enabled: true }] },
      { name: 'b', baseUrl: 'https://b.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys: [{ id: 'b1', secretKey: 'b-1', enabled: true }] }
    ],
    routes: [{ name: 'r', targets: [{ provider: 'a', model: 'm' }, { provider: 'b', model: 'm' }], strategy: 'ordered', retries: 2 }],
    retries: 2,
    aliases: [],
    clientKeys: []
  })
  const run = async (retryAfter) => {
    let calls = 0
    let status = 0
    let blocks = []
    let failovers = null
    const started = Date.now()
    await withSidecar(
      build(),
      async (url) => {
        calls++
        if (String(url).includes('a.test')) {
          return new Response(JSON.stringify({ error: { message: 'slow down' } }), {
            status: 429,
            headers: { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': retryAfter } : {}) }
          })
        }
        return new Response(JSON.stringify({ id: 'r', choices: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      },
      async (base, sidecar) => {
        const res = await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'r', messages: [] })
        })
        status = res.status
        await res.text()
        blocks = sidecar.keyBlocks()
        failovers = sidecar.stats.routeFailovers.r ?? 0
      },
      { 'a-1': 'sk-a', 'b-1': 'sk-b' }
    )
    return { status, calls, blocks, failovers, elapsed: Date.now() - started }
  }

  const plain = await run('')
  assert.equal(plain.status, 200, 'the next target serves it')
  assert.equal(plain.calls, 2)
  assert.deepEqual(plain.blocks, [], 'a transient throttle leaves no mark behind')
  assert.equal(plain.failovers, 1)
  assert.ok(plain.elapsed < 1000, 'nothing to sleep out')

  const timed = await run('3')
  assert.equal(timed.status, 200)
  assert.equal(timed.calls, 2)
  assert.equal(timed.blocks[0]?.reason, 'window', 'the provider stated a reset, so the key is held')
  assert.ok(timed.elapsed < 1000, 'a failover never waits out the previous target')
})

test('a route that tries every key counts one request and one failover', async () => {
  const config = routeConfig([
    { id: 'k1', secretKey: 'p-1', enabled: true },
    { id: 'k2', secretKey: 'p-2', enabled: true }
  ])
  const emitted = []
  let calls = 0
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: (k) => `sk-${k}`,
    fetchImpl: async () => {
      calls++
      return new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' }
      })
    },
    onLog: (entry) => emitted.push(entry)
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'r', messages: [] })
    })
    assert.equal(res.status, 429)
    assert.equal(calls, 2, 'both keys are tried once')
  } finally {
    await sidecar.stop()
  }
  assert.equal(emitted.length, 1, 'one HTTP request is one log entry')
  assert.equal(emitted[0].failedOver, true)
  assert.equal(sidecar.stats.routeRequests.r, 1)
  assert.equal(sidecar.stats.routeFailovers.r, 1)
})

test('the last-upstream path counts the failover it stands for', async () => {
  // Target a returns a real quota 429 (marks its key), then target b has no
  // usable credential left, so the request is answered with a's response.
  // That is a failover even though the normal serve path never runs.
  const config = normalizeConfig({
    version: 4,
    providers: [
      { name: 'a', baseUrl: 'https://a.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys: [{ id: 'k1', secretKey: 'a-1', enabled: true }] },
      { name: 'b', baseUrl: 'https://b.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys: [{ id: 'k1', secretKey: 'b-1', enabled: true }] }
    ],
    routes: [{ name: 'r', targets: [{ provider: 'a', model: 'm' }, { provider: 'b', model: 'm' }], strategy: 'ordered', retries: 0 }],
    retries: 0,
    aliases: [],
    clientKeys: []
  })
  const quotaResponse = () => new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), {
    status: 429,
    headers: { 'content-type': 'application/json' }
  })
  const emitted = []
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: (k) => `sk-${k}`,
    fetchImpl: async () => quotaResponse(),
    onLog: (entry) => emitted.push(entry)
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  const send = (model) => fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [] })
  })
  try {
    // Mark b's key directly so the route finds nothing to try there.
    assert.equal((await send('b/m')).status, 429)
    emitted.length = 0
    const res = await send('r')
    assert.equal(res.status, 429)
    assert.deepEqual(await res.json(), { error: { code: 'insufficient_quota' } }, "the agent gets a's real body")
  } finally {
    await sidecar.stop()
  }
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].errorCode, undefined, 'no router code, so the panel can show the provider reason')
  assert.equal(emitted[0].upstreamError?.code, 'insufficient_quota')
  assert.equal(sidecar.stats.routeFailovers.r, 1, 'a request answered from the reserve is still a failover')
  assert.equal(sidecar.stats.routeRequests.r, 1)
})

test('routing headers stay off a synthesized error unless asked for', async () => {
  // First request reaches upstream and marks the key; the second is answered
  // locally, which is the only place the fallback headers are built.
  const check = async (expose) => {
    const config = normalizeConfig({
      version: 4,
      providers: [{ name: 'p', baseUrl: 'https://p.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys: [{ id: 'k1', secretKey: 'p-1', enabled: true }] }],
      routes: [],
      aliases: [],
      clientKeys: [],
      retries: 0,
      exposeRoutingHeaders: expose
    })
    let headers = null
    let status = 0
    await withSidecar(
      config,
      async () => new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' }
      }),
      async (base) => {
        await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'p/m', messages: [] })
        })
        const res = await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'p/m', messages: [] })
        })
        status = res.status
        headers = res.headers
        await res.text()
      },
      { 'p-1': 'sk-1' }
    )
    return { status, headers }
  }
  const off = await check(false)
  assert.equal(off.status, 429)
  assert.equal(off.headers.get('x-router-fallback-failures'), null, 'default keeps the agent response clean')
  const on = await check(true)
  assert.equal(on.status, 429)
  assert.ok(on.headers.get('x-router-fallback-failures'), 'the opt-in restores the diagnostic headers')
})

test('a later target that fails does not inherit the previous target exhaustion', async () => {
  const config = normalizeConfig({
    version: 4,
    providers: [
      { name: 'a', baseUrl: 'https://a.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys: [{ id: 'k1', secretKey: 'a-1', enabled: true }] },
      { name: 'b', baseUrl: 'https://b.test/v1', protocols: ['openai'], models: [{ id: 'm' }], keys: [{ id: 'k1', secretKey: 'b-1', enabled: true }] }
    ],
    routes: [{ name: 'r', targets: [{ provider: 'a', model: 'm' }, { provider: 'b', model: 'm' }], strategy: 'ordered', retries: 0 }],
    retries: 0,
    aliases: {},
    clientKeys: []
  })
  let calls = 0
  await withSidecar(
    config,
    async (url) => {
      calls++
      if (String(url).includes('a.test')) {
        return new Response(JSON.stringify({ error: { code: 'invalid_api_key' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
      }
      throw Object.assign(new Error('dns nope'), { name: 'TypeError', code: 'ENOTFOUND' })
    },
    async (base) => {
      const send = () => fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'r', messages: [] })
      })
      // First request: a's 401 marks its key and is passed through.
      assert.equal((await send()).status, 401)
      // Second request: a is marked (no upstream call), b fails on the network.
      const second = await send()
      assert.equal(second.status, 502, 'a network failure is not a credential verdict')
      assert.doesNotMatch(await second.text(), /all_keys_exhausted/)
      assert.equal(calls, 3, 'a, b, then b again; the marked key is never re-called')
    },
    { 'a-1': 'sk-a', 'b-1': 'sk-b' }
  )
})

test('switching to another key does not wait out the Retry-After of the first', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  let calls = 0
  const started = Date.now()
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '5' }
        })
      }
      return new Response(JSON.stringify({ id: 'r', choices: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 2)
      assert.ok(Date.now() - started < 2000, 'the next credential is tried immediately')
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('a rejected key says to re-authenticate instead of claiming a reset', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.retries = 0
  await withSidecar(
    config,
    async () => new Response(JSON.stringify({ error: { code: 'invalid_api_key', message: 'no' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' }
    }),
    async (base) => {
      assert.equal((await proxy(base)).status, 401)
      const blocked = await proxy(base)
      assert.equal(blocked.status, 429)
      assert.equal(blocked.headers.get('retry-after'), null, 'a rejected key has no reset time')
      const body = await blocked.json()
      assert.match(body.error.message, /edit or re-authenticate/)
      assert.doesNotMatch(body.error.message, /resets/)
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('usageMayClearMark only lifts the mark a meter can speak for', () => {
  const balance = [{ kind: 'balance', remaining: 5 }]
  assert.equal(usageMayClearMark({ reason: 'quota' }, balance), true)
  assert.equal(usageMayClearMark({ reason: 'quota' }, [{ kind: 'balance', remaining: 0 }]), false)
  // A balance says nothing about a rolling window; only a quota meter does.
  assert.equal(usageMayClearMark({ reason: 'window' }, balance), false)
  assert.equal(usageMayClearMark({ reason: 'window' }, [{ kind: 'quota', remaining: 40 }]), true)
  // A positive balance says nothing about a revoked key.
  assert.equal(usageMayClearMark({ reason: 'auth' }, balance), false)
  assert.equal(usageMayClearMark(undefined, balance), false)
  // A reading fetched before (or at) the mark cannot erase the fresh verdict:
  // the cached poll still shows the balance that predates the 429.
  const marked = { reason: 'quota', markedAt: 1_000 }
  assert.equal(usageMayClearMark(marked, balance, 999), false)
  assert.equal(usageMayClearMark(marked, balance, 1_000), false)
  assert.equal(usageMayClearMark(marked, balance, 1_001), true)
  // A mark written before markedAt existed keeps the old behaviour.
  assert.equal(usageMayClearMark({ reason: 'quota' }, balance, 0), true)
})

test('usageShowsHeadroom only clears on positive evidence', () => {
  assert.equal(usageShowsHeadroom([{ kind: 'balance', remaining: 5 }]), true)
  assert.equal(usageShowsHeadroom([{ kind: 'balance', remaining: 0 }]), false)
  // limit + used but no remaining still proves a spent balance.
  assert.equal(usageShowsHeadroom([{ kind: 'balance', limit: 10, used: 10 }]), false)
  assert.equal(usageShowsHeadroom([{ kind: 'balance', limit: 10, used: 4 }]), true)
  // A meter with no numbers at all is not evidence of anything.
  assert.equal(usageShowsHeadroom([{ kind: 'balance', label: 'Balance' }]), false)
  // One spent meter keeps the key out even if another has headroom.
  assert.equal(usageShowsHeadroom([{ kind: 'quota', remaining: 10 }, { kind: 'quota', remaining: 0 }]), false)
  assert.equal(usageShowsHeadroom([{ kind: 'tokens', remaining: 10 }]), false)
})

test('key blocks survive a runtime snapshot and drop expired ones on restore', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl: async () => {
      if (sidecar.keyBlocks().length) {
        return new Response(JSON.stringify({ id: 'r', choices: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' }
      })
    },
    onLog: () => {}
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    await fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
  } finally {
    await sidecar.stop()
  }
  const snapshot = sidecar.runtimeSnapshot()
  assert.equal(snapshot.keyBlocks.length, 1)
  const restored = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl: async () => new Response('{}'),
    onLog: () => {},
    initialState: snapshot
  })
  assert.equal(restored.keyBlocks()[0].reason, 'quota')
  const stale = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl: async () => new Response('{}'),
    onLog: () => {},
    initialState: {
      ...snapshot,
      keyBlocks: [['deepseek-key-1', { reason: 'window', code: '', until: Date.now() - 1 }]]
    }
  })
  assert.deepEqual(stale.keyBlocks(), [])
  // A corrupt expiry is a broken snapshot, not a permanent verdict.
  const corrupt = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl: async () => new Response('{}'),
    onLog: () => {},
    initialState: {
      ...snapshot,
      keyBlocks: [['deepseek-key-1', { reason: 'auth', code: 'x', until: 'soon' }]]
    }
  })
  assert.deepEqual(corrupt.keyBlocks(), [])
  // An expiry-free quota/window mark is corrupt too: only auth may be permanent.
  const noExpiry = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl: async () => new Response('{}'),
    onLog: () => {},
    initialState: {
      ...snapshot,
      keyBlocks: [['deepseek-key-1', { reason: 'quota', code: 'insufficient_quota', until: null }]]
    }
  })
  assert.deepEqual(noExpiry.keyBlocks(), [])
  // The snapshot records when the mark was written so a stale usage meter
  // cannot lift it; a snapshot from before that field falls back to restore time.
  assert.ok(Number.isFinite(snapshot.keyBlocks[0][1].markedAt))
  assert.equal(restored.keyBlocks()[0].markedAt, snapshot.keyBlocks[0][1].markedAt)
  // An auth mark (until: null) is legitimate and must survive.
  const authOnly = createSidecar({
    getConfig: () => config,
    getSecret: () => 'sk-first',
    fetchImpl: async () => new Response('{}'),
    onLog: () => {},
    initialState: {
      ...snapshot,
      keyBlocks: [['deepseek-key-1', { reason: 'auth', code: 'invalid_api_key', until: null }]]
    }
  })
  assert.equal(authOnly.keyBlocks()[0].reason, 'auth')
})

test('multi-key all 429 returns the last upstream response verbatim', async () => {
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 2
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(`upstream-${calls}`, {
        status: 429,
        headers: { 'content-type': 'text/plain', 'retry-after': String(calls) }
      })
    },
    async (base, sidecar) => {
      const res = await proxy(base)
      assert.equal(res.status, 429)
      assert.equal(await res.text(), 'upstream-2', 'the last real upstream body is returned')
      assert.equal(res.headers.get('retry-after'), '2')
      assert.equal(calls, 2, 'each key is tried once')
      assert.equal(sidecar.logs.at(-1).status, 429)
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('provider circuit opens after repeated provider failures and allows a half-open probe', async () => {
  const config = pooledConfig([{ id: 'only', secretKey: 'deepseek-key-1', enabled: true }])
  config.circuitBreaker = { enabled: true, failureThreshold: 1, cooldownMs: 50 }
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) return new Response('upstream down', { status: 500, headers: { 'content-type': 'text/plain' } })
      return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    async (base) => {
      assert.equal((await proxy(base)).status, 500)
      const open = await proxy(base)
      assert.equal(open.status, 503)
      assert.equal((await open.json()).error.code, 'provider_circuit_open')
      assert.equal(calls, 1, 'circuit-open request does not reach upstream')
      await new Promise((resolve) => setTimeout(resolve, 1100))
      assert.equal((await proxy(base)).status, 200)
      assert.equal(calls, 2, 'half-open probe reaches upstream once')
    },
    { 'deepseek-key-1': 'sk-first' }
  )
})

test('worker key pool handlers add, update and remove keys without resurrecting them', async () => {
  const store = new Map()
  const secrets = new Map()
  const handlers = new Map()
  const seed = normalizeConfig({
    providers: [{ ...deepseekProvider, keys: [{ id: 'seed', secretKey: 'deepseek-seed', enabled: true }] }],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })
  const clone = (value) => JSON.parse(JSON.stringify(value))
  store.set('router.config', clone(seed))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => {
        store.set(key, clone(value))
      }
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: {
      get: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      set: async (key, value) => {
        secrets.set(key, value)
      },
      delete: async (key) => {
        secrets.delete(key)
      }
    },
    host: { call: async () => null },
    panels: {
      handle: (name, fn) => handlers.set(name, fn),
      post: () => {}
    },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  await activate(orca)
  const call = (name, input) => handlers.get(name)(input)
  const keysOf = async () => {
    const { config } = await call('router.config.get', {})
    return config.providers.find((provider) => provider.name === 'deepseek').keys
  }

  await call('router.key.add', {
    provider: 'deepseek',
    secretKey: 'deepseek-a',
    value: 'sk-a',
    priority: 2,
    limits: { rpm: 10 }
  })
  await call('router.key.add', { provider: 'deepseek', secretKey: 'deepseek-b', value: 'sk-b' })
  let keys = await keysOf()
  assert.equal(keys.length, 3)
  assert.equal(secrets.get('deepseek-a'), 'sk-a')
  const added = keys.find((key) => key.secretKey === 'deepseek-a')
  assert.equal(added.priority, 2)
  assert.deepEqual(added.limits, { rpm: 10 })

  await call('router.key.update', {
    provider: 'deepseek',
    secretKey: 'deepseek-a',
    id: 'Primary key',
    value: 'sk-a-updated'
  })
  keys = await keysOf()
  assert.equal(keys.find((key) => key.secretKey === 'deepseek-a').id, 'Primary key')
  assert.equal(secrets.get('deepseek-a'), 'sk-a-updated')

  await call('router.key.update', { provider: 'deepseek', secretKey: 'deepseek-b', enabled: false, priority: 3 })
  keys = await keysOf()
  const updated = keys.find((key) => key.secretKey === 'deepseek-b')
  assert.equal(updated.enabled, false)
  assert.equal(updated.priority, 3)

  await call('router.key.remove', { provider: 'deepseek', secretKey: 'deepseek-a' })
  keys = await keysOf()
  assert.equal(keys.length, 2)
  assert.equal(secrets.has('deepseek-a'), false)
  // The persisted store must keep the removal too (merge must not resurrect it).
  assert.equal(store.get('router.config').providers.find((provider) => provider.name === 'deepseek').keys.length, 2)

  await call('router.key.remove', { provider: 'deepseek', secretKey: 'deepseek-b' })
  assert.equal((await keysOf()).length, 1)
  assert.equal(store.get('router.config').providers.find((provider) => provider.name === 'deepseek').keys.length, 1)
})

test('registerPanel strips undefined-valued keys from every handler result', async () => {
  // Orca's panel bridge validates handler results with z.json(), which rejects
  // an object owning `undefined` even though JSON.stringify drops it. The
  // registration wrapper must normalize results at the boundary.
  const registered = new Map()
  const orca = { panels: { handle: (name, fn) => registered.set(name, fn) } }
  registerPanel(orca, 'router.undefinedKeys', async () => ({
    ok: true,
    reason: undefined,
    nested: { keep: 1, drop: undefined, list: [{ a: 1, b: undefined }, undefined, () => {}] },
    missing: undefined
  }))
  registerPanel(orca, 'router.rejects', async () => {
    throw new Error('boom')
  })
  registerPanel(orca, 'router.returnsUndefined', async () => undefined)
  const result = await registered.get('router.undefinedKeys')({})
  assert.deepEqual(result, { ok: true, nested: { keep: 1, list: [{ a: 1 }, null, null] } })
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'reason'), false)
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(result)))
  assert.equal(await registered.get('router.returnsUndefined')(), null)
  await assert.rejects(() => registered.get('router.rejects')(), /boom/)
})

test('registerPanel hands a null request payload to handlers as an empty object', async () => {
  const registered = new Map()
  const orca = { panels: { handle: (name, fn) => registered.set(name, fn) } }
  registerPanel(orca, 'router.destructures', async ({ window } = {}) => ({ window: window ?? 'default' }))
  const handler = registered.get('router.destructures')
  // `plugin.request(name)` without data passes null.
  assert.deepEqual(await handler(null), { window: 'default' })
  assert.deepEqual(await handler(), { window: 'default' })
  assert.deepEqual(await handler({ window: 'today' }), { window: 'today' })
})

test('router.usageProbe panel handler returns JSON-safe output when no connector matches', async () => {
  // probeProviderUsage returns `reason: undefined` on success; the panel
  // boundary must drop it so the bridge does not reject the result.
  const store = new Map()
  const secrets = new Map()
  const handlers = new Map()
  const seed = normalizeConfig({
    providers: [{
      ...deepseekProvider,
      name: 'unmetered',
      baseUrl: 'http://127.0.0.1:1/v1',
      endpoints: [{ baseUrl: 'http://127.0.0.1:1/v1', protocols: ['openai'] }],
      keys: [{ id: 'k', secretKey: 'unmetered-key', enabled: true }]
    }],
    routes: [],
    aliases: {},
    clientKeys: []
  })
  const clone = (value) => JSON.parse(JSON.stringify(value))
  store.set('router.config', clone(seed))
  secrets.set('unmetered-key', 'sk-test')
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => store.set(key, clone(value))
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: {
      get: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      set: async (key, value) => secrets.set(key, value),
      delete: async (key) => secrets.delete(key)
    },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const { default: activate } = await import('../worker/main.mjs')
  await activate(orca)
  const result = await handlers.get('router.usageProbe')({ provider: 'unmetered' })
  assert.equal(result.ok, false)
  for (const [key, value] of Object.entries(result)) {
    assert.notEqual(value, undefined, `${key} must not be undefined`)
  }
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(result)))
})

test('webchatSecretKey derives the key from the resolved transport, not deepseek-web', () => {
  assert.equal(
    webchatSecretKey(undefined, 'qwen-web'),
    'webchat:qwen-web:auth',
    'a provider that does not exist yet keeps its own transport'
  )
  assert.equal(
    webchatSecretKey({ transport: 'qwen-web', keys: [] }, 'qwen-web'),
    'webchat:qwen-web:auth',
    'an existing provider with no keys derives from its transport'
  )
  assert.equal(
    webchatSecretKey({ transport: 'qwen-web', keys: [{ id: 'disabled', secretKey: 'OLD', enabled: false }, { id: 'auth', secretKey: 'CUSTOM_QWEN', enabled: true }] }, 'qwen-web'),
    'CUSTOM_QWEN',
    'an existing provider keeps its enabled key name'
  )
  assert.equal(
    webchatSecretKey({ transport: 'deepseek-web', keys: [{ id: 'auth', secretKey: 'webchat:deepseek-web:auth', enabled: false }] }, 'deepseek-web'),
    'webchat:deepseek-web:auth',
    'a disabled key is still the fallback when nothing else is enabled'
  )
  assert.equal(
    webchatSecretKey({ transport: 'qwen-web', keys: [{ id: 'key-1', secretKey: 'webchat:deepseek-web:auth', enabled: true }] }, 'qwen-web'),
    'webchat:qwen-web:auth',
    'a key left pointing at another transport secret is not trusted'
  )
  assert.throws(
    () => webchatSecretKey(undefined, null),
    /transport/,
    'without a transport there is no fallback to another provider'
  )
})

// Activates the worker with an in-memory store/vault, like the panel handler
// tests above, and returns the registered handler caller plus both maps.
// `fetch` is installed before activation so nothing in the worker can reach
// the network; `restore()` puts the real one back.
async function activateWebChatHarness({ providers, secrets: seedSecrets = {}, fetch: fetchMock = null } = {}) {
  const store = new Map()
  const secrets = new Map(Object.entries(seedSecrets))
  const handlers = new Map()
  const clone = (value) => JSON.parse(JSON.stringify(value))
  // Skip the background models.dev sync so activation never tries to download.
  // The catalog carries preset URLs, so a fresh sync stamp alone does not skip
  // the first fetch — the cached catalog has to be non-empty too.
  store.set('router.modelsDevSynced', { at: Date.now() })
  store.set('router.modelsDevCatalog', {
    at: Date.now(),
    providers: { 'opencode-go': { api: 'https://opencode.ai/inference/go/openai/v1' } }
  })
  store.set('router.config', clone(normalizeConfig({
    providers,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => store.set(key, clone(value))
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: {
      get: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      set: async (key, value) => secrets.set(key, value),
      delete: async (key) => secrets.delete(key)
    },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const originalFetch = globalThis.fetch
  if (fetchMock) globalThis.fetch = fetchMock
  try {
    await activate(orca)
  } catch (error) {
    globalThis.fetch = originalFetch
    throw error
  }
  return {
    store,
    secrets,
    call: (name, input) => handlers.get(name)(input),
    restore: async () => {
      globalThis.fetch = originalFetch
      await deactivate()
    }
  }
}

const qwenProbeFetch = async (url) => {
  if (String(url).includes('chat.qwen.ai/api/v2/chats/new')) {
    return new Response(JSON.stringify({ data: { id: 'qwen-chat-1' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  throw new Error(`unexpected fetch: ${url}`)
}

test('router.webchat.auth.paste stores a not-yet-added qwen-web provider under its own secret key', async () => {
  const deepseek = providerFromPreset('deepseek-web', { apiKeySecretKey: 'webchat:deepseek-web:auth' })
  const deepseekSession = JSON.stringify({ token: 'DS-TOKEN', cookie: 'ds-cookie' })
  const harness = await activateWebChatHarness({
    providers: [deepseek],
    secrets: { 'webchat:deepseek-web:auth': deepseekSession },
    fetch: qwenProbeFetch
  })
  try {
    // A qwen-web provider the config does not have yet must still name its own
    // secret instead of returning '' or falling back to deepseek-web.
    const before = await harness.call('router.webchat.auth.status', { provider: 'qwen-web' })
    assert.equal(before.configured, false)
    assert.equal(before.secretKey, 'webchat:qwen-web:auth')

    const pasted = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'QWEN-TOKEN' } })
    assert.equal(pasted.secretKey, 'webchat:qwen-web:auth')
    assert.equal(harness.secrets.get('webchat:deepseek-web:auth'), deepseekSession, 'the existing deepseek-web session is untouched')
    assert.match(harness.secrets.get('webchat:qwen-web:auth'), /QWEN-TOKEN/)

    const saved = harness.store.get('router.config')
    const qwen = saved.providers.find((item) => item.transport === 'qwen-web')
    assert.ok(qwen, 'the qwen-web provider is created')
    assert.deepEqual(qwen.keys.map((key) => key.secretKey), ['webchat:qwen-web:auth'], 'the new provider points at its own secret')
    assert.equal(saved.providers.find((item) => item.transport === 'deepseek-web').keys[0].secretKey, 'webchat:deepseek-web:auth')

    const after = await harness.call('router.webchat.auth.status', { provider: 'qwen-web' })
    const deepseekAfter = await harness.call('router.webchat.auth.status', { provider: 'deepseek-web' })
    assert.equal(after.configured, true)
    assert.equal(after.secretKey, 'webchat:qwen-web:auth')
    assert.equal(deepseekAfter.configured, true, 'deepseek-web still reads its own session')
  } finally {
    await harness.restore()
  }
})

test('router.webchat.auth.paste keeps an existing web-chat provider key name', async () => {
  const qwen = providerFromPreset('qwen-web', { apiKeySecretKey: 'CUSTOM_QWEN_KEY' })
  const harness = await activateWebChatHarness({
    providers: [qwen],
    secrets: { CUSTOM_QWEN_KEY: JSON.stringify({ token: 'OLD-QWEN' }) },
    fetch: qwenProbeFetch
  })
  try {
    const pasted = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'NEW-QWEN' } })
    assert.equal(pasted.secretKey, 'CUSTOM_QWEN_KEY')
    assert.match(harness.secrets.get('CUSTOM_QWEN_KEY'), /NEW-QWEN/)
    assert.equal(harness.secrets.has('webchat:qwen-web:auth'), false, 'no second secret is created for an existing provider')
  } finally {
    await harness.restore()
  }
})

test('router.webchat.auth handlers find a renamed provider by its transport', async () => {
  const qwen = { ...providerFromPreset('qwen-web', { apiKeySecretKey: 'CUSTOM_QWEN_KEY' }), name: 'my-qwen' }
  const harness = await activateWebChatHarness({
    providers: [qwen],
    secrets: { CUSTOM_QWEN_KEY: JSON.stringify({ token: 'OLD-QWEN' }) },
    fetch: qwenProbeFetch
  })
  try {
    // The panel always sends the transport id, never the renamed provider name.
    const before = await harness.call('router.webchat.auth.status', { provider: 'qwen-web' })
    assert.equal(before.configured, true, 'status resolves the renamed provider')
    assert.equal(before.secretKey, 'CUSTOM_QWEN_KEY')

    const pasted = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'NEW-QWEN' } })
    assert.equal(pasted.secretKey, 'CUSTOM_QWEN_KEY')
    assert.match(harness.secrets.get('CUSTOM_QWEN_KEY'), /NEW-QWEN/)
    assert.equal(harness.secrets.has('webchat:qwen-web:auth'), false, 'no orphan secret is written for a renamed provider')
    const saved = harness.store.get('router.config')
    assert.deepEqual(saved.providers.map((item) => [item.name, item.keys[0].secretKey]), [['my-qwen', 'CUSTOM_QWEN_KEY']], 'the renamed provider is not duplicated or re-keyed')
  } finally {
    await harness.restore()
  }
})

test('router.webchat.auth handlers ignore a non-webchat provider that shares a transport id', async () => {
  const ordinary = {
    name: 'qwen-web',
    baseUrl: 'https://api.example.com/v1',
    protocols: ['openai'],
    models: [{ id: 'qwen3-max' }],
    keys: [{ id: 'key-1', secretKey: 'ORDINARY_QWEN_KEY', enabled: true }]
  }
  const harness = await activateWebChatHarness({
    providers: [ordinary],
    secrets: { ORDINARY_QWEN_KEY: 'sk-ordinary' },
    fetch: qwenProbeFetch
  })
  try {
    const before = await harness.call('router.webchat.auth.status', { provider: 'qwen-web' })
    assert.equal(before.configured, false, 'the ordinary provider is not read as a signed-in web chat')

    const pasted = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'QWEN-TOKEN' } })
    assert.equal(pasted.secretKey, 'webchat:qwen-web:auth')
    assert.equal(harness.secrets.get('ORDINARY_QWEN_KEY'), 'sk-ordinary', 'the ordinary provider API key is untouched')
    assert.match(harness.secrets.get('webchat:qwen-web:auth'), /QWEN-TOKEN/)

    const saved = harness.store.get('router.config')
    const ordinaryAfter = saved.providers.find((item) => item.name === 'qwen-web')
    const webchat = saved.providers.find((item) => item.transport === 'qwen-web')
    assert.equal(ordinaryAfter.transport, undefined, 'the ordinary provider keeps its name')
    assert.deepEqual(ordinaryAfter.keys.map((key) => key.secretKey), ['ORDINARY_QWEN_KEY'], 'the ordinary provider keeps its own keys')
    assert.ok(ordinaryAfter && webchat, 'the web-chat provider is created next to the ordinary one')
    assert.equal(webchat.name, 'qwen-web-2', 'the web-chat provider takes a unique name')
    assert.equal(webchat.keys[0].secretKey, 'webchat:qwen-web:auth')

    // Reconnecting updates the web-chat provider only, never the ordinary one.
    const again = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'QWEN-TOKEN-2' } })
    assert.equal(again.secretKey, 'webchat:qwen-web:auth')
    const after = harness.store.get('router.config')
    const ordinaryAgain = after.providers.find((item) => item.name === 'qwen-web')
    assert.deepEqual(ordinaryAgain.keys.map((key) => key.secretKey), ['ORDINARY_QWEN_KEY'], 'reconnect never adds the web-chat secret to the ordinary provider')
    assert.equal(after.providers.filter((item) => item.transport === 'qwen-web').length, 1, 'reconnect does not duplicate the web-chat provider')
    const statusAfter = await harness.call('router.webchat.auth.status', { provider: 'qwen-web' })
    assert.equal(statusAfter.configured, true, 'status finds the web-chat provider by transport')
  } finally {
    await harness.restore()
  }
})

test('router.webchat.auth handlers match a web-chat provider by transport, not a colliding name', async () => {
  const deepseek = { ...providerFromPreset('deepseek-web', { apiKeySecretKey: 'webchat:deepseek-web:auth' }), name: 'qwen-web' }
  const harness = await activateWebChatHarness({
    providers: [deepseek],
    secrets: { 'webchat:deepseek-web:auth': JSON.stringify({ token: 'DS-TOKEN', cookie: 'ds-cookie' }) },
    fetch: qwenProbeFetch
  })
  try {
    const qwenStatus = await harness.call('router.webchat.auth.status', { provider: 'qwen-web' })
    assert.equal(qwenStatus.configured, false, 'the deepseek-web provider named qwen-web is not reported as Qwen')
    const deepseekStatus = await harness.call('router.webchat.auth.status', { provider: 'deepseek-web' })
    assert.equal(deepseekStatus.configured, true, 'it is still found by its own transport')
    assert.equal(deepseekStatus.secretKey, 'webchat:deepseek-web:auth')

    const pasted = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'QWEN-TOKEN' } })
    assert.equal(pasted.secretKey, 'webchat:qwen-web:auth')
    assert.match(harness.secrets.get('webchat:deepseek-web:auth'), /DS-TOKEN/, 'the deepseek secret is untouched')
    assert.match(harness.secrets.get('webchat:qwen-web:auth'), /QWEN-TOKEN/)
  } finally {
    await harness.restore()
  }
})

test('router.webchat.auth.paste repairs a provider left pointing at another transport secret', async () => {
  const deepseek = providerFromPreset('deepseek-web', { apiKeySecretKey: 'webchat:deepseek-web:auth' })
  // What the old deepseek-web fallback left behind: qwen-web pointing at the
  // deepseek secret.
  const damagedQwen = providerFromPreset('qwen-web', { apiKeySecretKey: 'webchat:deepseek-web:auth' })
  // A provider that already gained its own key next to the stale one must end
  // up with a single reference, not a duplicate.
  damagedQwen.keys.push({ id: 'auth', secretKey: 'webchat:qwen-web:auth', enabled: true })
  const deepseekSession = JSON.stringify({ token: 'DS-TOKEN', cookie: 'ds-cookie' })
  const harness = await activateWebChatHarness({
    providers: [deepseek, damagedQwen],
    secrets: {
      'webchat:deepseek-web:auth': deepseekSession,
      'webchat:qwen-web:auth': JSON.stringify({ token: 'OLD-QWEN' })
    },
    fetch: qwenProbeFetch
  })
  try {
    const pasted = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'NEW-QWEN' } })
    assert.equal(pasted.secretKey, 'webchat:qwen-web:auth')
    assert.equal(harness.secrets.get('webchat:deepseek-web:auth'), deepseekSession, 'the deepseek session is never overwritten')
    assert.match(harness.secrets.get('webchat:qwen-web:auth'), /NEW-QWEN/)

    const saved = harness.store.get('router.config')
    const qwen = saved.providers.find((item) => item.transport === 'qwen-web')
    assert.deepEqual(qwen.keys.map((key) => key.secretKey), ['webchat:qwen-web:auth'], 'the damaged key now points at its own secret')
    const deepseekAfter = await harness.call('router.webchat.auth.status', { provider: 'deepseek-web' })
    assert.equal(deepseekAfter.configured, true, 'deepseek-web still reads its own session')
  } finally {
    await harness.restore()
  }
})

test('router.webchat.auth.paste re-enables a disabled web-chat key', async () => {
  const qwen = providerFromPreset('qwen-web', { apiKeySecretKey: 'webchat:qwen-web:auth' })
  qwen.keys[0].enabled = false
  const harness = await activateWebChatHarness({
    providers: [qwen],
    secrets: { 'webchat:qwen-web:auth': JSON.stringify({ token: 'OLD-QWEN' }) },
    fetch: qwenProbeFetch
  })
  try {
    const pasted = await harness.call('router.webchat.auth.paste', { provider: 'qwen-web', json: { token: 'NEW-QWEN' } })
    assert.equal(pasted.secretKey, 'webchat:qwen-web:auth')
    const saved = harness.store.get('router.config')
    const provider = saved.providers.find((item) => item.transport === 'qwen-web')
    assert.equal(provider.keys[0].enabled, true, 're-authenticating re-enables the credential')
    assert.match(harness.secrets.get('webchat:qwen-web:auth'), /NEW-QWEN/)
  } finally {
    await harness.restore()
  }
})

test('router.webchat.auth.paste ignores a caller-supplied secret from another transport', async () => {
  const deepseek = providerFromPreset('deepseek-web', { apiKeySecretKey: 'webchat:deepseek-web:auth' })
  const deepseekSession = JSON.stringify({ token: 'DS-TOKEN', cookie: 'ds-cookie' })
  const harness = await activateWebChatHarness({
    providers: [deepseek],
    secrets: { 'webchat:deepseek-web:auth': deepseekSession },
    fetch: qwenProbeFetch
  })
  try {
    const pasted = await harness.call('router.webchat.auth.paste', {
      provider: 'qwen-web',
      json: { token: 'QWEN-TOKEN' },
      secretKey: 'webchat:deepseek-web:auth'
    })
    assert.equal(pasted.secretKey, 'webchat:qwen-web:auth', 'a foreign caller-supplied secret is ignored')
    assert.equal(harness.secrets.get('webchat:deepseek-web:auth'), deepseekSession, 'the deepseek session is untouched')
    assert.match(harness.secrets.get('webchat:qwen-web:auth'), /QWEN-TOKEN/)
  } finally {
    await harness.restore()
  }
})

test('router.webchat.resetSession resolves the transport from the provider or its transport name', async () => {
  const deepseek = providerFromPreset('deepseek-web', { apiKeySecretKey: 'webchat:deepseek-web:auth' })
  const customNamed = { ...providerFromPreset('qwen-web', { apiKeySecretKey: 'webchat:qwen-web:auth' }), name: 'my-qwen' }
  // Activate drops web-chat providers whose secrets are missing/unreadable, so
  // seed a valid session for each one to keep them in the config.
  let unexpectedNetwork = 0
  const harness = await activateWebChatHarness({
    providers: [deepseek, customNamed],
    secrets: {
      'webchat:deepseek-web:auth': JSON.stringify({ token: 'DS-TOKEN', cookie: 'ds-cookie' }),
      'webchat:qwen-web:auth': JSON.stringify({ token: 'QWEN-TOKEN' })
    },
    fetch: async (url) => {
      unexpectedNetwork++
      throw new Error(`unexpected fetch: ${url}`)
    }
  })
  try {
    const byTransportName = await harness.call('router.webchat.resetSession', { provider: 'qwen-web', all: true })
    assert.equal(byTransportName.key, 'webchat:qwen-web:*', 'a transport name does not fall back to deepseek-web')
    const byProviderName = await harness.call('router.webchat.resetSession', { provider: 'my-qwen', all: true })
    assert.equal(byProviderName.key, 'webchat:qwen-web:*', 'a renamed provider uses its own transport')
    const unknown = await harness.call('router.webchat.resetSession', { provider: 'not-a-provider', all: true })
    assert.deepEqual(unknown, { ok: true, removed: 0, key: '' }, 'an unknown name is a no-op instead of clearing deepseek-web')
    assert.equal(unexpectedNetwork, 0, 'resetSession makes no upstream calls')
  } finally {
    await harness.restore()
  }
})

test('router.keyUsage does not let a cached reading clear a mark written after it', async () => {
  const store = new Map()
  const secrets = new Map([['metered-key-1', 'sk-metered']])
  const handlers = new Map()
  const provider = {
    ...deepseekProvider,
    name: 'metered-pool',
    keys: [{ id: 'k1', secretKey: 'metered-key-1', enabled: true }],
    usageFetch: {
      connectors: [{
        endpoint: 'https://usage.example.test/balance',
        mapping: { meters: [{ id: 'usd', kind: 'balance', limit: 10, used: '$.spent' }] }
      }]
    }
  }
  const seed = normalizeConfig({
    providers: [provider],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const makeOrca = () => ({
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => {
        store.set(key, clone(value))
      }
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: {
      get: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      set: async (key, value) => {
        secrets.set(key, value)
      },
      delete: async (key) => {
        secrets.delete(key)
      }
    },
    host: { call: async () => null },
    panels: {
      handle: (name, fn) => handlers.set(name, fn),
      post: () => {}
    },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  })
  const { default: activate } = await import('../worker/main.mjs')
  const originalFetch = globalThis.fetch
  let usageCalls = 0
  globalThis.fetch = async (url) => {
    // Ignore the background models.dev refresh activate() kicks off.
    if (!String(url).includes('usage.example.test')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    usageCalls++
    return new Response(JSON.stringify({ spent: 3 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    store.set('router.config', clone(seed))
    await activate(makeOrca())
    const call = (name, input) => handlers.get(name)(input)
    // 1) Fill the per-key usage cache while the key looks healthy.
    const first = await call('router.keyUsage', {})
    const cachedAt = first.providers[0].keys[0].fetchedAt
    assert.equal(usageCalls, 1)
    // 2) A 429 then writes a quota mark for the same credential.
    store.set('router.runtime', {
      version: 1,
      savedAt: Date.now(),
      keyBlocks: [['metered-key-1', {
        reason: 'quota',
        code: 'insufficient_quota',
        until: Date.now() + 60_000,
        markedAt: Date.now()
      }]]
    })
    await activate(makeOrca())
    const blockOf = async () => (await call('router.status', {}))
      .providers.find((item) => item.name === 'metered-pool').keyUsage[0].block ?? null
    assert.equal((await blockOf())?.reason, 'quota')
    // 3) A panel poll inside the 60s cache window is not evidence: the reading
    // predates the mark even though it shows headroom.
    const polled = await call('router.keyUsage', {})
    assert.equal(usageCalls, 1, 'the poll reused the cached reading')
    assert.equal(polled.providers[0].keys[0].fetchedAt, cachedAt)
    assert.equal((await blockOf())?.reason, 'quota', 'a reading from before the mark cannot lift it')
    // 4) An explicit refresh fetches after the mark and clears it.
    await new Promise((resolve) => setTimeout(resolve, 5))
    await call('router.keyUsage', { refresh: true })
    assert.equal(usageCalls, 2)
    assert.equal(await blockOf(), null)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('router.keyBlock.clear falls back to the credential name when the provider name is stale', async () => {
  const store = new Map()
  const secrets = new Map()
  const handlers = new Map()
  const seed = normalizeConfig({
    providers: [{ ...deepseekProvider, keys: [{ id: 'renamed-key', secretKey: 'deepseek-key-1', enabled: true }] }],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })
  const clone = (value) => JSON.parse(JSON.stringify(value))
  store.set('router.config', clone(seed))
  store.set('router.runtime', {
    version: 1,
    savedAt: Date.now(),
    keyBlocks: [['deepseek-key-1', { reason: 'window', code: '', until: Date.now() + 60_000 }]]
  })
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => {
        store.set(key, clone(value))
      }
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: {
      get: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      set: async (key, value) => {
        secrets.set(key, value)
      },
      delete: async (key) => {
        secrets.delete(key)
      }
    },
    host: { call: async () => null },
    panels: {
      handle: (name, fn) => handlers.set(name, fn),
      post: () => {}
    },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const { default: activate } = await import('../worker/main.mjs')
  await activate(orca)
  const call = (name, input) => handlers.get(name)(input)
  const blockOf = async () => {
    const status = await call('router.status', {})
    return status.providers.find((provider) => provider.name === 'deepseek').keyUsage[0].block ?? null
  }
  assert.equal((await blockOf())?.reason, 'window')
  // The panel may still send an old provider name after a rename; the mark is
  // keyed by credential, so the clear falls back to a global keyRef lookup.
  const cleared = await call('router.keyBlock.clear', { provider: 'renamed-provider', secretKey: 'deepseek-key-1', id: 'renamed-key' })
  assert.deepEqual(cleared, { ok: true, cleared: true })
  assert.equal(await blockOf(), null)
  const again = await call('router.keyBlock.clear', { provider: 'renamed-provider', secretKey: 'deepseek-key-1', id: 'renamed-key' })
  assert.deepEqual(again, { ok: true, cleared: false })
})

// ---------------------------------------------------------------------------
// Native Gemini protocol.
// ---------------------------------------------------------------------------

const geminiProvider = {
  name: 'google-gemini',
  baseUrl: 'https://generativelanguage.googleapis.com',
  protocols: ['gemini'],
  models: [{ id: 'gemini-2.5-flash' }],
  keys: [{ id: 'k1', secretKey: 'gemini-secret', enabled: true }]
}

const geminiConfig = (overrides = {}) => testConfig({
  providers: [geminiProvider],
  defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
  ...overrides
})

const geminiReply = (text, usage = { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 }) => JSON.stringify({
  responseId: 'g1',
  modelVersion: 'gemini-2.5-flash',
  candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
  usageMetadata: usage
})

test('openAIToGemini maps system, messages and tools', () => {
  const body = openAIToGemini({
    model: 'gemini-2.5-flash',
    max_tokens: 32,
    temperature: 0.2,
    messages: [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: null, tool_calls: [{ id: 't1', function: { name: 'read', arguments: '{"file":"a.ts"}' } }] },
      { role: 'tool', tool_call_id: 't1', content: 'done' }
    ],
    tools: [{ type: 'function', function: { name: 'read', description: 'r', parameters: { type: 'object' } } }]
  })
  assert.equal(body.model, undefined)
  assert.deepEqual(body.systemInstruction, { parts: [{ text: 'be brief' }] })
  assert.equal(body.generationConfig.maxOutputTokens, 32)
  assert.equal(body.generationConfig.temperature, 0.2)
  assert.equal(body.contents[0].role, 'user')
  assert.deepEqual(body.contents[0].parts, [{ text: 'hi' }])
  assert.equal(body.contents[1].parts[0].functionCall.name, 'read')
  assert.equal(body.contents[2].parts[0].functionResponse.name, 'read')
  assert.equal(body.tools[0].functionDeclarations[0].name, 'read')
})

test('geminiResponseToOpenAI maps text, tool calls and usage', () => {
  const reply = geminiResponseToOpenAI({
    responseId: 'g1',
    candidates: [{ content: { parts: [{ text: 'hello' }, { functionCall: { name: 'read', args: { file: 'a.ts' } } }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 3, totalTokenCount: 7 }
  }, 'gemini-2.5-flash')
  assert.equal(reply.choices[0].message.content, 'hello')
  assert.equal(reply.choices[0].message.tool_calls[0].function.name, 'read')
  assert.equal(reply.choices[0].finish_reason, 'tool_calls')
  assert.deepEqual(reply.usage, { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 })
})

test('proxies an OpenAI request to native Gemini generateContent', async () => {
  const seen = []
  await withSidecar(geminiConfig(), async (url, init) => {
    seen.push({ url, init })
    return new Response(geminiReply('hi there'), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'google-gemini/gemini-2.5-flash', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    const json = await res.json()
    assert.equal(json.choices[0].message.content, 'hi there')
    assert.equal(json.usage.prompt_tokens, 5)
    assert.match(seen[0].url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash:generateContent$/)
    assert.equal(seen[0].init.headers['x-goog-api-key'], 'gm-key')
    assert.equal(seen[0].init.headers.authorization, undefined)
    assert.equal(seen[0].init.headers['x-api-key'], undefined)
    const upstreamBody = JSON.parse(seen[0].init.body)
    assert.equal(upstreamBody.model, undefined)
    assert.deepEqual(upstreamBody.systemInstruction, { parts: [{ text: 'be brief' }] })
    assert.equal(upstreamBody.contents[0].parts[0].text, 'hi')
    assert.equal(sidecar.logs[0].resolvedModel, 'gemini-2.5-flash')
    assert.deepEqual(sidecar.logs[0].tokens, { input: 5, output: 2, cache: 0 })
  }, { 'gemini-secret': 'gm-key' })
})

test('translates Anthropic messages to native Gemini and back', async () => {
  const seen = []
  await withSidecar(geminiConfig(), async (url, init) => {
    seen.push({ url, init })
    return new Response(geminiReply('hello'), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'google-gemini/gemini-2.5-flash', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    const json = await res.json()
    assert.equal(json.content[0].text, 'hello')
    assert.equal(json.usage.input_tokens, 5)
    const upstreamBody = JSON.parse(seen[0].init.body)
    assert.equal(upstreamBody.generationConfig.maxOutputTokens, 16)
  }, { 'gemini-secret': 'gm-key' })
})

test('streams a Gemini response to an OpenAI client without leaking a stream flag', async () => {
  const seen = []
  await withSidecar(geminiConfig(), async (url, init) => {
    seen.push({ url, init })
    return new Response(geminiReply('OK', { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'google-gemini/gemini-2.5-flash', max_tokens: 32, stream: true, messages: [{ role: 'user', content: 'say OK' }] })
    })
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.match(text, /data: /)
    assert.match(text, /\[DONE\]/)
    assert.match(text, /OK/)
    const upstreamBody = JSON.parse(seen[0].init.body)
    assert.equal('stream' in upstreamBody, false)
    assert.deepEqual(sidecar.logs[0].tokens, { input: 3, output: 1, cache: 0 })
  }, { 'gemini-secret': 'gm-key' })
})

test('forwards a buffered upstream error instead of faking a stream', async () => {
  const config = testConfig({
    providers: [{ name: 'openai', baseUrl: 'https://api.openai.com/v1', protocols: ['openai'], models: [{ id: 'gpt-4o' }], keys: [] }]
  })
  await withSidecar(config, async () => new Response(
    JSON.stringify({ error: { message: 'upstream rejected the payload' } }),
    { status: 400, headers: { 'content-type': 'application/json' } }
  ), async (base) => {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'openai/gpt-4o', max_tokens: 8, stream: true, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 400)
    assert.match(await res.text(), /upstream rejected the payload/)
  })
})

// ---------------------------------------------------------------------------
// Client key token/image limits and request hardening.
// ---------------------------------------------------------------------------

test('enforces a client API key token limit from recorded usage', async () => {
  const config = testConfig({
    clientKeys: [{ id: 'tokenmeter', name: 'Tokens', secretKey: 'client-token', enabled: true, limits: { tpd: 5 } }]
  })
  await withSidecar(config, async () => new Response(
    JSON.stringify({ id: 'r', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 4, completion_tokens: 4 } }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  ), async (base) => {
    const call = () => fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-token' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal((await call()).status, 200) // records 8 tokens
    const limited = await call()
    assert.equal(limited.status, 429)
    assert.match((await limited.json()).error.message, /token rate limit/)
  }, { 'client-token': 'sk-token' })
})

test('enforces a client API key image limit on image generation', async () => {
  const config = testConfig({
    clientKeys: [{ id: 'imgmeter', name: 'Images', secretKey: 'client-img', enabled: true, limits: { ipd: 2 } }]
  })
  await withSidecar(config, async () => new Response(
    JSON.stringify({ created: 1, data: [] }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  ), async (base) => {
    const call = (n) => fetch(`${base}/v1/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-img' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', prompt: 'cat', n })
    })
    assert.equal((await call(2)).status, 200)
    assert.equal((await call(1)).status, 429)
  }, { 'client-img': 'sk-img' })
})

test('rejects a malformed JSON body with 400', async () => {
  let called = false
  await withSidecar(testConfig(), async () => {
    called = true
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json'
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, 'invalid_json')
  })
  assert.equal(called, false)
})

test('reports a missing model as 400 model_required', async () => {
  await withSidecar(testConfig(), async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }), async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [] })
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, 'model_required')
  })
})

test('normalizeConfig keeps top-level model descriptions', () => {
  const normalized = normalizeConfig({
    providers: [],
    modelDescriptions: { 'fast-alias': 'Cheap and fast' }
  })
  assert.deepEqual(normalized.modelDescriptions, { 'fast-alias': 'Cheap and fast' })
})

test('normalizeConfig preserves the router default model', () => {
  const normalized = normalizeConfig({
    providers: [],
    defaultModel: 'pgs/deepseek-v4.1-flash'
  })
  assert.equal(normalized.defaultModel, 'pgs/deepseek-v4.1-flash')
})

test('normalizeConfig dedupes modelOrder and tolerates malformed input', () => {
  assert.deepEqual(normalizeConfig({ providers: [], modelOrder: ['a/b', 'a/b', '  ', 'c/d'] }).modelOrder, ['a/b', 'c/d'])
  assert.deepEqual(normalizeConfig({ providers: [], modelOrder: 'nope' }).modelOrder, [])
  assert.deepEqual(normalizeConfig({ providers: [] }).modelOrder, [])
})

test('normalizeConfig keeps the persistLogs opt-in without changing other configs', () => {
  assert.equal(normalizeConfig({ providers: [] }).persistLogs, false)
  assert.equal(normalizeConfig({ providers: [], persistLogs: true }).persistLogs, true)
  assert.equal(normalizeConfig({ providers: [], persistLogs: false }).persistLogs, false)
})

test('convertClaudeCodeRouterConfig imports model aliases and profiles', () => {
  const result = convertClaudeCodeRouterConfig({
    Providers: [{
      name: 'OpenAI',
      api_base_url: 'https://api.openai.com/v1',
      api_key: 'sk-openai',
      models: [{ id: 'gpt-4o' }]
    }],
    aliases: {
      'fast-tier': 'openai/gpt-4o'
    },
    profile: {
      claudeCode: { model: 'openai/gpt-4o' }
    }
  })
  assert.equal(result.config.providers.length, 1)
  assert.equal(result.config.aliases['fast-tier'], 'openai/gpt-4o')
  assert.ok(result.config.agentProfiles.some((p) => p.agent === 'claude-code' && p.model === 'openai/gpt-4o'))
  assert.equal(result.secrets[0].value, 'sk-openai')
})

test('decryptOmniRouteCredential decrypts AES-256-GCM ciphertext', () => {
  const secret = 'dee38b1954c61fc6fee239e77177d40a108659b7fd3817705c742c16d565de65'
  const ciphertext = 'enc:v1:ce2861ccd4ca754c35d8624ce638a020:e78adb38b9ca2aa4804d1685256c4a482818aa2af859034a1d5d37b94eee5b2f238a9149793235838e00d5586007146788d04ff8c6d51c2d2ae643a38da204ef:46366d8395c5ad92c3d1b9109bf630f4'
  const decrypted = decryptOmniRouteCredential(ciphertext, secret)
  assert.equal(decrypted, 'NddEIsF3emsnsRCl14JJW5c0UAxh9BeBUp2oGJeE3e95dB3pQCGPcYW9pREffDFL')
  assert.equal(decryptOmniRouteCredential('plain-token', secret), 'plain-token')
})

test('convertOmniRouteConfig converts nodes, connections, combos, and aliases', () => {
  const omni = {
    providerNodes: [
      { id: 'ollama-node', name: 'Ollama Local', baseUrl: 'http://localhost:11434/v1', apiType: 'openai_chat' }
    ],
    providerConnections: [
      { id: 'conn-ollama', provider: 'ollama-node', name: 'Local Ollama', apiKey: 'ollama-secret', defaultModel: 'llama3' },
      { id: 'conn-ant', provider: 'anthropic', name: 'Anthropic Key', apiKey: 'sk-ant-test', priority: 1, rateLimitOverrides: { rpm: 60 } }
    ],
    combos: [
      {
        name: 'coding-combo',
        data: JSON.stringify({
          steps: [
            { kind: 'model', model: 'anthropic/claude-3-7-sonnet' },
            { kind: 'model', model: 'openai/gpt-4o' }
          ]
        })
      }
    ],
    modelAliases: {
      'dev-fast': 'ollama-node/llama3'
    },
    customModels: {
      'ollama-node': ['llama3:latest', 'qwen2.5-coder']
    },
    apiKeys: [
      { id: 'client-key-1', name: 'Dev Key', key: 'sk-omni-client', limits: { rpm: 30 } }
    ]
  }

  const result = convertOmniRouteConfig(omni)
  assert.equal(result.config.providers.length, 2)

  const ollama = result.config.providers.find((p) => p.name === 'ollama-local')
  assert.ok(ollama)
  assert.equal(ollama.baseUrl, 'http://localhost:11434/v1')
  assert.ok(ollama.models.some((m) => m.id === 'llama3'))
  assert.ok(ollama.models.some((m) => m.id === 'qwen2.5-coder'))

  const anthropic = result.config.providers.find((p) => p.name === 'anthropic')
  assert.ok(anthropic)
  assert.equal(anthropic.baseUrl, 'https://api.anthropic.com/v1')
  assert.equal(anthropic.keys[0].priority, 1)
  assert.equal(anthropic.keys[0].limits.rpm, 60)

  assert.equal(result.config.policies.length, 1)
  assert.equal(result.config.policies[0].name, 'Combo: coding-combo')
  assert.equal(result.config.policies[0].rewrites[0].value, 'anthropic/claude-3-7-sonnet')
  assert.deepEqual(result.config.policies[0].fallback.models, ['openai/gpt-4o'])

  assert.equal(result.config.aliases['coding-combo'], 'anthropic/claude-3-7-sonnet')
  assert.equal(result.config.aliases['dev-fast'], 'ollama-node/llama3')

  assert.equal(result.config.clientKeys.length, 1)
  assert.equal(result.secrets.find((s) => s.secretKey === 'imported.clientKeys.client-key-1').value, 'sk-omni-client')
})

test('convertOmniRouteConfig maps old preset ids to the current models.dev ids', () => {
  assert.equal(LEGACY_PRESET_IDS.bailian, 'alibaba-cn')
  const catalog = {
    'alibaba-cn': { name: 'Alibaba (China)', api: 'https://dashscope.aliyuncs.com/compatible-mode/v1', npm: '@ai-sdk/openai-compatible', models: { 'qwen-plus': {} } },
    google: { name: 'Google', api: 'https://generativelanguage.googleapis.com', npm: '@ai-sdk/google', models: {} }
  }
  const result = convertOmniRouteConfig({
    providerConnections: [
      { id: 'c1', provider: 'bailian', apiKey: 'sk-bailian' },
      { id: 'c2', provider: 'gemini', apiKey: 'sk-gemini' }
    ],
    combos: [{ name: 'old', data: JSON.stringify({ steps: [{ model: 'moonshot/kimi-k2.7-code' }] }) }]
  }, { catalog })
  const bailian = result.config.providers.find((p) => p.name === 'alibaba-cn')
  assert.ok(bailian, 'old id bailian imports as the models.dev preset')
  assert.equal(bailian.baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  // Imported presets carry the catalog's models, not an empty list.
  assert.deepEqual(bailian.models.map((m) => m.id), ['qwen-plus'])
  assert.ok(result.config.providers.some((p) => p.name === 'google'), 'old id gemini imports as google')
  assert.equal(result.config.aliases.old, 'moonshotai-cn/kimi-k2.7-code')
})

test('mergeRouterConfigs merges CCR and OmniRoute configs cleanly', () => {
  const ccr = convertClaudeCodeRouterConfig({
    Providers: [{ name: 'DeepSeek', api_base_url: 'https://api.deepseek.com', api_key: 'sk-deep', models: ['deepseek-chat'] }],
    aliases: { fast: 'deepseek/deepseek-chat' }
  })
  const omni = convertOmniRouteConfig({
    providerNodes: [{ id: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', apiType: 'openai' }],
    providerConnections: [{ id: 'conn-1', provider: 'ollama', apiKey: 'ollama-key' }],
    modelAliases: { smart: 'anthropic/claude-sonnet-4-6' }
  })

  const merged = mergeRouterConfigs(ccr.config, omni.config, ccr.secrets, omni.secrets)
  assert.equal(merged.config.providers.length, 2)
  assert.ok(merged.config.providers.some((p) => p.name === 'deepseek'))
  assert.ok(merged.config.providers.some((p) => p.name === 'ollama'))
  assert.equal(merged.config.aliases.fast, 'deepseek/deepseek-chat')
  assert.equal(merged.config.aliases.smart, 'anthropic/claude-sonnet-4-6')
  assert.equal(merged.secrets.length, 2)
})

test('detectAndConvertConfig identifies formats automatically', () => {
  const ccrRaw = { Providers: [{ name: 'Test', api_base_url: 'http://test' }] }
  assert.equal(detectAndConvertConfig(ccrRaw).type, 'ccr')

  const omniRaw = { providerConnections: [{ provider: 'openai', apiKey: 'sk-123' }] }
  assert.equal(detectAndConvertConfig(omniRaw).type, 'omniroute')

  const nativeRaw = { version: 2, token: 'orca-router', providers: [], routes: [] }
  assert.equal(detectAndConvertConfig(nativeRaw).type, 'native')
})


// ---------------------------------------------------------------------------
// Concrete issue fixes
// ---------------------------------------------------------------------------

test('logBodyCapture=none disables request log collection but preserves usage stats', async () => {
  const config = testConfig({ logBodyCapture: 'none' })
  await withSidecar(config, async () => new Response(
    JSON.stringify({ id: 'r1', choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  ), async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.equal(sidecar.logs.length, 0)
    const usage = sidecar.usage()
    assert.equal(usage.requests, 1)
    assert.equal(usage.totalTokens, 7)
  })
})

test('provider auth does not forward client gateway credentials upstream', async () => {
  let seenAuth = null
  await withSidecar(testConfig(), async (url, init) => {
    seenAuth = init.headers.authorization
    return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }), {
      status: 200, headers: { 'content-type': 'application/json' }
    })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer client-gateway-token' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal(res.status, 200)
    // no provider key configured and client auth must not be leaked
    assert.equal(seenAuth, undefined)
  })
})

test('parses HTTP-date Retry-After values', async () => {
  let calls = 0
  const config = pooledConfig([
    { id: 'first', secretKey: 'deepseek-key-1', enabled: true },
    { id: 'second', secretKey: 'deepseek-key-2', enabled: true }
  ])
  config.retries = 1
  config.baseDelayMs = 1
  const started = Date.now()
  await withSidecar(
    config,
    async () => {
      calls++
      if (calls === 1) {
        // A credential the provider says is out of quota rotates; the HTTP-date
        // Retry-After only decides the delay before the next key is tried.
        return new Response(JSON.stringify({ error: { code: 'insufficient_quota', message: 'rate limited' } }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': new Date(Date.now() - 1000).toUTCString() }
        })
      }
      return new Response(JSON.stringify({ id: 'r', choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (base) => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
      })
      assert.equal(res.status, 200)
      assert.equal(calls, 2)
      assert.ok(Date.now() - started < 5000)
    },
    { 'deepseek-key-1': 'sk-first', 'deepseek-key-2': 'sk-second' }
  )
})

test('exposes routing headers when enabled', async () => {
  const config = testConfig({ exposeRoutingHeaders: true })
  await withSidecar(config, async () => new Response(
    JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  ), async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-router-provider'), 'deepseek')
    assert.equal(res.headers.get('x-router-model'), 'deepseek-chat')
  })
})

test('requires client auth when binding non-loopback without client keys', async () => {
  const config = testConfig({ bindHost: '0.0.0.0', clientKeys: [] })
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: () => null,
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
    onLog: () => {}
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [] })
    })
    assert.equal(res.status, 401)
  } finally {
    await sidecar.stop()
  }
})

test('safeCaptureBody caps large JSON payloads to limit', () => {
  const hugePayload = JSON.stringify({
    messages: [
      { role: 'user', content: 'A'.repeat(50_000) }
    ]
  })
  const captured = safeCaptureBody(hugePayload, 1024)
  assert.ok(typeof captured === 'string')
  assert.ok(captured.length <= 1040)
  assert.ok(captured.includes('…[truncated]'))
})

test('panelLogEntry strips bulky request/response bodies and headers', async () => {
  const { panelLogEntry } = await import('../worker/main.mjs')
  const rawLog = {
    at: Date.now(),
    upstream: 'anthropic',
    resolvedProvider: 'anthropic',
    route: 'claude-backup',
    credential: 'key-1',
    model: 'claude-3-7-sonnet',
    protocol: 'anthropic_messages',
    stream: true,
    failedOver: true,
    errorCode: 'upstream_failed',
    policyId: 'policy-1',
    status: 500,
    latencyMs: 120,
    attempts: ['anthropic/claude-3-7-sonnet#502', 'deepseek/deepseek-chat'],
    failures: [{ provider: 'anthropic', model: 'claude-3-7-sonnet', status: 502, error: 'bad gateway' }],
    tokens: { input: 1000, output: 500 },
    requestBody: { hugePrompt: 'X'.repeat(500_000) },
    responseBody: { rawError: 'Y'.repeat(500_000) },
    requestHeaders: { 'x-large-header': 'Z'.repeat(10_000) },
    responseHeaders: { 'x-trace': 'W'.repeat(10_000) }
  }
  const panelEntry = panelLogEntry(rawLog)
  assert.equal(panelEntry.requestBody, undefined)
  assert.equal(panelEntry.responseBody, undefined)
  assert.equal(panelEntry.requestHeaders, undefined)
  assert.equal(panelEntry.responseHeaders, undefined)
  assert.equal(panelEntry.upstream, 'anthropic')
  assert.equal(panelEntry.route, 'claude-backup')
  assert.equal(panelEntry.stream, true)
  assert.equal(panelEntry.failedOver, true)
  assert.deepEqual(panelEntry.attempts, ['anthropic/claude-3-7-sonnet#502', 'deepseek/deepseek-chat'])
  assert.equal(panelEntry.failures[0].model, 'claude-3-7-sonnet')
  assert.equal(panelEntry.errorCode, 'upstream_failed')
  assert.equal(panelEntry.policyId, 'policy-1')
  assert.equal(panelEntry.status, 500)
  assert.ok(JSON.stringify(panelEntry).length < 800)
})

test('50 logs stripped for panel status serialize to well under 1 MiB', async () => {
  const { panelLogEntry } = await import('../worker/main.mjs')
  const largeLogs = Array.from({ length: 50 }, (_, i) => ({
    at: Date.now() - i * 1000,
    upstream: 'anthropic',
    resolvedProvider: 'anthropic',
    credential: 'key-1',
    model: 'claude-sonnet-4-5',
    protocol: 'anthropic_messages',
    status: 200,
    latencyMs: 340,
    attempts: ['anthropic'],
    tokens: { input: 1500, output: 400 },
    cost: 0.015,
    requestBody: { conversation: 'Z'.repeat(100_000) },
    responseBody: { text: 'A'.repeat(100_000) }
  }))
  const panelLogs = largeLogs.map(panelLogEntry)
  const jsonSize = Buffer.byteLength(JSON.stringify(panelLogs))
  assert.ok(jsonSize < 50_000, `Expected < 50KB, got ${jsonSize} bytes`)
})

test('non-destructive rate window counting maintains hourly and daily limits', async () => {
  const config = testConfig({
    clientKeys: [{
      id: 'ck-multi',
      name: 'Multi-limit Key',
      secretKey: 'multi-secret',
      limits: { rpm: 2, rph: 3 }
    }]
  })
  let currentTime = 1000000
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: (k) => k === 'multi-secret' ? 'key-abc' : null,
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    onLog: () => {},
    now: () => currentTime
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    const callGateway = () => fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer key-abc' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
    })

    // Request 1 at T=1000000
    let res = await callGateway()
    assert.equal(res.status, 200)

    // Request 2 at T=1000000 + 10s
    currentTime += 10_000
    res = await callGateway()
    assert.equal(res.status, 200)

    // Advance 70s: outside 1-minute window, but still within 1-hour window
    currentTime += 70_000
    // Request 3 (rpm check runs first; must NOT delete previous requests from hourly window!)
    res = await callGateway()
    assert.equal(res.status, 200)

    // Request 4 at same time: within rpm (only 2 in last 60s), but hourly limit is 3, so must hit 429
    res = await callGateway()
    assert.equal(res.status, 429)
    const err = await res.json()
    assert.match(err.error.message, /rate limit reached/)
  } finally {
    await sidecar.stop()
  }
})

test('forwards anthropic-beta header to anthropic upstreams', async () => {
  let seenHeaders = null
  const config = testConfig({
    providers: [{
      name: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      protocols: ['anthropic'],
      models: [{ id: 'claude-3-7-sonnet' }],
      keys: [{ id: 'k1', secretKey: 'ant-key', enabled: true }]
    }]
  })
  await withSidecar(config, async (url, init) => {
    seenHeaders = init.headers
    return new Response(JSON.stringify({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 }
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'prompt-caching-2024-07-31,thinking-2024-11-25'
      },
      body: JSON.stringify({ model: 'anthropic/claude-3-7-sonnet', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.equal(seenHeaders['anthropic-beta'], 'prompt-caching-2024-07-31,thinking-2024-11-25')
  }, { 'ant-key': 'sk-ant-test' })
})

test('a preset provider sends the headers its preset names (OpenRouter app title)', async () => {
  let seenHeaders = null
  const config = testConfig({
    providers: [{
      name: 'openrouter',
      type: 'preset',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      endpoints: [{ baseUrl: 'https://openrouter.ai/api/v1', protocols: ['openai'] }],
      protocols: ['openai'],
      models: [{ id: 'openai/gpt-4o' }],
      keys: [{ id: 'k1', secretKey: 'or-key', enabled: true }]
    }]
  })
  await withSidecar(config, async (url, init) => {
    seenHeaders = init.headers
    return new Response(JSON.stringify({
      id: 'chatcmpl-or', object: 'chat.completion', created: 0, model: 'openai/gpt-4o',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }, async (base) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'openrouter/openai/gpt-4o', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 200)
    assert.equal(seenHeaders['HTTP-Referer'], 'https://github.com/addisflava/orca-llm-router')
    assert.equal(seenHeaders['X-Title'], 'Orca LLM Router')
  }, { 'or-key': 'sk-or-test' })
})

test('safeCaptureBody redacts sensitive values inside SSE data stream lines', () => {
  const sseChunk = 'data: {"secret_key": "sk-1234567890", "password": "pass", "text": "visible"}\n\ndata: [DONE]\n\n'
  const redacted = safeCaptureBody(sseChunk, 500)
  assert.ok(redacted.includes('data:'))
  assert.ok(redacted.includes('"secret_key":"[REDACTED]"'))
  assert.ok(redacted.includes('"password":"[REDACTED]"'))
  assert.ok(redacted.includes('"text":"visible"'))
})

test('translates multimodal images between Anthropic and OpenAI schemas', () => {
  const anthropicReq = {
    model: 'claude-3-sonnet',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'describe this image' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } }
      ]
    }]
  }
  const openAIReq = anthropicToOpenAI(anthropicReq)
  assert.equal(openAIReq.messages[0].content.length, 2)
  assert.equal(openAIReq.messages[0].content[0].type, 'text')
  assert.equal(openAIReq.messages[0].content[1].type, 'image_url')
  assert.match(openAIReq.messages[0].content[1].image_url.url, /^data:image\/png;base64,iVBORw0KGgo/)

  const backToAnthropic = openAIToAnthropic(openAIReq)
  assert.equal(backToAnthropic.messages[0].content[1].type, 'image')
  assert.equal(backToAnthropic.messages[0].content[1].source.type, 'base64')
  assert.equal(backToAnthropic.messages[0].content[1].source.media_type, 'image/png')
})

test('translates Anthropic thinking to OpenAI reasoning_effort and maps reasoning_content back', () => {
  const anthropicReq = {
    model: 'claude-3-7-sonnet',
    thinking: { type: 'enabled', budget_tokens: 16000 },
    messages: [{ role: 'user', content: 'solve puzzle' }]
  }
  const openAIReq = anthropicToOpenAI(anthropicReq)
  assert.equal(openAIReq.reasoning_effort, 'high')
  assert.equal(openAIReq.thinking, undefined)

  const openAIReply = {
    id: 'r1',
    model: 'deepseek-r1',
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: 'answer is 42',
        reasoning_content: 'step 1: compute 6 * 7'
      }
    }]
  }
  const anthropicRes = openAIResponseToAnthropic(openAIReply, 'claude-3-7-sonnet')
  assert.equal(anthropicRes.content[0].type, 'thinking')
  assert.equal(anthropicRes.content[0].thinking, 'step 1: compute 6 * 7')
  assert.equal(anthropicRes.content[1].type, 'text')
  assert.equal(anthropicRes.content[1].text, 'answer is 42')
})

// ---------------------------------------------------------------------------
// Opt-in request optimization: compression, context relay, response cache.
// ---------------------------------------------------------------------------

function postJson(base, body, headers = {}) {
  return fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
}

test('compression normalization clamps modes and sizes', () => {
  assert.deepEqual(normalizeCompression(), {
    enabled: false,
    mode: 'lite',
    minChars: 2000,
    keepRecentMessages: 4,
    toolResults: true,
    systemPrompt: false,
    toolMaxChars: 4000,
    messageMaxChars: 2000
  })
  const normalized = normalizeCompression({ enabled: true, mode: 'nope', minChars: -1, keepRecentMessages: 500, toolMaxChars: 1 })
  assert.equal(normalized.mode, 'lite')
  assert.equal(normalized.minChars, 0)
  assert.equal(normalized.keepRecentMessages, 100)
  assert.equal(normalized.toolMaxChars, 200)
})

test('compression preserves code fences and recent turns while capping old tool output', () => {
  const code = '```js\nconst x = 1;\n\n\n\nconst y = 2;\n```'
  const body = {
    model: 'm',
    messages: [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: `Please inspect:\n${code}\n${'a'.repeat(400)}` },
      { role: 'tool', content: 'tool line\n'.repeat(400) },
      { role: 'user', content: 'recent turn' }
    ]
  }
  const result = compressChatBody(body, {
    protocol: 'openai',
    options: { enabled: true, mode: 'standard', minChars: 0, keepRecentMessages: 1, toolMaxChars: 300 }
  })
  assert.equal(result.changed, true)
  assert.ok(result.body.messages[1].content.includes(code), 'code fence is byte-perfect')
  assert.ok(result.body.messages[2].content.includes('chars omitted by Orca LLM Router'))
  assert.equal(result.body.messages[3].content, 'recent turn')
  assert.equal(body.messages[2].content, 'tool line\n'.repeat(400), 'input body is not mutated')
})

test('aggressive compression shortens old prose but never tool structure', () => {
  const body = {
    model: 'm',
    messages: [
      { role: 'user', content: `old ${'word '.repeat(400)}` },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"a"}' } }] },
      { role: 'tool', content: `result ${'z'.repeat(400)}` },
      { role: 'user', content: 'latest' }
    ]
  }
  const result = compressChatBody(body, {
    protocol: 'openai',
    options: { enabled: true, mode: 'aggressive', minChars: 0, keepRecentMessages: 1, messageMaxChars: 120, toolMaxChars: 200 }
  })
  assert.ok(result.body.messages[0].content.includes('chars omitted'))
  assert.equal(result.body.messages[1].tool_calls[0].id, 'call_1')
  assert.ok(result.body.messages[2].content.includes('chars omitted'))
  assert.equal(result.body.messages[3].content, 'latest')
})

test('anthropic compression leaves tool_use input and recent turns intact', () => {
  const body = {
    model: 'claude',
    system: 'sys',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: `old ${'p'.repeat(500)}` },
          { type: 'tool_result', tool_use_id: 't1', content: `tool ${'q'.repeat(500)}` }
        ]
      },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'read', input: { path: 'a' } }] },
      { role: 'user', content: [{ type: 'text', text: 'recent' }] }
    ]
  }
  const result = compressChatBody(body, {
    protocol: 'anthropic',
    options: { enabled: true, mode: 'aggressive', minChars: 0, keepRecentMessages: 1, messageMaxChars: 120, toolMaxChars: 150 }
  })
  const first = result.body.messages[0].content
  assert.ok(first[0].text.includes('chars omitted'))
  assert.ok(first[1].content.includes('chars omitted'))
  assert.deepEqual(result.body.messages[1].content[0].input, { path: 'a' })
  assert.equal(result.body.messages[2].content[0].text, 'recent')
})

test('context relay digests old turns and keeps the recent window', () => {
  assert.equal(normalizeContextRelay().trigger, 'failover')
  const body = {
    model: 'm',
    messages: [
      { role: 'system', content: `system stays ${'s'.repeat(300)}` },
      { role: 'user', content: 'first line\nsecond line that is long' },
      { role: 'tool', content: 'tool output '.repeat(100) },
      { role: 'user', content: 'recent question' }
    ]
  }
  const result = relayChatBody(body, {
    protocol: 'openai',
    options: { enabled: true, keepRecentMessages: 1, digestChars: 40 }
  })
  assert.equal(result.changed, true)
  assert.equal(result.body.messages[0].content, `system stays ${'s'.repeat(300)}`)
  assert.match(result.body.messages[1].content, /^\[handoff\] first line/)
  assert.match(result.body.messages[2].content, /^\[handoff tool result:/)
  assert.equal(result.body.messages[3].content, 'recent question')
})

test('cache keys ignore the stream flag but include scope, body, and stream options', () => {
  const scope = 'openai\u0000stream\u0000deepseek\u0000deepseek-chat'
  const base = { model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }], stream_options: { include_usage: true } }
  const streamed = canonicalCacheKey({ scope, body: { ...base, stream: true } })
  const buffered = canonicalCacheKey({ scope, body: { ...base, stream: false } })
  assert.equal(streamed, buffered)
  assert.notEqual(streamed, canonicalCacheKey({ scope, body: { ...base, stream: false, stream_options: { include_usage: false } } }))
  assert.notEqual(streamed, canonicalCacheKey({ scope: 'other', body: base }))
  assert.notEqual(streamed, canonicalCacheKey({ scope, body: { ...base, messages: [{ role: 'user', content: 'bye' }] } }))
})

test('cosine similarity and cache normalization behave predictably', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1)
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0)
  assert.equal(cosineSimilarity([1], [1, 0]), 0)
  const cache = normalizeResponseCache({ enabled: true, ttlMs: 1, maxEntries: 0, threshold: 2 })
  assert.equal(cache.ttlMs, 10_000)
  assert.equal(cache.maxEntries, 1)
  assert.equal(cache.threshold, 1)
})

test('semantic params keys ignore prompt wording but keep generation settings', () => {
  const base = {
    model: 'deepseek-chat',
    messages: [{ role: 'system', content: 'be terse' }, { role: 'user', content: 'explain this code' }],
    temperature: 0,
    max_tokens: 128,
    stop: ['\n\n']
  }
  const reworded = {
    ...base,
    messages: [{ role: 'system', content: 'be terse' }, { role: 'user', content: 'explain that code' }]
  }
  assert.equal(semanticParamsKey(base, 'openai'), semanticParamsKey(reworded, 'openai'))
  assert.notEqual(semanticParamsKey(base, 'openai'), semanticParamsKey({ ...base, max_tokens: 256 }, 'openai'))
  assert.notEqual(semanticParamsKey(base, 'openai'), semanticParamsKey({ ...base, temperature: 0.7 }, 'openai'))
  assert.notEqual(semanticParamsKey(base, 'openai'), semanticParamsKey({ ...base, stop: ['END'] }, 'openai'))
  assert.notEqual(
    semanticParamsKey(base, 'openai'),
    semanticParamsKey({ ...base, messages: [...base.messages, { role: 'assistant', content: 'prior answer' }] }, 'openai')
  )
  const withToolCall = {
    ...base,
    messages: [...base.messages, { role: 'assistant', tool_calls: [{ id: '1', type: 'function', function: { name: 'lookup', arguments: '{"id":1}' } }] }]
  }
  assert.notEqual(
    semanticParamsKey(withToolCall, 'openai'),
    semanticParamsKey({
      ...withToolCall,
      messages: [...base.messages, { role: 'assistant', tool_calls: [{ id: '1', type: 'function', function: { name: 'lookup', arguments: '{"id":2}' } }] }]
    }, 'openai')
  )
  // A model change is already part of the cache scope; it must not be the only
  // difference that creates a new params key.
  assert.equal(semanticParamsKey(base, 'openai'), semanticParamsKey({ ...base, model: 'other' }, 'openai'))
})

test('cache eligibility skips tools, images, hot requests, and per-request opt-out', () => {
  const options = normalizeResponseCache({ enabled: true, maxTemperature: 0 })
  const plain = { protocol: 'openai', headers: {}, options, body: { messages: [{ role: 'user', content: 'hello' }] } }
  assert.equal(shouldCacheRequest(plain), true)
  assert.equal(shouldCacheRequest({ ...plain, body: { messages: [{ role: 'user', content: 'hello' }], tools: [{ type: 'function', function: { name: 'x' } }] } }), false)
  assert.equal(shouldCacheRequest({ ...plain, body: { messages: [{ role: 'tool', content: 'result' }] } }), false)
  assert.equal(shouldCacheRequest({ ...plain, body: { messages: [{ role: 'assistant', tool_calls: [{ id: '1' }] }] } }), false)
  assert.equal(shouldCacheRequest({ ...plain, body: { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }] }] } }), false)
  assert.equal(shouldCacheRequest({ ...plain, body: { messages: [{ role: 'user', content: 'hello' }], temperature: 0.7 } }), false)
  assert.equal(shouldCacheRequest({ ...plain, headers: { 'x-router-cache': 'off' } }), false)
  assert.equal(shouldCacheRequest({
    ...plain,
    protocol: 'gemini',
    body: { contents: [{ parts: [{ functionCall: { name: 'x' } }] }] }
  }), false)
})

test('response cache replays an exact non-streaming response without calling upstream', async () => {
  const config = pooledConfig([{ id: 'k', secretKey: 'deepseek-key-1', enabled: true }])
  config.responseCache = normalizeResponseCache({ enabled: true, mode: 'exact', ttlMs: 60_000, maxEntries: 10 })
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(
        JSON.stringify({ id: 'r1', choices: [{ message: { content: 'cached answer' } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
    async (base, sidecar) => {
      const body = { model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'same request' }] }
      const first = await postJson(base, body)
      const firstText = await first.text()
      const second = await postJson(base, body)
      const secondText = await second.text()
      assert.equal(first.status, 200)
      assert.equal(second.status, 200)
      assert.equal(second.headers.get('x-router-cache'), 'hit')
      assert.equal(secondText, firstText)
      assert.equal(calls, 1)
      assert.equal(sidecar.stats.cacheHits, 1)
      assert.equal(sidecar.stats.cacheSavedTokens, 6)
      const usage = sidecar.usage({ window: 'today' })
      assert.equal(usage.cacheHits, 1)
      assert.equal(usage.cacheSavedTokens, 6)
      const firstHeaders = await Promise.resolve(first.headers.get('x-router-cache'))
      assert.notEqual(firstHeaders, 'hit')
    },
    { 'deepseek-key-1': 'secret' }
  )
})

test('response cache stores and replays raw streaming SSE', async () => {
  const config = pooledConfig([{ id: 'k', secretKey: 'deepseek-key-1', enabled: true }])
  config.responseCache = normalizeResponseCache({ enabled: true, mode: 'exact', ttlMs: 60_000, maxEntries: 10 })
  const sse = [
    'data: {"id":"r1","choices":[{"delta":{"content":"hello"}}]}\n\n',
    'data: {"id":"r1","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
    'data: [DONE]\n\n'
  ].join('')
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    async (base) => {
      const body = { model: 'deepseek/deepseek-chat', stream: true, messages: [{ role: 'user', content: 'stream me' }] }
      const first = await postJson(base, body)
      const firstText = await first.text()
      const second = await postJson(base, body)
      const secondText = await second.text()
      assert.equal(first.status, 200)
      assert.equal(second.status, 200)
      assert.equal(second.headers.get('x-router-cache'), 'hit')
      assert.equal(secondText, firstText)
      assert.match(secondText, /\[DONE\]/)
      assert.equal(calls, 1)
    },
    { 'deepseek-key-1': 'secret' }
  )
})

test('semantic cache mode matches near-identical prompts through an embedding provider', async () => {
  const config = pooledConfig([{ id: 'k', secretKey: 'deepseek-key-1', enabled: true }])
  config.responseCache = normalizeResponseCache({
    enabled: true,
    mode: 'semantic',
    ttlMs: 60_000,
    maxEntries: 10,
    threshold: 0.9,
    embeddingProvider: 'deepseek',
    embeddingModel: 'embed-small'
  })
  let chatCalls = 0
  let embeddingCalls = 0
  await withSidecar(
    config,
    async (url) => {
      if (String(url).includes('/embeddings')) {
        embeddingCalls++
        return new Response(JSON.stringify({ data: [{ embedding: [1, 0, 0] }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      chatCalls++
      return new Response(
        JSON.stringify({ id: 'r1', choices: [{ message: { content: 'semantic answer' } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
    async (base) => {
      const firstBody = { model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'explain this code' }] }
      const first = await postJson(base, firstBody)
      const firstText = await first.text()
      const second = await postJson(base, { model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'explain that code' }] })
      const secondText = await second.text()
      assert.equal(second.headers.get('x-router-cache'), 'semantic-hit')
      assert.equal(secondText, firstText)
      assert.equal(chatCalls, 1)
      assert.equal(embeddingCalls, 2)
      // A near-identical prompt with different generation settings must not
      // reuse the stored answer.
      const different = await postJson(base, {
        model: 'deepseek/deepseek-chat',
        messages: [{ role: 'user', content: 'explain that code' }],
        max_tokens: 64
      })
      assert.notEqual(different.headers.get('x-router-cache'), 'semantic-hit')
      assert.equal(chatCalls, 2)
      assert.equal(embeddingCalls, 3)
      // An exact repeat of the original prompt is reported as an exact hit and
      // must not call the embedding provider again.
      const third = await postJson(base, firstBody)
      assert.equal(third.headers.get('x-router-cache'), 'hit')
      assert.equal(await third.text(), firstText)
      assert.equal(embeddingCalls, 3)
      assert.equal(chatCalls, 2)
    },
    { 'deepseek-key-1': 'secret' }
  )
})

test('x-router-cache: off bypasses the response cache', async () => {
  const config = pooledConfig([{ id: 'k', secretKey: 'deepseek-key-1', enabled: true }])
  config.responseCache = normalizeResponseCache({ enabled: true, mode: 'exact', ttlMs: 60_000, maxEntries: 10 })
  let calls = 0
  await withSidecar(
    config,
    async () => {
      calls++
      return new Response(
        JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
    async (base) => {
      const body = { model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'bypass' }] }
      assert.equal((await postJson(base, body)).status, 200)
      const bypassed = await postJson(base, body, { 'x-router-cache': 'off' })
      assert.equal(bypassed.status, 200)
      assert.equal(bypassed.headers.get('x-router-cache'), 'bypass')
      assert.equal(calls, 2)
    },
    { 'deepseek-key-1': 'secret' }
  )
})

test('context relay compacts older turns on failover and keeps the recent window', async () => {
  const primary = {
    name: 'primary',
    baseUrl: 'https://primary.test/v1',
    protocols: ['openai'],
    models: [{ id: 'm' }],
    keys: [{ id: 'p', secretKey: 'primary-key' }]
  }
  const secondary = {
    name: 'secondary',
    baseUrl: 'https://secondary.test/v1',
    protocols: ['openai'],
    models: [{ id: 'm' }],
    keys: [{ id: 's', secretKey: 'secondary-key' }]
  }
  const config = testConfig({
    providers: [primary, secondary],
    routes: [{
      name: 'relay',
      targets: [{ provider: 'primary', model: 'm' }, { provider: 'secondary', model: 'm' }],
      strategy: 'ordered',
      retries: 0
    }],
    contextRelay: { enabled: true, trigger: 'failover', keepRecentMessages: 1, digestChars: 40 },
    retries: 0
  })
  const bodies = []
  await withSidecar(
    config,
    async (url, init) => {
      bodies.push(JSON.parse(init.body))
      if (String(url).includes('primary.test')) {
        return new Response(JSON.stringify({ error: { message: 'boom' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response(
        JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
    async (base) => {
      const response = await postJson(base, {
        model: 'relay',
        messages: [
          { role: 'system', content: 'system stays' },
          { role: 'user', content: 'first line\nsecond line that is long' },
          { role: 'tool', content: 'tool output '.repeat(80) },
          { role: 'user', content: 'recent question' }
        ]
      })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('x-router-context-relay')?.startsWith('compacted'), true)
      assert.equal(bodies.length, 2)
      assert.equal(bodies[0].messages[1].content, 'first line\nsecond line that is long')
      assert.match(bodies[1].messages[1].content, /^\[handoff\] first line/)
      assert.match(bodies[1].messages[2].content, /^\[handoff tool result:/)
      assert.equal(bodies[1].messages[0].content, 'system stays')
      assert.equal(bodies[1].messages[3].content, 'recent question')
    },
    { 'primary-key': 'p-secret', 'secondary-key': 's-secret' }
  )
})

test('compression runs before forwarding and honors the per-request off switch', async () => {
  const config = pooledConfig([{ id: 'k', secretKey: 'deepseek-key-1', enabled: true }])
  config.compression = normalizeCompression({ enabled: true, mode: 'standard', minChars: 0, keepRecentMessages: 1, toolMaxChars: 200 })
  const bodies = []
  await withSidecar(
    config,
    async (url, init) => {
      bodies.push(JSON.parse(init.body))
      return new Response(
        JSON.stringify({ id: 'r1', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    },
    async (base) => {
      const body = {
        model: 'deepseek/deepseek-chat',
        messages: [
          { role: 'tool', content: 'tool line\n'.repeat(100) },
          { role: 'user', content: 'recent' }
        ]
      }
      const compressed = await postJson(base, body)
      assert.equal(compressed.status, 200)
      assert.equal(compressed.headers.get('x-router-compression')?.startsWith('standard'), true)
      assert.match(bodies[0].messages[0].content, /chars omitted/)
      const skipped = await postJson(base, body, { 'x-router-compression': 'off' })
      assert.equal(skipped.status, 200)
      assert.equal(bodies[1].messages[0].content, 'tool line\n'.repeat(100))
    },
    { 'deepseek-key-1': 'secret' }
  )
})

test('compression leaves machine-readable JSON tool output untouched', () => {
  const payload = '{\n  "a": 1,  \n  "b": 2\n}'
  const body = {
    model: 'm',
    messages: [
      { role: 'tool', content: payload },
      { role: 'user', content: 'recent' }
    ]
  }
  const result = compressChatBody(body, {
    protocol: 'openai',
    options: { enabled: true, mode: 'aggressive', minChars: 0, keepRecentMessages: 1, toolMaxChars: 50 }
  })
  assert.equal(result.changed, false)
  assert.equal(result.body, body)
  assert.equal(body.messages[0].content, payload)
})

test('compression leaves a bare Responses input string and instructions alone by default', () => {
  const input = 'live prompt '.repeat(400)
  const body = { model: 'm', input, instructions: 'system instructions' }
  const result = compressChatBody(body, {
    protocol: 'responses',
    options: { enabled: true, mode: 'aggressive', minChars: 0, messageMaxChars: 100 }
  })
  assert.equal(result.changed, false)
  assert.equal(result.body, body)
  assert.equal(body.input, input)
  assert.equal(body.instructions, 'system instructions')
})

test('normalizeConfig keeps route VPN references even when the server is disabled or missing', () => {
  const servers = [
    { id: 'vpn-a', name: 'Home', type: 'socks5', host: '127.0.0.1', port: 1080 },
    { id: 'vpn-b', name: 'Off', type: 'http', host: '127.0.0.1', port: 8080, enabled: false }
  ]
  const config = testConfig({
    vpnServers: servers,
    routes: [
      { name: 'via-a', targets: [{ provider: 'deepseek', model: 'deepseek-chat' }], vpn: 'vpn-a' },
      { name: 'via-off', targets: [{ provider: 'deepseek', model: 'deepseek-chat' }], vpn: 'vpn-b' },
      { name: 'via-missing', targets: [{ provider: 'deepseek', model: 'deepseek-chat' }], vpn: 'nope' }
    ]
  })
  assert.deepEqual(config.vpnServers.map((s) => s.id), ['vpn-a', 'vpn-b'])
  assert.equal(config.routes.find((r) => r.name === 'via-a').vpn, 'vpn-a')
  // Disabled and unknown servers stay referenced so requests fail instead of
  // silently going direct.
  assert.equal(config.routes.find((r) => r.name === 'via-off').vpn, 'vpn-b')
  assert.equal(config.routes.find((r) => r.name === 'via-missing').vpn, 'nope')
  assert.deepEqual(buildChainFromFallback(config, 'via-a', null)[0].vpn, 'vpn-a')
})

test('a route VPN tunnels upstream calls while other routes stay direct', async () => {
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'r', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamPort = upstream.address().port
  const tunnels = []
  const proxy = createServer()
  proxy.on('connect', (req, client, head) => {
    tunnels.push(req.url)
    const [host, port] = req.url.split(':')
    const target = netConnect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head?.length) client.write(head)
      target.pipe(client)
      client.pipe(target)
    })
    target.on('error', () => client.destroy())
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const config = testConfig({
    providers: [{ ...deepseekProvider, baseUrl: `http://127.0.0.1:${upstreamPort}` }],
    vpnServers: [{ id: 'vpn-a', name: 'Home VPN', type: 'http', host: '127.0.0.1', port: proxy.address().port }],
    routes: [
      { name: 'vpn-route', targets: [{ provider: 'deepseek', model: 'deepseek-chat' }], strategy: 'ordered', vpn: 'vpn-a' },
      { name: 'direct-route', targets: [{ provider: 'deepseek', model: 'deepseek-chat' }], strategy: 'ordered' }
    ]
  })
  let directCalls = 0
  const fetchImpl = (url, init) => { directCalls++; return fetch(url, init) }
  try {
    await withSidecar(config, fetchImpl, async (base, sidecar) => {
      const call = (model) => fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal((await call('vpn-route')).status, 200)
      assert.equal(directCalls, 0, 'the VPN route never calls native fetch directly')
      assert.deepEqual(tunnels, [`127.0.0.1:${upstreamPort}`])
      assert.equal(sidecar.logs[0].vpn, 'Home VPN')
      assert.equal((await call('direct-route')).status, 200)
      assert.equal(directCalls, 1, 'a route without a VPN stays direct')
      assert.equal(sidecar.logs[1].vpn, null)
    })
  } finally {
    await new Promise((resolve) => proxy.close(resolve))
    await new Promise((resolve) => upstream.close(resolve))
  }
})

test('a route with a missing or disabled VPN fails instead of connecting direct', async () => {
  const cases = [
    ['missing', []],
    ['disabled', [{ id: 'vpn-a', name: 'Off', type: 'http', host: '127.0.0.1', port: 3128, enabled: false }]]
  ]
  for (const [label, servers] of cases) {
    const config = testConfig({
      providers: [deepseekProvider],
      vpnServers: servers,
      routes: [
        { name: 'vpn-route', targets: [{ provider: 'deepseek', model: 'deepseek-chat' }], strategy: 'ordered', vpn: 'vpn-a' }
      ]
    })
    let directCalls = 0
    const fetchImpl = async () => { directCalls++; throw new Error('direct fetch must not be used') }
    await withSidecar(config, fetchImpl, async (base, sidecar) => {
      const response = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'vpn-route', messages: [{ role: 'user', content: 'hi' }] })
      })
      assert.equal(response.status, 502, label)
      const body = await response.json()
      assert.equal(body.error.code, 'vpn_unavailable', label)
      assert.equal(directCalls, 0, `${label}: the VPN route never goes direct`)
      assert.equal(sidecar.logs.at(-1).status, 502, label)
      assert.equal(sidecar.logs.at(-1).errorCode, 'vpn_unavailable', label)
    })
  }
})

test('a terminal upstream failure is marked so it is not counted as a failover', async () => {
  const config = testConfig({
    providers: [{ ...deepseekProvider, keys: [{ id: 'only-key', secretKey: 'only-secret', enabled: true }] }],
    routes: [{
      name: 'retry-route',
      targets: [{ provider: 'deepseek', model: 'deepseek-chat' }],
      strategy: 'ordered',
      retries: 1
    }]
  })
  let calls = 0
  await withSidecar(config, async () => {
    calls++
    return new Response('boom', { status: 500 })
  }, async (base, sidecar) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'retry-route', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(res.status, 500)
    await res.text()
    assert.equal(calls, 2)
    const entry = sidecar.logs.at(-1)
    assert.equal(entry.failedOver, true)
    assert.equal(entry.failures.length, 2)
    assert.equal(entry.failures[0].terminal, undefined)
    assert.equal(entry.failures[1].terminal, true, 'the final failed hop is the response, not a failover')
  }, { 'only-secret': 'sk-test' })
})

test('normalizeConfig does not seed a public proxy by default', () => {
  const fresh = normalizeConfig({})
  assert.deepEqual(fresh.vpnServers, [])
  assert.equal(fresh.routes.length, 0)
  // An existing config with an empty list stays empty.
  const stale = testConfig({ vpnServers: [] })
  assert.deepEqual(stale.vpnServers, [])
  // The old public starter proxy is dropped on upgrade.
  const legacy = testConfig({ vpnServers: [{ id: 'sample-us-proxy', name: 'sample', type: 'http', host: '47.85.161.37', port: 3128 }] })
  assert.deepEqual(legacy.vpnServers, [])
})

// ---------------------------------------------------------------------------
// Model context windows
// ---------------------------------------------------------------------------

test('extractModelLimits reads the common provider spellings', () => {
  assert.deepEqual(
    extractModelLimits({ id: 'openrouter/model', context_length: 1_000_000, top_provider: { max_completion_tokens: 65_536 } }),
    { contextWindow: 1_000_000, maxOutput: 65_536 }
  )
  assert.deepEqual(
    extractModelLimits({ id: 'gemini-pro', inputTokenLimit: 1_048_576, outputTokenLimit: 65_536 }),
    { contextWindow: 1_048_576, maxOutput: 65_536 }
  )
  assert.deepEqual(extractModelLimits({ id: 'vllm', max_model_len: 32_768 }), { contextWindow: 32_768 })
  assert.deepEqual(
    extractModelLimits({ id: 'gateway', max_input_tokens: 200_000, max_output_tokens: 8_192 }),
    { contextWindow: 200_000, maxOutput: 8_192 }
  )
  // A plain OpenAI list has no limits, and invalid values are ignored.
  assert.equal(extractModelLimits({ id: 'gpt' }), null)
  assert.equal(extractModelLimits({ id: 'bad', context_length: -1, max_output_tokens: 0 }), null)
  assert.equal(extractModelLimits(null), null)
})

test('normalizeConfig keeps modelWindows and per-model limit overrides', () => {
  const config = normalizeConfig({
    version: 3,
    providers: [{
      name: 'cloud',
      baseUrl: 'https://cloud.example.com/v1',
      protocols: ['openai_chat_completions'],
      keys: [],
      models: [
        { id: 'large', contextWindow: 1_000_000, maxOutput: 65_536 },
        { id: 'bare' }
      ]
    }],
    routes: [],
    aliases: {},
    modelWindows: {
      'cloud\u0000bare': { contextWindow: 128_000, maxOutput: 8_192, source: 'discovery', at: 1 },
      'url:https://legacy.example.com/v1\u0000old': { contextWindow: 32_000 },
      'cloud\u0000broken': { contextWindow: 0 }
    }
  })
  assert.deepEqual(config.modelWindows['cloud\u0000bare'], {
    contextWindow: 128_000,
    maxOutput: 8_192,
    source: 'discovery',
    at: 1
  })
  assert.deepEqual(config.modelWindows['url:https://legacy.example.com/v1\u0000old'], { contextWindow: 32_000 })
  assert.equal(config.modelWindows['cloud\u0000broken'], undefined)
  const large = config.providers[0].models.find((model) => model.id === 'large')
  assert.equal(large.contextWindow, 1_000_000)
  assert.equal(large.maxOutput, 65_536)
})

test('resolveModelLimits prefers the explicit entry, then provider and URL caches', () => {
  const config = normalizeConfig({
    version: 3,
    providers: [{
      name: 'cloud',
      baseUrl: 'https://cloud.example.com/v1',
      protocols: ['openai_chat_completions'],
      keys: [],
      models: [
        { id: 'explicit', contextWindow: 200_000 },
        { id: 'cached' },
        { id: 'url-only' },
        { id: 'partial', maxOutput: 4_096 }
      ]
    }],
    routes: [],
    aliases: {},
    modelWindows: {
      'cloud\u0000explicit': { contextWindow: 999_999, maxOutput: 1 },
      'cloud\u0000cached': { contextWindow: 128_000, maxOutput: 8_192 },
      'url:https://cloud.example.com/v1\u0000url-only': { contextWindow: 262_144 },
      'cloud\u0000partial': { contextWindow: 64_000, maxOutput: 8_192 }
    }
  })
  // Fields merge with the cache: the entry only overrides what it sets.
  assert.deepEqual(resolveModelLimits(config, 'cloud', 'explicit'), { contextWindow: 200_000, maxOutput: 1 })
  assert.deepEqual(resolveModelLimits(config, 'cloud', 'cached'), { contextWindow: 128_000, maxOutput: 8_192 })
  assert.deepEqual(resolveModelLimits(config, 'cloud', 'url-only'), { contextWindow: 262_144 })
  // Fields merge: an explicit maxOutput still takes the cached context.
  assert.deepEqual(resolveModelLimits(config, 'cloud', 'partial'), { contextWindow: 64_000, maxOutput: 4_096 })
  assert.equal(resolveModelLimits(config, 'cloud', 'missing'), null)
})

test('resolveSelectorLimits handles routes and aliases with a conservative window', () => {
  const config = normalizeConfig({
    version: 3,
    providers: [
      {
        name: 'big',
        baseUrl: 'https://big.example.com/v1',
        protocols: ['openai_chat_completions'],
        keys: [],
        models: [{ id: 'model', contextWindow: 1_000_000, maxOutput: 65_536 }]
      },
      {
        name: 'small',
        baseUrl: 'https://small.example.com/v1',
        protocols: ['openai_chat_completions'],
        keys: [],
        models: [{ id: 'model', contextWindow: 32_000, maxOutput: 4_096 }]
      }
    ],
    routes: [{
      name: 'fallback',
      targets: [{ provider: 'big', model: 'model' }, { provider: 'small', model: 'model' }],
      strategy: 'ordered'
    }],
    aliases: { alias: 'big/model' }
  })
  assert.deepEqual(resolveSelectorLimits(config, 'big/model'), { contextWindow: 1_000_000, maxOutput: 65_536 })
  // A failover route reports the smallest known window across its targets.
  assert.deepEqual(resolveSelectorLimits(config, 'fallback'), { contextWindow: 32_000, maxOutput: 4_096 })
  assert.deepEqual(resolveSelectorLimits(config, 'alias'), { contextWindow: 1_000_000, maxOutput: 65_536 })
  // Bare ids resolve only when a provider owns them.
  assert.equal(resolveSelectorLimits(config, 'model'), null)
})

test('buildOpenCodeConfig publishes complete limits for every model', () => {
  const config = testConfig({
    providers: [
      {
        name: 'cloud',
        baseUrl: 'https://cloud.example.com/v1',
        protocols: ['openai_chat_completions'],
        keys: [],
        models: [{ id: 'known', contextWindow: 1_000_000, maxOutput: 65_536 }, { id: 'unknown' }]
      }
    ],
    modelWindows: { 'cloud\u0000cached': { contextWindow: 262_144 } },
    routes: [{ name: 'cloud-route', targets: [{ provider: 'cloud', model: 'cached' }], strategy: 'ordered' }]
  })
  const { document } = buildOpenCodeConfig(config, { base: 'http://127.0.0.1:18080', token: 'orca-router' })
  const models = document.provider['orca-router'].models
  assert.deepEqual(models['cloud/known'].limit, { context: 1_000_000, output: 65_536 })
  // OpenCode v1 drops models without a complete limit object.
  assert.deepEqual(models['cloud/unknown'].limit, { context: 128_000, output: 8_192 })
  // Routes and aliases inherit the resolved target window.
  assert.deepEqual(models['cloud-route'].limit, { context: 262_144, output: 8_192 })
})

test('buildCodexModelCatalog sets a per-model context window', () => {
  const config = testConfig({
    providers: [{
      name: 'cloud',
      baseUrl: 'https://cloud.example.com/v1',
      protocols: ['openai_chat_completions'],
      keys: [],
      models: [{ id: 'large', contextWindow: 1_000_000 }, { id: 'small', contextWindow: 32_000 }, { id: 'unknown' }]
    }]
  })
  const { document } = buildCodexModelCatalog(config, { agentId: 'codex' })
  const bySlug = new Map(document.models.map((model) => [model.slug, model]))
  assert.equal(bySlug.get('cloud/large').context_window, 1_000_000)
  assert.equal(bySlug.get('cloud/large').max_context_window, 1_000_000)
  assert.equal(bySlug.get('cloud/small').context_window, 32_000)
  // Unknown models keep the historical fallback.
  assert.equal(bySlug.get('cloud/unknown').context_window, 128_000)
})

test('model display names resolve explicit, discovered, catalog, then selector', () => {
  const config = testConfig({
    providers: [{
      name: 'opencode-go',
      displayName: 'OpenCode Go',
      type: 'preset',
      preset: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      protocols: ['openai'],
      keys: [],
      models: [
        { id: 'explicit', name: '  My Explicit  ' },
        { id: 'cached' },
        { id: 'catalog' },
        { id: 'unnamed' }
      ]
    }],
    modelNames: {
      'opencode-go\u0000cached': 'Cached Label'
    },
    aliases: { fast: 'opencode-go/catalog' }
  })
  assert.equal(config.providers[0].models[0].name, 'My Explicit', 'explicit names are trimmed')
  const lookupName = (provider, id) => ({
    explicit: 'Catalog Explicit',
    cached: 'Catalog Cached',
    catalog: 'DeepSeek V4.1 Flash 1214'
  })[id] ?? null
  assert.equal(resolveModelName(config, 'opencode-go', 'explicit', lookupName), 'My Explicit')
  assert.equal(resolveModelName(config, 'opencode-go', 'cached', lookupName), 'Cached Label')
  assert.equal(resolveModelName(config, 'opencode-go', 'catalog', lookupName), 'DeepSeek V4.1 Flash 1214')
  assert.equal(resolveModelName(config, 'opencode-go', 'unnamed', lookupName), '')

  const { document } = buildOpenCodeConfig(config, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    lookupName
  })
  const models = document.provider['orca-router'].models
  assert.equal(models['opencode-go/explicit'].name, 'OpenCode Go · My Explicit')
  assert.equal(models['opencode-go/cached'].name, 'OpenCode Go · Cached Label')
  assert.equal(models['opencode-go/catalog'].name, 'OpenCode Go · DeepSeek V4.1 Flash 1214')
  assert.equal(models['opencode-go/unnamed'].name, 'opencode-go/unnamed', 'no resolved name falls back to the selector')
  assert.equal(models.fast.name, 'fast — Route', 'aliases already carry their description in OpenCode')

  const codex = new Map(
    buildCodexModelCatalog(config, { lookupName }).document.models.map((model) => [model.slug, model])
  )
  assert.equal(codex.get('opencode-go/explicit').display_name, 'OpenCode Go · My Explicit')
  assert.equal(codex.get('opencode-go/catalog').display_name, 'OpenCode Go · DeepSeek V4.1 Flash 1214')
  assert.equal(codex.get('opencode-go/unnamed').display_name, 'opencode-go/unnamed')
  assert.equal(codex.get('fast').display_name, 'fast')
})

test('normalizeConfig keeps per-model header and body overrides', () => {
  const config = normalizeConfig({
    version: 5,
    providers: [{
      name: 'cloud',
      baseUrl: 'https://cloud.example.test/v1',
      protocols: ['openai'],
      keys: [],
      models: [
        {
          id: 'm',
          headers: { 'X-Foo': '1', bad: null },
          body: { service_tier: 'priority', nested: { a: 1 } }
        },
        { id: 'bad-headers', headers: ['nope'], body: [] }
      ]
    }]
  })
  assert.deepEqual(config.providers[0].models[0].headers, { 'X-Foo': '1' })
  assert.deepEqual(config.providers[0].models[0].body, { service_tier: 'priority', nested: { a: 1 } })
  assert.equal(config.providers[0].models[1].headers, undefined)
  assert.equal(config.providers[0].models[1].body, undefined)
})

test('normalizeConfig keeps explicit model names and the discovery name cache', () => {
  const config = normalizeConfig({
    version: 5,
    providers: [{
      name: 'opencode-go',
      type: 'preset',
      preset: 'opencode-go',
      protocols: ['openai'],
      keys: [],
      models: [
        { id: 'flash', name: '  DeepSeek V4.1 Flash 1214  ' },
        { id: 'blank', name: '   ' }
      ]
    }],
    modelNames: {
      'opencode-go\u0000bare': '  Cached Bare  ',
      'url:https://API.Example.test/v1\u0000m': 'Legacy Cased',
      'url:https://api.example.test/v1\u0000m': 'Canonical Name',
      'bad': ''
    }
  })
  assert.equal(config.providers[0].models[0].name, 'DeepSeek V4.1 Flash 1214')
  assert.equal(config.providers[0].models[1].name, undefined)
  assert.deepEqual(config.modelNames, {
    'opencode-go\u0000bare': 'Cached Bare',
    'url:https://api.example.test/v1\u0000m': 'Canonical Name'
  })
  // A cached URL name is found for a custom provider even without a lookup.
  assert.equal(resolveModelName(
    { ...config, providers: [{ ...config.providers[0], name: 'custom', type: 'custom', baseUrl: 'https://api.example.test/v1', models: [{ id: 'm' }] }] },
    'custom',
    'm'
  ), 'Canonical Name')
})

test('catalogModelsForPreset lists ids and display names for browsing', () => {
  const catalog = {
    'opencode-go': {
      models: {
        'glm-5.4': { name: 'GLM 5.4' },
        'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash 1214' },
        'no-name': {}
      }
    }
  }
  assert.deepEqual(catalogModelsForPreset('opencode-go', catalog), {
    models: ['deepseek-v4.1-flash', 'glm-5.4', 'no-name'],
    names: {
      'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash 1214',
      'glm-5.4': 'GLM 5.4'
    }
  })
  assert.deepEqual(catalogModelsForPreset('missing', catalog), { models: [], names: {} })
})

test('GET /v1/models exposes resolved display names and status carries modelNames', async () => {
  const config = testConfig({
    providers: [{
      name: 'cloud',
      displayName: 'Cloud',
      baseUrl: 'https://cloud.example.com/v1',
      protocols: ['openai'],
      keys: [],
      models: [
        { id: 'known' },
        { id: 'explicit', name: 'Explicit Label' },
        { id: 'catalog' }
      ]
    }],
    modelNames: { 'cloud\u0000known': 'Known Label' }
  })
  const lookupName = (provider, id) => ({
    known: 'Lookup Should Not Win',
    catalog: 'Catalog Label'
  })[id] ?? null
  await withSidecar(config, async () => new Response('{}'), async (base, sidecar) => {
    const response = await fetch(`${base}/v1/models`)
    assert.equal(response.status, 200)
    const body = await response.json()
    const byId = new Map(body.data.map((model) => [model.id, model]))
    assert.equal(byId.get('cloud/known').name, 'Known Label')
    assert.equal(byId.get('cloud/explicit').name, 'Explicit Label')
    assert.equal(byId.get('cloud/catalog').name, 'Catalog Label')
    const view = sidecar.status().providers.find((provider) => provider.name === 'cloud')
    assert.deepEqual(view.modelNames, {
      known: 'Known Label',
      explicit: 'Explicit Label',
      catalog: 'Catalog Label'
    })
  }, {}, { getModelName: lookupName })
})

test('fetchModels preserves upstream model display names', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    data: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214', context_length: 128_000 },
      { id: 'display', display_name: 'Display Label' },
      { id: 'plain' },
      { id: 'same-name', name: 'same-name' }
    ]
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  try {
    const result = await fetchModels({ baseUrl: 'https://api.example.test/v1', protocols: ['openai'], key: 'sk-test' })
    assert.deepEqual(result.models, ['deepseek-v4.1-flash', 'display', 'plain', 'same-name'])
    assert.deepEqual(result.names, {
      'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash 1214',
      display: 'Display Label'
    })
    assert.deepEqual(result.limits, { 'deepseek-v4.1-flash': { contextWindow: 128_000 } })
  } finally {
    globalThis.fetch = original
  }
  // Gemini's `name` is its resource path; `displayName` is the human label.
  assert.equal(extractModelName({ name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' }, 'gemini-2.5-pro'), 'Gemini 2.5 Pro')
  assert.equal(extractModelName({ id: 'x', name: 'x' }, 'x'), '')
  assert.equal(extractModelName('plain-string', 'plain-string'), '')
})

test('GET /v1/models exposes context_length and max_output_tokens', async () => {
  const config = testConfig({
    providers: [{
      name: 'cloud',
      baseUrl: 'https://cloud.example.com/v1',
      protocols: ['openai_chat_completions'],
      keys: [],
      models: [{ id: 'known', contextWindow: 1_000_000, maxOutput: 65_536 }, { id: 'unknown' }]
    }],
    aliases: { fast: 'cloud/known' }
  })
  await withSidecar(config, async () => new Response('{}'), async (base) => {
    const response = await fetch(`${base}/v1/models`)
    assert.equal(response.status, 200)
    const body = await response.json()
    const byId = new Map(body.data.map((model) => [model.id, model]))
    assert.equal(byId.get('cloud/known').context_length, 1_000_000)
    assert.equal(byId.get('cloud/known').max_output_tokens, 65_536)
    assert.equal(byId.get('cloud/unknown').context_length, undefined)
    assert.equal(byId.get('fast').context_length, 1_000_000)
  })
})

// ---------------------------------------------------------------------------
// models.dev catalog
// ---------------------------------------------------------------------------

test('modelsDevCandidates maps dated aliases to catalog ids', () => {
  assert.deepEqual(modelsDevCandidates('deepseek-v4.1-flash-1017'), [
    'deepseek-v4.1-flash-1017',
    'deepseek-v4.1-flash'
  ])
  assert.deepEqual(modelsDevCandidates('MiniMax/MiniMax-M3'), ['minimax/minimax-m3', 'minimax-m3'])
  // A normal id is not truncated: only 3-4 trailing digits look like a date.
  assert.deepEqual(modelsDevCandidates('gpt-5.5'), ['gpt-5.5'])
  assert.deepEqual(modelsDevCandidates('model-2026'), ['model-2026', 'model'])
  assert.deepEqual(modelsDevCandidates(''), [])
})

test('modelsDevLimits reads models.dev context and output limits', () => {
  assert.deepEqual(modelsDevLimits({ limit: { context: 1_000_000, output: 384_000 } }), {
    contextWindow: 1_000_000,
    maxOutput: 384_000
  })
  assert.deepEqual(modelsDevLimits({ limit: { context: 262_144 } }), { contextWindow: 262_144 })
  assert.deepEqual(modelsDevLimits({ limit: { context: 0, output: -1 } }), {})
  assert.deepEqual(modelsDevLimits({}), {})
})

test('modelsDevIndex keys providers by their API URL', () => {
  const catalog = {
    'alibaba-token-plan-cn': {
      api: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/',
      models: {
        'deepseek-v4.1-flash': { limit: { context: 1_000_000, output: 384_000 } },
        'glm-5.3': { limit: { context: 1_000_000, output: 131_072 } },
        'no-window': { limit: {} }
      }
    },
    'no-api': { models: { x: { limit: { context: 1 } } } }
  }
  const index = modelsDevIndex(catalog)
  assert.deepEqual([...index.keys()], ['https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'])
  const provider = index.get('https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1')
  assert.deepEqual(provider.get('deepseek-v4.1-flash'), { contextWindow: 1_000_000, maxOutput: 384_000 })
  assert.equal(provider.has('no-window'), false)
})

test('modelsDevUrlAliases point retired token-plan hosts at their current URLs', () => {
  assert.deepEqual(MODELS_DEV_URL_ALIASES, {
    'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1': 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
    'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1': 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'
  })
})

test('modelsDevLimitsForProvider resolves a retired token-plan URL through the alias', () => {
  const oldUrl = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
  const newUrl = 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'
  const provider = { name: 'aliyun', type: 'custom', baseUrl: oldUrl, protocols: ['openai_chat_completions'], keys: [], models: [{ id: 'deepseek-v4.1-flash-1017' }] }
  const catalog = {
    'alibaba-token-plan-cn': {
      api: newUrl,
      models: { 'deepseek-v4.1-flash': { limit: { context: 1_000_000, output: 384_000 } } }
    }
  }
  assert.deepEqual(modelsDevLimitsForProvider(provider, 'deepseek-v4.1-flash-1017', catalog), {
    contextWindow: 1_000_000,
    maxOutput: 384_000
  })
  // An unknown URL still does not match.
  const unknown = { ...provider, name: 'other', baseUrl: 'https://token-plan.example.com/compatible-mode/v1' }
  assert.equal(modelsDevLimitsForProvider(unknown, 'deepseek-v4.1-flash', catalog), null)
  // The lookup plugs into resolveModelLimits.
  const config = normalizeConfig({ providers: [provider] })
  assert.deepEqual(
    resolveModelLimits(config, 'aliyun', 'deepseek-v4.1-flash-1017', (p, m) => modelsDevLimitsForProvider(p, m, catalog)),
    { contextWindow: 1_000_000, maxOutput: 384_000 }
  )
})

test('resolveModelLimits layers the catalog lookup under discovery windows', () => {
  const baseUrl = 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'
  const config = normalizeConfig({
    version: 3,
    providers: [{
      name: 'aliyun',
      baseUrl,
      protocols: ['openai_chat_completions'],
      keys: [],
      models: [{ id: 'deepseek-v4.1-flash-1017' }, { id: 'glm-5.3' }, { id: 'kimi-k3' }]
    }],
    routes: [],
    aliases: {},
    modelWindows: {
      [`url:${baseUrl}\u0000glm-5.3`]: { contextWindow: 999, source: 'discovery', at: 1 }
    }
  })
  const catalog = {
    'alibaba-token-plan-cn': {
      api: baseUrl,
      models: {
        'deepseek-v4.1-flash': { limit: { context: 1_000_000, output: 384_000 } },
        'glm-5.3': { limit: { context: 1_000_000, output: 131_072 } }
      }
    }
  }
  const lookup = (provider, modelId) => modelsDevLimitsForProvider(provider, modelId, catalog)
  // The dated id maps to the catalog's undated entry.
  assert.deepEqual(resolveModelLimits(config, 'aliyun', 'deepseek-v4.1-flash-1017', lookup), {
    contextWindow: 1_000_000,
    maxOutput: 384_000
  })
  // An id missing from the catalog stays unresolved (falls back to 128k).
  assert.equal(resolveModelLimits(config, 'aliyun', 'kimi-k3', lookup), null)
  // Discovery already learned glm-5.3's context window and wins field-by-field;
  // the catalog still supplies the output limit.
  assert.deepEqual(resolveModelLimits(config, 'aliyun', 'glm-5.3', lookup), { contextWindow: 999, maxOutput: 131_072 })
})

test('modelsDevLimitsById indexes by provider id, including providers with no api', () => {
  const catalog = {
    openai: { models: { 'gpt-4.1': { limit: { context: 1_047_576, output: 32_768 } } } },
    anthropic: { api: 'https://api.anthropic.com/v1', models: { 'claude-haiku-4-5': { limit: { context: 200_000, output: 64_000 } } } },
    'no-window': { models: { x: { limit: {} } } }
  }
  const byId = modelsDevLimitsById(catalog)
  assert.deepEqual([...byId.keys()], ['openai', 'anthropic'])
  assert.deepEqual(byId.get('openai').get('gpt-4.1'), { contextWindow: 1_047_576, maxOutput: 32_768 })
  // The URL index still skips a row with no api (it only serves custom providers).
  assert.equal(modelsDevIndex(catalog).has('https://api.openai.com/v1'), false)
})

test('modelsDevProtocols and modes resolve per model like OpenCode', () => {
  const catalog = {
    'opencode-go': {
      api: 'https://opencode.ai/zen/go/v1',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'minimax-m2.5': { id: 'minimax-m2.5', name: 'MiniMax M2.5', provider: { npm: '@ai-sdk/anthropic' }, limit: { context: 200_000, output: 64_000 } },
        'deepseek-v4-flash': { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', limit: { context: 128_000, output: 8_192 } }
      }
    },
    openai: {
      api: 'https://api.openai.com/v1',
      npm: '@ai-sdk/openai',
      models: {
        'gpt-5.6': {
          id: 'gpt-5.6',
          name: 'GPT-5.6',
          limit: { context: 400_000, output: 128_000 },
          experimental: {
            modes: {
              fast: { provider: { body: { service_tier: 'priority' } } },
              pro: { provider: { body: { reasoning: { mode: 'pro' } }, headers: { 'x-pro': '1' } } }
            }
          }
        }
      }
    }
  }
  const go = { name: 'opencode-go', type: 'preset', preset: 'opencode-go', protocols: ['openai'], keys: [], models: [] }
  assert.deepEqual(modelsDevProtocolsForProvider(go, 'minimax-m2.5', catalog), ['anthropic'])
  assert.deepEqual(modelsDevProtocolsForProvider(go, 'deepseek-v4-flash', catalog), ['openai'])
  assert.equal(modelsDevProtocolsForProvider({ name: 'custom', type: 'custom', baseUrl: 'https://opencode.ai/zen/go/v1' }, 'minimax-m2.5', catalog), null)

  const openai = { name: 'openai', type: 'preset', preset: 'openai', protocols: ['openai', 'responses'], keys: [], models: [] }
  assert.equal(modelsDevNameForProvider(openai, 'gpt-5.6-fast', catalog), 'GPT-5.6 Fast')
  assert.deepEqual(modelsDevLimitsForProvider(openai, 'gpt-5.6-fast', catalog), { contextWindow: 400_000, maxOutput: 128_000 })
  assert.deepEqual(modelsDevProtocolsForProvider(openai, 'gpt-5.6-fast', catalog), ['openai', 'responses'])
  assert.deepEqual(modelsDevRouteForProvider(openai, 'gpt-5.6-fast', catalog), {
    upstreamId: 'gpt-5.6',
    headers: {},
    body: { service_tier: 'priority' }
  })
  assert.deepEqual(modelsDevRouteForProvider(openai, 'gpt-5.6-pro', catalog), {
    upstreamId: 'gpt-5.6',
    headers: { 'x-pro': '1' },
    body: { reasoning: { mode: 'pro' } }
  })
  assert.equal(modelsDevRouteForProvider(openai, 'gpt-5.6', catalog), null)
})

test('modelsDevNameForProvider resolves catalog names by preset id, URL alias and dated id', () => {
  const oldUrl = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
  const newUrl = 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'
  const catalog = {
    'opencode-go': {
      api: 'https://opencode.ai/inference/go/openai/v1',
      models: {
        'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash 1214', limit: { context: 1_000_000 } }
      }
    },
    'alibaba-token-plan-cn': {
      api: newUrl,
      models: { 'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash 1214' } }
    }
  }
  assert.equal(modelsDevName({ name: '  DeepSeek V4.1 Flash 1214  ' }), 'DeepSeek V4.1 Flash 1214')
  assert.equal(modelsDevName({}), null)
  const preset = { name: 'opencode-go', type: 'preset', preset: 'opencode-go', baseUrl: '', protocols: ['openai'], keys: [], models: [] }
  assert.equal(modelsDevNameForProvider(preset, 'deepseek-v4.1-flash', catalog), 'DeepSeek V4.1 Flash 1214')
  assert.equal(modelsDevNameForProvider(preset, 'deepseek-v4.1-flash-1017', catalog), 'DeepSeek V4.1 Flash 1214', 'dated aliases map to the undated name')
  assert.equal(modelsDevNameForProvider({ ...preset, preset: 'OpenCode-Go' }, 'deepseek-v4.1-flash', catalog), 'DeepSeek V4.1 Flash 1214')
  const custom = { name: 'aliyun', type: 'custom', baseUrl: oldUrl, protocols: ['openai'], keys: [], models: [] }
  assert.equal(modelsDevNameForProvider(custom, 'deepseek-v4.1-flash', catalog), 'DeepSeek V4.1 Flash 1214')
  assert.equal(modelsDevNameForProvider({ ...custom, baseUrl: 'https://unknown.example/v1' }, 'deepseek-v4.1-flash', catalog), null)
  assert.equal(modelsDevNameForProvider({ name: 'w', type: 'webchat', transport: 'deepseek-web', models: [] }, 'deepseek-v4.1-flash', catalog), null)
})

test("modelsDevLimitsForProvider reads a preset's limits by preset id (no api in the catalog)", () => {
  const baseUrl = 'https://api.openai.com/v1'
  const provider = { name: 'openai', type: 'preset', preset: 'openai', baseUrl, protocols: ['openai'], keys: [], models: [{ id: 'gpt-4.1' }] }
  const catalog = {
    openai: { name: 'OpenAI', models: { 'gpt-4.1': { limit: { context: 1_047_576, output: 32_768 } } } }
  }
  assert.deepEqual(modelsDevLimitsForProvider(provider, 'gpt-4.1', catalog), { contextWindow: 1_047_576, maxOutput: 32_768 })
  // The preset id is matched without regard to case.
  assert.deepEqual(modelsDevLimitsForProvider({ ...provider, preset: 'OpenAI' }, 'gpt-4.1', catalog), { contextWindow: 1_047_576, maxOutput: 32_768 })
  // The provider id alone is enough: no base URL is needed for the lookup.
  assert.deepEqual(modelsDevLimitsForProvider({ ...provider, baseUrl: '' }, 'gpt-4.1', catalog), { contextWindow: 1_047_576, maxOutput: 32_768 })
  // A custom provider has no preset id; the catalog row has no api, so the
  // URL index does not match it either.
  const custom = { name: 'custom', type: 'custom', baseUrl, protocols: ['openai'], keys: [], models: [{ id: 'gpt-4.1' }] }
  assert.equal(modelsDevLimitsForProvider(custom, 'gpt-4.1', catalog), null)
  // A web-chat transport never reads models.dev.
  const webchat = { name: 'w', type: 'webchat', transport: 'deepseek-web', models: [{ id: 'gpt-4.1' }] }
  assert.equal(modelsDevLimitsForProvider(webchat, 'gpt-4.1', catalog), null)
})

test('the catalog lookup matches a base URL with upper-case letters', () => {
  const provider = { name: 'custom', type: 'custom', baseUrl: 'https://API.Example.test/v1', protocols: ['openai'], keys: [], models: [{ id: 'm' }] }
  const catalog = { p: { api: 'https://api.example.test/v1', models: { m: { limit: { context: 1000, output: 100 } } } } }
  assert.deepEqual(modelsDevLimitsForProvider(provider, 'm', catalog), { contextWindow: 1000, maxOutput: 100 })
  // An older discovery entry keyed with the original case still resolves (the
  // config normalizes it to the canonical key) and wins over the catalog.
  const config = normalizeConfig({
    providers: [provider],
    modelWindows: { 'url:https://API.Example.test/v1\u0000m': { contextWindow: 5, source: 'discovery', at: 1 } }
  })
  assert.deepEqual(resolveModelLimits(config, 'custom', 'm'), { contextWindow: 5 })
  assert.deepEqual(resolveModelLimits(config, 'custom', 'm', (p, m) => modelsDevLimitsForProvider(p, m, catalog)), { contextWindow: 5, maxOutput: 100 })
  // A models.dev window an older build stored is ignored once a lookup is
  // available: the catalog is authoritative.
  const stale = { ...config, modelWindows: { 'url:https://api.example.test/v1\u0000m': { contextWindow: 5, source: 'models-dev', at: 1 } } }
  assert.deepEqual(resolveModelLimits(stale, 'custom', 'm', (p, m) => modelsDevLimitsForProvider(p, m, catalog)), { contextWindow: 1000, maxOutput: 100 })
})

test('the lower-case window key wins over a legacy cased one when both exist', () => {
  const config = {
    providers: [{
      name: 'custom',
      type: 'custom',
      baseUrl: 'https://API.Example.test/v1',
      protocols: ['openai'],
      keys: [],
      models: [{ id: 'm' }]
    }],
    modelWindows: {
      'url:https://API.Example.test/v1\u0000m': { contextWindow: 5, source: 'discovery', at: 1 },
      'url:https://api.example.test/v1\u0000m': { contextWindow: 1000, maxOutput: 100, source: 'models-dev', at: 2 }
    }
  }
  // The old cased entry must not shadow the canonical reading.
  assert.deepEqual(resolveModelLimits(config, 'custom', 'm'), { contextWindow: 1000, maxOutput: 100 })
})

test('normalizeConfig folds a legacy cased window key into the canonical lower-case key', () => {
  const folded = normalizeConfig({
    providers: [{ name: 'custom', type: 'custom', baseUrl: 'https://API.Example.test/v1', protocols: ['openai'], keys: [], models: [{ id: 'm' }] }],
    modelWindows: {
      'url:https://API.Example.test/v1\u0000m': { contextWindow: 5, source: 'discovery', at: 1 },
      'url:https://api.example.test/v1\u0000m': { contextWindow: 1000, maxOutput: 100, source: 'models-dev', at: 2 }
    }
  })
  assert.deepEqual(Object.keys(folded.modelWindows), ['url:https://api.example.test/v1\u0000m'])
  assert.deepEqual(folded.modelWindows['url:https://api.example.test/v1\u0000m'], {
    contextWindow: 1000,
    maxOutput: 100,
    source: 'models-dev',
    at: 2
  })
  assert.deepEqual(resolveModelLimits(folded, 'custom', 'm'), { contextWindow: 1000, maxOutput: 100 })
  // A tie keeps the lower-case key, and the model id keeps its own case.
  const tie = normalizeConfig({
    modelWindows: {
      'url:https://API.Example.test/v1\u0000DeepSeek-V4': { contextWindow: 5, source: 'discovery', at: 3 },
      'url:https://api.example.test/v1\u0000DeepSeek-V4': { contextWindow: 1000, source: 'discovery', at: 3 }
    }
  })
  assert.deepEqual(Object.keys(tie.modelWindows), ['url:https://api.example.test/v1\u0000DeepSeek-V4'])
  assert.equal(tie.modelWindows['url:https://api.example.test/v1\u0000DeepSeek-V4'].contextWindow, 1000)
})

test('a hand-written preset id is lower-cased so every catalog lookup matches', () => {
  const catalog = { openai: { name: 'OpenAI', npm: '@ai-sdk/openai', models: { 'gpt-4o': {} } } }
  const normalized = normalizeConfig({
    providers: [{ name: 'p', type: 'preset', preset: ' OpenAI ', protocols: ['openai'], models: [{ id: 'gpt-4o' }], keys: [] }]
  })
  assert.equal(normalized.providers[0].preset, 'openai')
  assert.equal(applyPresetUrls(normalized, catalog).providers[0].baseUrl, 'https://api.openai.com/v1')
})



test('the upstream fetch runs inside the request context', async () => {
  const config = testConfig({ retries: 0 })
  let seen = null
  await withSidecar(config, async () => {
    seen = currentRequestContext()
    return new Response(JSON.stringify({ id: 'r', choices: [{ message: { content: 'ok' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }, async (base) => {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek/deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(response.status, 200)
  })
  assert.ok(seen, 'fetch ran without a request context')
  assert.match(seen.id, /^r-/)
  assert.equal(seen.model, 'deepseek/deepseek-chat')
})

test('a failed gateway start withdraws the Codex block and a stopped gateway does not republish it', async () => {
  const store = new Map()
  const secrets = new Map()
  const handlers = new Map()
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const savedCodexHome = process.env.CODEX_HOME
  const codexHome = mkdtempSync(join(tmpdir(), 'orca-codex-activate-'))
  process.env.CODEX_HOME = codexHome
  const codexFile = join(codexHome, 'config.toml')
  writeFileSync(codexFile, 'model = "gpt-5.5"\n')

  // Hold the port the worker will be told to listen on.
  const blocker = createServer((req, res) => res.end())
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
  const port = blocker.address().port

  const seed = normalizeConfig({
    providers: [structuredClone(deepseekProvider)],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: []
  })
  store.set('router.config', clone(seed))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => { store.set(key, clone(value)) },
      delete: async (key) => { store.delete(key) }
    },
    settings: {
      get: async () => ({
        enabled: true,
        routeOutsideOrca: true,
        port,
        bindHost: '127.0.0.1',
        timeoutMs: 600000,
        retries: 2,
        baseDelayMs: 0
      })
    },
    secrets: {
      get: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      set: async (key, value) => { secrets.set(key, value) },
      delete: async (key) => { secrets.delete(key) }
    },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const call = (name, input) => handlers.get(name)(input)
  let running = false
  try {
    await activate(orca)
    // The port was taken, so the gateway never came up: the block must not be
    // left pointing Codex at an address nothing is listening on.
    assert.doesNotMatch(readFileSync(codexFile, 'utf8'), /orca-router/)

    await new Promise((resolve) => blocker.close(resolve))
    const started = await call('router.start', {})
    running = started.running
    assert.equal(running, true, 'a later start can retry the port that failed')
    assert.match(readFileSync(codexFile, 'utf8'), /# BEGIN Orca LLM Router managed profile/)

    await call('router.stop', {})
    running = false
    assert.doesNotMatch(readFileSync(codexFile, 'utf8'), /orca-router/)
    assert.match(readFileSync(codexFile, 'utf8'), /^model = "gpt-5\.5"$/m)

    // A config save while the gateway is stopped must not republish the block.
    const { config: live } = await call('router.config.get', {})
    await call('router.config.save', { config: live })
    assert.doesNotMatch(readFileSync(codexFile, 'utf8'), /orca-router/)
  } finally {
    if (running) await call('router.stop', {}).catch(() => {})
    if (blocker.listening) await new Promise((resolve) => blocker.close(resolve))
    process.env.CODEX_HOME = savedCodexHome
    rmSync(codexHome, { recursive: true, force: true })
  }
})

test('router.modelsDev.refresh stores the full catalog, hydrates preset URLs and keeps the old catalog on failure', async () => {
  const store = new Map()
  const secrets = new Map()
  const handlers = new Map()
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const seed = normalizeConfig({
    providers: [providerFromPreset('opencode-go', { name: 'opencode-go' })],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })
  // providerFromPreset ran without a catalog, so the model list is set here.
  seed.providers[0].models = [{ id: 'muse-ember-1.1' }, { id: 'claude-haiku-5-5' }]
  store.set('router.config', clone(seed))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => {
        store.set(key, clone(value))
      }
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const { default: activate } = await import('../worker/main.mjs')
  const originalFetch = globalThis.fetch
  const catalog = {
    'opencode-go': {
      id: 'opencode-go',
      name: 'OpenCode Go',
      api: 'https://opencode.ai/inference/go/openai/v1',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'muse-ember-1.1': { id: 'muse-ember-1.1', name: 'Muse Ember 1.1', limit: { context: 200_000, output: 32_000 }, cost: { input: 1, output: 2 } },
        'claude-haiku-5-5': { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', limit: { context: 200_000, output: 64_000 }, provider: { npm: '@ai-sdk/anthropic', api: 'https://opencode.ai/inference/go/anthropic/v1' } }
      }
    }
  }
  let failing = false
  globalThis.fetch = async () => new Response(
    failing ? '{}' : JSON.stringify(catalog),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
  try {
    await activate(orca)
    const call = (name, input) => handlers.get(name)(input)
    // The stored catalog is the manifest plus its parts, as readModelsDevCatalog
    // (activated above) reads them.
    const storedCatalog = () => {
      const manifest = store.get('router.modelsDevCatalog')
      if (manifest?.v !== 2) return unpackModelsDevCatalog(manifest)
      const parts = []
      for (let index = 1; index <= manifest.parts; index += 1) parts.push(store.get(`router.modelsDevCatalog.${manifest.at}.${index}`))
      return unpackModelsDevCatalog(manifest, parts)
    }
    // Before any catalog has loaded, a catalog-only preset id is not "unknown":
    // saving a config that already uses one must still go through.
    const early = clone(seed)
    early.providers.push(normalizeProvider({ name: 'minimax', type: 'preset', preset: 'minimax', protocols: ['anthropic'], models: [], keys: [] }))
    await call('router.config.save', { config: early })
    // A sync left in flight by an earlier test may answer first; keep asking
    // until the catalog in this test's own store is the one we expect.
    let refreshed = await call('router.modelsDev.refresh', {})
    for (let attempt = 0; attempt < 3 && storedCatalog()['opencode-go']?.models === undefined; attempt += 1) {
      refreshed = await call('router.modelsDev.refresh', {})
    }
    assert.equal(refreshed.ok, true)
    assert.equal(refreshed.providers, 1, 'the whole provider row is kept, not a compact copy')

    // The catalog is stored whole (limits, costs, per-model APIs) behind a
    // manifest, split into values under the 256 KiB storage cap.
    const manifest = store.get('router.modelsDevCatalog')
    assert.equal(manifest.v, 2)
    assert.equal(manifest.parts, 1)
    assert.deepEqual(storedCatalog(), catalog)
    assert.deepEqual(storedCatalog()['opencode-go'].models['muse-ember-1.1'].limit, { context: 200_000, output: 32_000 })
    assert.deepEqual(storedCatalog()['opencode-go'].models['muse-ember-1.1'].cost, { input: 1, output: 2 })

    const { config: hydrated } = await call('router.config.get', {})
    const provider = hydrated.providers.find((item) => item.name === 'opencode-go')
    assert.equal(provider.baseUrl, 'https://opencode.ai/inference/go/openai/v1')
    assert.deepEqual(provider.endpoints, [
      { baseUrl: 'https://opencode.ai/inference/go/openai/v1', protocols: ['openai'] },
      { baseUrl: 'https://opencode.ai/inference/go/anthropic/v1', protocols: ['anthropic'] }
    ])
    // Limits are read from the catalog at resolve time and are not copied into
    // the config: no models.dev windows are stored.
    assert.equal(hydrated.modelWindows?.['url:https://opencode.ai/inference/go/openai/v1\u0000muse-ember-1.1']?.source, undefined)
    assert.deepEqual(resolveModelLimits(hydrated, 'opencode-go', 'muse-ember-1.1', modelsDevLimitsForProvider), {
      contextWindow: 200_000,
      maxOutput: 32_000
    })
    const stripped = store.get('router.config').providers.find((item) => item.name === 'opencode-go')
    assert.equal(stripped.baseUrl, '', 'the stored config keeps no preset URL')
    assert.deepEqual(stripped.endpoints, [])

    // The picker offers only presets that resolve to a URL: the catalog in this
    // test has just one provider, and the local overrides have no catalog row.
    const { presets } = await call('router.presets', {})
    assert.deepEqual(presets.map((preset) => preset.id), ['opencode-go'])
    const presetModels = await call('router.presetModels', { preset: 'opencode-go' })
    assert.deepEqual(presetModels, {
      ok: true,
      models: ['claude-haiku-5-5', 'muse-ember-1.1'],
      names: { 'claude-haiku-5-5': 'Claude Haiku 5.5', 'muse-ember-1.1': 'Muse Ember 1.1' }
    })
    assert.equal(modelsDevNameForProvider(provider, 'muse-ember-1.1', storedCatalog()), 'Muse Ember 1.1')

    const at = store.get('router.modelsDevSynced').at
    failing = true
    await assert.rejects(() => call('router.modelsDev.refresh', {}))
    assert.deepEqual(Object.keys(storedCatalog()), ['opencode-go'], 'the old catalog is kept')
    assert.equal(store.get('router.modelsDevSynced').at, at, 'a failure does not look like a fresh sync')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a preset added after a sync gets its windows at once from the stored catalog', async () => {
  const store = new Map()
  const handlers = new Map()
  const clone = (value) => JSON.parse(JSON.stringify(value))
  store.set('router.config', clone(normalizeConfig({
    providers: [],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => { store.set(key, clone(value)) },
      delete: async (key) => { store.delete(key) },
      keys: async () => [...store.keys()]
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const catalog = {
    deepseek: {
      id: 'deepseek',
      name: 'DeepSeek',
      api: 'https://api.deepseek.com',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'deepseek-chat': { id: 'deepseek-chat', limit: { context: 128_000, output: 8_192 }, cost: { input: 0.29, output: 1.16 } }
      }
    }
  }
  const originalFetch = globalThis.fetch
  let fetches = 0
  globalThis.fetch = async () => {
    fetches += 1
    return new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const { default: activate } = await import('../worker/main.mjs')
    await activate(orca)
    const call = (name, input) => handlers.get(name)(input)
    let refreshed = await call('router.modelsDev.refresh', {})
    for (let attempt = 0; attempt < 3 && store.get('router.modelsDevCatalog')?.v !== 2; attempt += 1) {
      refreshed = await call('router.modelsDev.refresh', {})
    }
    assert.equal(refreshed.ok, true)
    const fetchesAfterSync = fetches

    // The preset is added between syncs: no fetch, yet its context window is
    // there immediately because the limits are read from the stored catalog.
    const added = await call('router.provider.addPreset', { presetId: 'deepseek', name: 'deepseek' })
    assert.equal(added.ok, true)
    assert.equal(fetches, fetchesAfterSync, 'adding a preset does not sync the catalog again')

    const { config: live } = await call('router.config.get', {})
    const provider = live.providers.find((item) => item.name === 'deepseek')
    assert.equal(provider.type, 'preset')
    assert.equal(provider.baseUrl, 'https://api.deepseek.com')
    assert.deepEqual(provider.models, [{ id: 'deepseek-chat' }])
    assert.deepEqual(live.modelWindows, {}, 'the config carries no models.dev windows')
    assert.deepEqual(resolveModelLimits(live, 'deepseek', 'deepseek-chat', modelsDevLimitsForProvider), {
      contextWindow: 128_000,
      maxOutput: 8_192
    })
    // The generated Codex catalog sees the same window.
    const codex = buildCodexModelCatalog(live, { lookup: modelsDevLimitsForProvider })
    assert.equal(codex.document.models.find((item) => item.slug === 'deepseek/deepseek-chat')?.context_window, 128_000)

    // The same preset cannot be added twice, even under another provider name.
    await assert.rejects(
      () => call('router.provider.addPreset', { presetId: 'deepseek', name: 'deepseek-again' }),
      /preset already added: deepseek/
    )
    // A config save that would duplicate a preset or a slugged name is refused.
    await assert.rejects(
      () => call('router.config.save', {
        config: {
          ...live,
          providers: [
            ...live.providers,
            { name: 'deepseek-copy', type: 'preset', preset: 'deepseek', protocols: ['openai'], models: [], keys: [] }
          ]
        }
      }),
      /preset deepseek is added more than once/
    )
    await assert.rejects(
      () => call('router.config.save', {
        config: {
          ...live,
          providers: [
            ...live.providers,
            { name: 'DeepSeek', type: 'custom', baseUrl: 'https://copy.example/v1', protocols: ['openai'], models: [], keys: [] }
          ]
        }
      }),
      /provider deepseek appears more than once/
    )

    // A later sync writes a new generation and sweeps the previous parts, so
    // the 5-part catalog cannot pile up across refreshes.
    await new Promise((resolve) => setTimeout(resolve, 5))
    await call('router.modelsDev.refresh', {})
    const manifest = store.get('router.modelsDevCatalog')
    const stale = [...store.keys()].filter((key) => key.startsWith(`router.modelsDevCatalog.`) && !key.startsWith(`router.modelsDevCatalog.${manifest.at}.`))
    assert.deepEqual(stale, [])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a compact catalog from an older build still hydrates presets at activation', async () => {
  const store = new Map()
  const handlers = new Map()
  const clone = (value) => JSON.parse(JSON.stringify(value))
  store.set('router.modelsDevCatalog', {
    at: 1,
    packed: gzipSync(Buffer.from(JSON.stringify({
      'opencode-go': {
        name: 'OpenCode Go',
        api: 'https://opencode.ai/inference/go/openai/v1',
        npm: '@ai-sdk/openai-compatible',
        models: ['muse-ember-1.1']
      }
    }), 'utf8')).toString('base64')
  })
  store.set('router.config', clone(normalizeConfig({
    providers: [{ name: 'opencode-go', type: 'preset', preset: 'opencode-go', protocols: ['openai'], models: [{ id: 'muse-ember-1.1' }], keys: [] }],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => { store.set(key, clone(value)) },
      delete: async (key) => { store.delete(key) },
      keys: async () => [...store.keys()]
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('offline') }
  try {
    const { default: activate } = await import('../worker/main.mjs')
    await activate(orca)
    const call = (name, input) => handlers.get(name)(input)
    // The upgraded catalog resolved the preset URL before any sync ran, so an
    // offline first start after the upgrade still routes.
    const { config: live } = await call('router.config.get', {})
    assert.equal(live.providers[0].baseUrl, 'https://opencode.ai/inference/go/openai/v1')
    assert.deepEqual(live.providers[0].models, [{ id: 'muse-ember-1.1' }])
    // The failed refresh keeps the upgraded catalog instead of clearing it.
    await call('router.modelsDev.refresh', {}).catch(() => {})
    const { presets } = await call('router.presets', {})
    assert.ok(presets.some((preset) => preset.id === 'opencode-go'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a broken catalog manifest is ignored at activation and refetched inside the TTL', async () => {
  const store = new Map()
  const handlers = new Map()
  const clone = (value) => JSON.parse(JSON.stringify(value))
  // The manifest promises two parts but only one is stored: the catalog must
  // read as empty, and a fresh sync stamp must not skip the refetch.
  store.set('router.modelsDevCatalog', { v: 2, at: 123, parts: 2, bytes: 1000 })
  store.set('router.modelsDevCatalog.123.1', 'stale')
  store.set('router.modelsDevSynced', { at: Date.now(), providers: 1 })
  store.set('router.config', clone(normalizeConfig({
    providers: [],
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => { store.set(key, clone(value)) },
      delete: async (key) => { store.delete(key) },
      keys: async () => [...store.keys()]
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const catalog = {
    p: { id: 'p', name: 'P', api: 'https://p.example.test/v1', npm: '@ai-sdk/openai-compatible', models: { m: { id: 'm', limit: { context: 1000, output: 100 } } } }
  }
  const originalFetch = globalThis.fetch
  let fetches = 0
  globalThis.fetch = async () => {
    fetches += 1
    return new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const { default: activate } = await import('../worker/main.mjs')
    await activate(orca)
    const call = (name, input) => handlers.get(name)(input)
    const refreshed = await call('router.modelsDev.refresh', {})
    assert.equal(refreshed.ok, true)
    assert.ok(fetches >= 1, 'the empty catalog forces a fetch even though the sync stamp is fresh')
    const manifest = store.get('router.modelsDevCatalog')
    assert.equal(manifest.v, 2)
    assert.notEqual(manifest.at, 123)
    assert.equal(store.has('router.modelsDevCatalog.123.1'), false, 'the broken generation is swept')
    // The refetched catalog is usable at once.
    const provider = { name: 'p', type: 'custom', baseUrl: 'https://p.example.test/v1', models: [{ id: 'm' }] }
    assert.deepEqual(modelsDevLimitsForProvider(provider, 'm'), { contextWindow: 1000, maxOutput: 100 })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('activation drops models.dev windows an older build copied into the config', async () => {
  const store = new Map()
  const handlers = new Map()
  const clone = (value) => JSON.parse(JSON.stringify(value))
  store.set('router.config', clone(normalizeConfig({
    providers: [{ name: 'p', type: 'custom', baseUrl: 'https://p.example.test/v1', protocols: ['openai'], keys: [], models: [{ id: 'm' }] }],
    modelWindows: {
      'url:https://p.example.test/v1\u0000m': { contextWindow: 1000, maxOutput: 100, source: 'models-dev', at: 1 },
      'url:https://p.example.test/v1\u0000d': { contextWindow: 5, source: 'discovery', at: 2 }
    },
    defaultFallback: { mode: 'retry', models: [], retryCount: 0 },
    retries: 0,
    routes: [],
    aliases: {},
    clientKeys: [],
    agentProfiles: DEFAULT_CONFIG.agentProfiles
  })))
  const orca = {
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => { store.set(key, clone(value)) },
      delete: async (key) => { store.delete(key) },
      keys: async () => [...store.keys()]
    },
    settings: {
      get: async () => ({ enabled: false, port: 18080, bindHost: '127.0.0.1', timeoutMs: 600000, retries: 2, baseDelayMs: 0 })
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: { call: async () => null },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} },
    commands: { register: () => {} },
    hooks: { on: () => {} },
    events: { on: () => {} },
    log: () => {}
  }
  const originalFetch = globalThis.fetch
  // No catalog arrives: the dropped window is not lost, the lookup is simply
  // silent until the catalog has been fetched.
  globalThis.fetch = async () => { throw new Error('offline') }
  try {
    const { default: activate } = await import('../worker/main.mjs')
    await activate(orca)
    const call = (name, input) => handlers.get(name)(input)
    const { config: live } = await call('router.config.get', {})
    assert.deepEqual(live.modelWindows, {
      'url:https://p.example.test/v1\u0000d': { contextWindow: 5, source: 'discovery', at: 2 }
    }, 'the copied models.dev window is dropped; discovery is kept')
    assert.deepEqual(store.get('router.config').modelWindows, live.modelWindows, 'the stored config drops it too')
    await call('router.modelsDev.refresh', {}).catch(() => {})
  } finally {
    globalThis.fetch = originalFetch
  }
})


test('custom provider templates prefill custom providers, not presets', () => {
  const ids = CUSTOM_PROVIDER_TEMPLATES.map((item) => item.id)
  assert.deepEqual(ids, ['fenno', 'infistar-ai', 'runapi', 'oceantoken', 'unity2', 'code0', 'claudeapi', 'y-api', 'aiapi-network'])
  const presetIds = new Set(allPresets({}).map((preset) => preset.id))
  for (const id of ids) assert.ok(!presetIds.has(id), `${id} is a template, not a preset`)
  const ocean = CUSTOM_PROVIDER_TEMPLATES.find((item) => item.id === 'oceantoken')
  assert.deepEqual(ocean.protocols, ['openai', 'responses', 'anthropic'])
  assert.equal(ocean.usage.endpoint, 'https://api.oceantoken.ai/oceantoken/billing/summary')
})

test('convertOmniRouteConfig builds a custom provider from a gateway template', () => {
  const result = convertOmniRouteConfig({
    providerConnections: [{ id: 'c1', provider: 'oceantoken', apiKey: 'sk-ocean' }]
  })
  const provider = result.config.providers.find((item) => item.name === 'oceantoken')
  assert.ok(provider, 'the gateway template gave the connection a provider')
  assert.equal(provider.baseUrl, 'https://api.oceantoken.ai/v1')
  assert.deepEqual(provider.protocols, ['openai', 'responses', 'anthropic'])
  assert.equal(provider.usageFetch?.connectors[0].endpoint, 'https://api.oceantoken.ai/oceantoken/billing/summary')
})

test('convertOmniRouteConfig builds the AI API provider from its template', () => {
  const result = convertOmniRouteConfig({
    providerConnections: [{ id: 'c1', provider: 'aiapi-network', apiKey: 'sk-aiapi' }]
  })
  const provider = result.config.providers.find((item) => item.name === 'aiapi-network')
  assert.ok(provider, 'the gateway template gave the connection a provider')
  assert.equal(provider.displayName, 'AI API (aiapi.network)')
  assert.equal(provider.baseUrl, 'https://api.aiapi.network/v1')
  assert.deepEqual(provider.protocols, ['openai', 'responses', 'anthropic'])
  assert.deepEqual(provider.models.map((model) => model.id), ['glm-5.3-flash'])
  assert.equal(provider.usageFetch, undefined)
})

test('without a catalog a preset has no protocols to route with', () => {
  const preset = presetFor('opencode-go', {})
  assert.deepEqual(preset.capabilities, [], 'protocols come from the catalog (npm + modelApis)')
  assert.deepEqual(resolvePresetEndpoints(preset, {}), [])
})

test('convertOmniRouteConfig matches gateway templates by display name too', () => {
  const result = convertOmniRouteConfig({
    providerConnections: [
      { id: 'c1', provider: 'Fenno.ai', apiKey: 'k1' },
      { id: 'c2', provider: 'Unity2.Ai', apiKey: 'k2' }
    ]
  })
  const fenno = result.config.providers.find((item) => item.name === 'fenno')
  assert.ok(fenno, 'Fenno.ai matched the fenno template')
  assert.equal(fenno.baseUrl, 'https://api.fenno.ai')
  assert.ok(result.config.providers.some((item) => item.name === 'unity2'), 'Unity2.Ai matched the unity2 template')
})

test('convertOmniRouteConfig splits opencode-go endpoints by protocol', () => {
  const catalog = {
    'opencode-go': {
      name: 'OpenCode Go',
      api: 'https://opencode.ai/inference/go/openai/v1',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'claude-haiku-5-5': {
          id: 'claude-haiku-5-5',
          provider: { api: 'https://opencode.ai/inference/go/anthropic/v1', npm: '@ai-sdk/anthropic' }
        }
      }
    }
  }
  const result = convertOmniRouteConfig({
    providerConnections: [{ id: 'c1', provider: 'opencode-go', apiKey: 'k1' }]
  }, { catalog })
  const provider = result.config.providers.find((item) => item.name === 'opencode-go')
  assert.ok(provider)
  assert.deepEqual(provider.endpoints, [
    { baseUrl: 'https://opencode.ai/inference/go/openai/v1', protocols: ['openai'] },
    { baseUrl: 'https://opencode.ai/inference/go/anthropic/v1', protocols: ['anthropic'] }
  ])
})
