// English catalog: the authoritative message-key set. Every other locale is
// typed as `typeof en`, so a missing key fails to compile, not at runtime.

export const en = {
  // Status banner
  'banner.running': 'Running',
  'banner.stopped': 'Stopped',
  'banner.notListening': 'Gateway is not listening',
  'banner.back': '← Back',
  'banner.done': 'Done',
  'banner.error': 'Something went wrong',

  // Loading
  'loading.gateway': 'Loading gateway status',
  'loading.usage': 'Loading usage',
  'loading.cardGateway': 'Gateway',
  'loading.cardUsage': 'Usage',

  // Navigation tabs
  'nav.home': 'Home',
  'nav.providers': 'Providers',
  'nav.routing': 'Routing',
  'nav.agents': 'Agents',
  'nav.usage': 'Usage',
  'nav.logs': 'Logs',
  'nav.settings': 'Settings',

  // Log status and detail (display only; search still matches raw values)
  'log.status.success': 'Success',
  'log.streamSuffix': ' · stream',
  'log.recovered': 'a target failed before this response',
  'log.summary.requests': '{{count}} requests',
  'log.summary.errors': '{{count}} errors',
  'log.summary.tokens': '{{count}} tokens',

  // Overview stats
  'stats.requests': 'Requests',
  'stats.success': 'Success',
  'stats.errors': 'Errors',
  'stats.failovers': 'Failovers',
  'stats.models': 'Models',
  'stats.agents': 'Agents',
  'stats.policies': 'Policies',
  'stats.routes': 'Routes',

  // Provider row badges and confirmations
  'provider.keyCount': '{{count}} key',
  'provider.keyCount_other': '{{count}} keys',
  'provider.noKey': 'no key',
  'provider.modelCount': '{{count}} model',
  'provider.modelCount_other': '{{count}} models',
  'provider.deleteConfirm': "Delete {{name}}? This can't be undone.",
  'provider.deleteConfirmKeys': "Delete {{name}} and its {{count}} key? This can't be undone.",
  'provider.deleteConfirmKeys_other': "Delete {{name}} and its {{count}} keys? This can't be undone.",

  // Route strategy and client keys
  'route.strategy.fastest': 'fastest',
  'route.strategy.ordered': 'in order',
  'clientKey.active': 'active',
  'clientKey.disabled': 'disabled',

  // Usage hints
  'usage.okHint': '{{percent}}% ok · {{latency}}',
  'usage.clipboard.success': '• Requests: {{requests}} ({{success}}% success, avg {{latency}})',

  // Event-handler flashes (translated at render time through the Notice)
  'flash.providersReachable': '{{count}} provider reachable{{fastest}}',
  'flash.providersReachable_other': '{{count}} providers reachable{{fastest}}',
  'flash.providerAddedKeys': 'Added provider {{name}}',
  'flash.providerAddedKeys_other': 'Added provider {{name}} with {{count}} keys',
  'flash.keysSaved': 'Saved {{count}} key to {{name}}',
  'flash.keysSaved_other': 'Saved {{count}} keys to {{name}}',
  'flash.labelModelCount': '{{label}}: {{count}} model',
  'flash.labelModelCount_other': '{{label}}: {{count}} models',
  'flash.modelsSaved': 'Saved {{count}} model for {{name}}',
  'flash.modelsSaved_other': 'Saved {{count}} models for {{name}}',
  'flash.modelsFound': 'Found {{count}} model. Pick which to save.',
  'flash.modelsFound_other': 'Found {{count}} models. Pick which to save.',
  'flash.modelsFoundFor': 'Found {{count}} model for {{name}}. Pick which to save.',
  'flash.modelsFoundFor_other': 'Found {{count}} models for {{name}}. Pick which to save.',
  'flash.catalogModelsFound': 'Found {{count}} catalog model for {{name}}. Pick which to add.',
  'flash.catalogModelsFound_other': 'Found {{count}} catalog models for {{name}}. Pick which to add.',
  'flash.routeModelsFoundFresh': 'Found {{total}} models; {{fresh}} not saved yet — tick them to add and save.',
  'flash.routeModelsFoundAll': 'Found {{total}} models, all already available{{failed}}.',
  'flash.catalogRefreshed': 'models.dev catalog refreshed ({{count}} provider).',
  'flash.catalogRefreshed_other': 'models.dev catalog refreshed ({{count}} providers).',

  // Worker messages (matched exactly by translateWorkerMessage)
  'worker.config.providersMustBeArray': 'providers must be an array',
  'worker.config.providerNeedsName': 'each provider needs a name',
  'worker.config.routesMustBeArray': 'routes must be an array',
  'worker.config.policiesMustBeArray': 'policies must be an array',
  'worker.config.clientKeysMustBeArray': 'client keys must be an array',
  'worker.config.agentProfilesMustBeArray': 'agent profiles must be an array',
  'worker.config.aliasesMustBeObject': 'aliases must be an object',
  'worker.models.baseUrlRequired': 'a base URL is required to fetch models',
  'worker.keys.needsSecretName': 'a key needs a secret name',
  'worker.keys.emptyValue': 'empty key value',
  'worker.keys.noSecretName': 'key has no secret name',
  'worker.usage.notConfigured': 'usage fetch not configured'
} satisfies Record<string, string | { one?: string; other: string }>

export type Catalog = typeof en
export type Message = Catalog[keyof Catalog]
