import { en, type Catalog } from './en'

export const zhCN: Catalog = {
  // Status banner
  'banner.running': '运行中',
  'banner.stopped': '已停止',
  'banner.notListening': '网关未在监听',
  'banner.back': '← 返回',
  'banner.done': '完成',
  'banner.error': '出现问题',

  // Loading
  'loading.gateway': '正在加载网关状态',
  'loading.usage': '正在加载用量',
  'loading.cardGateway': '网关',
  'loading.cardUsage': '用量',

  // Navigation tabs
  'nav.home': '首页',
  'nav.providers': '服务商',
  'nav.routing': '路由',
  'nav.agents': 'Agent',
  'nav.usage': '用量',
  'nav.logs': '日志',
  'nav.settings': '设置',

  // Log status and detail (display only; search still matches raw values)
  'log.status.success': '成功',
  'log.streamSuffix': ' · 流式',
  'log.recovered': '本次响应前有一个目标失败',
  'log.summary.requests': '{{count}} 个请求',
  'log.summary.errors': '{{count}} 个错误',
  'log.summary.tokens': '{{count}} tokens',

  // Overview stats
  'stats.requests': '请求',
  'stats.success': '成功率',
  'stats.errors': '错误',
  'stats.failovers': '故障转移',
  'stats.models': '模型',
  'stats.agents': 'Agent',
  'stats.policies': '策略',
  'stats.routes': '路由',

  // Provider row badges and confirmations
  'provider.keyCount': '{{count}} 个密钥',
  'provider.keyCount_other': '{{count}} 个密钥',
  'provider.noKey': '无密钥',
  'provider.modelCount': '{{count}} 个模型',
  'provider.modelCount_other': '{{count}} 个模型',
  'provider.deleteConfirm': '删除 {{name}}？此操作无法撤销。',
  'provider.deleteConfirmKeys': '删除 {{name}} 及其 {{count}} 个密钥？此操作无法撤销。',
  'provider.deleteConfirmKeys_other': '删除 {{name}} 及其 {{count}} 个密钥？此操作无法撤销。',

  // Route strategy and client keys
  'route.strategy.fastest': '最快优先',
  'route.strategy.ordered': '按顺序',
  'clientKey.active': '启用',
  'clientKey.disabled': '停用',

  // Usage hints
  'usage.okHint': '{{percent}}% 正常 · {{latency}}',
  'usage.clipboard.success': '• 请求：{{requests}}（成功率 {{success}}%，平均 {{latency}}）',

  // Event-handler flashes (translated at render time through the Notice)
  'flash.providersReachable': '{{count}} 个服务商可达{{fastest}}',
  'flash.providersReachable_other': '{{count}} 个服务商可达{{fastest}}',
  'flash.providerAddedKeys': '已添加服务商 {{name}}',
  'flash.providerAddedKeys_other': '已添加服务商 {{name}}，含 {{count}} 个密钥',
  'flash.keysSaved': '已保存 {{count}} 个密钥到 {{name}}',
  'flash.keysSaved_other': '已保存 {{count}} 个密钥到 {{name}}',
  'flash.labelModelCount': '{{label}}：{{count}} 个模型',
  'flash.labelModelCount_other': '{{label}}：{{count}} 个模型',
  'flash.modelsSaved': '已为 {{name}} 保存 {{count}} 个模型',
  'flash.modelsSaved_other': '已为 {{name}} 保存 {{count}} 个模型',
  'flash.modelsFound': '找到 {{count}} 个模型，请选择要保存的。',
  'flash.modelsFound_other': '找到 {{count}} 个模型，请选择要保存的。',
  'flash.modelsFoundFor': '为 {{name}} 找到 {{count}} 个模型，请选择要保存的。',
  'flash.modelsFoundFor_other': '为 {{name}} 找到 {{count}} 个模型，请选择要保存的。',
  'flash.catalogModelsFound': '为 {{name}} 找到 {{count}} 个目录模型，请选择要添加的。',
  'flash.catalogModelsFound_other': '为 {{name}} 找到 {{count}} 个目录模型，请选择要添加的。',
  'flash.routeModelsFoundFresh': '找到 {{total}} 个模型；其中 {{fresh}} 个尚未保存——勾选后添加并保存。',
  'flash.routeModelsFoundAll': '找到 {{total}} 个模型，全部已可用{{failed}}。',
  'flash.catalogRefreshed': 'models.dev 目录已刷新（{{count}} 个服务商）。',
  'flash.catalogRefreshed_other': 'models.dev 目录已刷新（{{count}} 个服务商）。',

  // Worker messages (matched exactly by translateWorkerMessage)
  'worker.config.providersMustBeArray': 'providers 必须是数组',
  'worker.config.providerNeedsName': '每个 provider 都需要名称',
  'worker.config.routesMustBeArray': 'routes 必须是数组',
  'worker.config.policiesMustBeArray': 'policies 必须是数组',
  'worker.config.clientKeysMustBeArray': 'client keys 必须是数组',
  'worker.config.agentProfilesMustBeArray': 'agent profiles 必须是数组',
  'worker.config.aliasesMustBeObject': 'aliases 必须是对象',
  'worker.models.baseUrlRequired': '获取模型需要先填写基础地址',
  'worker.keys.needsSecretName': '密钥需要 secret 名称',
  'worker.keys.emptyValue': '密钥值不能为空',
  'worker.keys.noSecretName': '密钥缺少 secret 名称',
  'worker.usage.notConfigured': '用量来源未配置'
}

