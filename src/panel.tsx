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
  Link,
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
import type { AgentRoute, DetectedRouterInfo, FallbackPolicy, KeyProviderUsage, LogEntry, ModelRoute, ModelTarget, ProviderConfig, ProviderHealthView, ProviderKeyUsage, ProviderKeyUsageReport, ProviderPreset, ProviderUsageMeter, ProviderView, RouterConfig, UsageConnector, UsageMeterMapping, PolicyCondition, PolicyRewrite, RequestPolicy, VpnServerConfig } from './protocol'

// ---------------------------------------------------------------------------
// Localization (zh-CN). tr() looks up the English source text; anything not in
// the table, and every string while the language is English, passes through.
// ---------------------------------------------------------------------------
const uiLang = atom('uiLang', 'zh', { persist: 'plugin' })

const ZH: Record<string, string> = {
  "degraded": "降级",
  "healthy": "健康",
  "stale": "数据过期",
  "— backed by one or more": "，背后对应一个或多个",
  "; the model names your agents send live under": "；Agent 发送的模型名位于",
  ". The current credentials stay saved until new ones are verified.": "。新凭据验证通过前，当前凭据会一直保留。",
  ". Their saved models are unchanged.": "。其已保存的模型保持不变。",
  "A policy fallback runs after the primary target fails. Add routes or raw provider/model targets in the order they should be tried.": "策略回退在主目标失败后执行。按尝试顺序添加路由或原始的 provider/model 目标。",
  "A route is the model name your agents send — like": "路由就是 Agent 发送的模型名，例如",
  "Add a key to read provider usage.": "添加一个密钥后才能读取服务商用量。",
  "Add a policy": "添加策略",
  "Add a provider": "添加服务商",
  "Add a provider first": "请先添加服务商",
  "Add a route": "添加路由",
  "Add a web account once and every agent can use it through the gateway like any other provider. The router keeps the remote chat per conversation and recovers from empty replies, context overflow and stale sessions. Login opens a private Chrome window in Orca; credentials go straight to Orca's secret vault.": "添加一次网页账号，所有 Agent 都能像使用其他服务商一样通过网关使用它。路由器会为每个对话保留对应的远程聊天，并能从空回复、上下文溢出和失效会话中自动恢复。登录会在 Orca 里打开一个无痕 Chrome 窗口，凭据直接存入 Orca 的密钥库。",
  "Add another key": "再添加一个密钥",
  "Add as a provider": "添加为服务商",
  "Add as many keys as you like; they form the provider's pool. Names are filled in for you, and keys are stored in Orca's secret store.": "可以添加任意多个密钥，它们组成该服务商的密钥池。名称会自动填写，密钥保存在 Orca 的密钥库中。",
  "Add endpoint": "添加端点",
  "Add key": "添加密钥",
  "Add policy": "添加策略",
  "Add provider": "添加服务商",
  "Add providers and routes first, or use Edit as text.": "请先添加服务商和路由，或使用“以文本编辑”。",
  "Add rewrite": "添加改写",
  "Add route": "添加路由",
  "Add VPN server": "添加 VPN 服务器",
  "Agent": "Agent",
  "Agents": "Agent",
  "agents routed through the gateway.": "个 Agent 通过网关路由。",
  "Aggressive — also shortens old turns": "激进：另外缩短旧的对话轮次",
  "ago": "前",
  "aliases": "个别名",
  "All upstream calls for this route — including streams — go through the selected server. Other routes stay direct. Add servers under Settings.": "此路由的所有上游调用（包括流式请求）都经所选服务器转发，其他路由仍直连。服务器在“设置”中添加。",
  "Always matches": "始终匹配",
  "An empty target is skipped.": "空目标会被跳过。",
  "Anthropic base URL": "Anthropic 基础地址",
  "Anti-bot headers were not captured — reconnect and send a test message in the browser.": "没有捕获到反爬请求头。请重新连接，并在浏览器里发送一条测试消息。",
  "API key": "API 密钥",
  "Append to array": "追加到数组末尾",
  "at limit": "已达上限",
  "auth": "认证",
  "Auth": "认证",
  "Avg latency": "平均延迟",
  "Base URL": "基础地址",
  "Base URLs and the protocols each one serves.": "基础地址及各自支持的协议。",
  "By credential key": "按凭据密钥",
  "cache": "缓存",
  "Cache": "缓存",
  "Cache hits": "缓存命中",
  "Cache lifetime (seconds)": "缓存有效期（秒）",
  "Cached": "缓存",
  "Cancel": "取消",
  "Cancel login": "取消登录",
  "Capture credentials": "捕获凭据",
  "Capturing…": "捕获中…",
  "Change port": "修改端口",
  "Changing the port restarts a running gateway; both base URLs above follow it.": "修改端口会重启正在运行的网关，上面两个基础地址会随之更新。",
  "Checking...": "检查中...",
  "Choose a provider preset": "选择服务商预设",
  "Choose an OpenAI-compatible provider": "选择一个兼容 OpenAI 的服务商",
  "Choose how to reconnect": "选择重新连接的方式",
  "Circuit breaker": "熔断器",
  "circuit open": "熔断中",
  "Claude requests": "Claude 请求",
  "Clear": "清空",
  "Clear request log": "清空请求日志",
  "Client access": "客户端访问",
  "Close": "关闭",
  "Close model picker": "关闭模型选择器",
  "Close model search": "关闭模型搜索",
  "Closing…": "正在关闭…",
  "Collapse": "收起",
  "Collapse details": "收起详情",
  "Collapse request details": "收起请求详情",
  "Compress old tool output": "压缩旧的工具输出",
  "Compress prompts": "压缩提示词",
  "Compression": "压缩",
  "Compression mode": "压缩模式",
  "Config JSON": "配置 JSON",
  "Configuration": "配置",
  "connected": "已连接",
  "Connected": "已连接",
  "connections ·": "个连接 ·",
  "contains (deep)": "包含（深度）",
  "Context relay": "上下文接力",
  "Context relay on failover": "故障转移时接力上下文",
  "cooling": "冷却中",
  "Copy key": "复制密钥",
  "Copy summary": "复制摘要",
  "Copy this key now": "请立即复制此密钥",
  "Copy usage summary": "复制用量摘要",
  "Cost": "费用",
  "Cost by day": "每日费用",
  "Cost saved": "节省的费用",
  "Couldn't reach": "无法连接",
  "Create client key": "创建客户端密钥",
  "Create key": "创建密钥",
  "Credential": "凭据",
  "Credentials (optional)": "凭据（可选）",
  "Credentials captured. The Chrome window stays open — finish logging in or send your test message, then press Done to close it.": "已捕获凭据。Chrome 窗口会保持打开：完成登录或发送测试消息后，点“完成”关闭它。",
  "Credentials JSON": "凭据 JSON",
  "Custom provider": "自定义服务商",
  "Daily activity": "每日活动",
  "Default model": "默认模型",
  "Default model (optional)": "默认模型（可选）",
  "Delete field": "删除字段",
  "Delete policy": "删除策略",
  "Delete provider": "删除服务商",
  "Delete route": "删除路由",
  "Details": "详情",
  "Detect local routers": "检测本地路由器",
  "Detected local routers": "检测到的本地路由器",
  "Detecting…": "检测中…",
  "Digest length per turn": "每轮摘要长度",
  "Direct (no VPN)": "直连（不走 VPN）",
  "disabled": "已禁用",
  "Dismiss": "忽略",
  "Display name": "显示名称",
  "does not contain": "不包含",
  "does not equal": "不等于",
  "Done": "完成",
  "Each line is one request: the model sent, the provider/model that served it, the key used, status, latency and any failover. Search that text directly, or narrow it with": "每一行是一个请求：发送的模型、实际提供服务的 provider/model、使用的密钥、状态、延迟以及是否发生故障转移。可以直接搜索这些文字，也可以用下面的写法缩小范围：",
  "Edit": "编辑",
  "Edit as text": "以文本编辑",
  "Edit gateway port": "编辑网关端口",
  "Edit key": "编辑密钥",
  "Edit key options": "编辑密钥选项",
  "Edit policy": "编辑策略",
  "Edit route": "编辑路由",
  "Edit VPN server": "编辑 VPN 服务器",
  "Either condition. Also AND, NOT, &&, || and !.": "满足任一条件即可。也支持 AND、NOT、&&、|| 和 !。",
  "Embedding model": "向量模型",
  "Embedding provider": "向量模型服务商",
  "Enabled": "启用",
  "Endpoint": "端点",
  "Endpoints": "端点",
  "equals (loose / numeric)": "等于（宽松/数值）",
  "Errors": "错误",
  "Errors only": "只看错误",
  "Estimated cost": "预估费用",
  "Estimated spend": "预估支出",
  "Every request": "每个请求",
  "Every request the gateway handles shows up here with its route, selected model, status, latency and tokens. Launch an agent to see traffic.": "网关处理的每个请求都会显示在这里，包括路由、选中的模型、状态、延迟和 Token。启动一个 Agent 就能看到流量。",
  "Everything here is global: it applies to every provider and route. Global Policies are matched in order and can rewrite a request or append a fallback chain. The other cards control request optimization, key scheduling and circuit breaking, client API keys for tools outside Orca, and config import/export.": "这里的所有设置都是全局的，作用于每个服务商和路由。全局策略按顺序匹配，可以改写请求或追加回退链。其他卡片用于请求优化、密钥调度和熔断、给 Orca 之外工具使用的客户端 API 密钥，以及配置的导入导出。",
  "Exact — canonical request hash": "精确：规范化后的请求哈希",
  "Expand": "展开",
  "Expand details": "展开详情",
  "Expand request details": "展开请求详情",
  "Expires at": "过期时间",
  "Export config": "导出配置",
  "Export CSV": "导出 CSV",
  "Export request log": "导出请求日志",
  "Export usage CSV": "导出用量 CSV",
  "failover": "故障转移",
  "Failover": "故障转移",
  "Failover or when the prompt is large": "故障转移时或提示词较大时",
  "Failover trail": "故障转移记录",
  "failovers": "次故障转移",
  "Failovers": "故障转移",
  "Fallback": "回退",
  "Fallback chain": "回退链",
  "Fallback entries": "回退条目",
  "Fastest available first": "最快可用的优先",
  "Fastest first ranks targets at request time. Switch to ordered to set a fixed sequence.": "“最快优先”会在请求时对目标排序。切换到“按顺序”可设置固定顺序。",
  "Fetch all models": "获取全部模型",
  "Fetch all models from all providers": "从所有服务商获取全部模型",
  "Fetch models": "获取模型",
  "Fetch the provider's reported usage": "获取服务商上报的用量",
  "Fetch usage": "获取用量",
  "Fetching...": "获取中...",
  "Fetching…": "获取中…",
  "Field": "字段",
  "Fields: provider, route, agent, model, request, target, key, status, error, code, policy, protocol, stream, latency, tokens, input, output, cost, bytes, attempts, cache. Combine with AND / OR / NOT, parentheses and numeric comparisons.": "字段：provider、route、agent、model、request、target、key、status、error、code、policy、protocol、stream、latency、tokens、input、output、cost、bytes、attempts、cache。可以用 AND / OR / NOT、括号和数值比较组合条件。",
  "Fields: provider, route, agent, model, request, target, key, status, error, code, policy, protocol, stream, latency, tokens, input, output, cost, bytes, attempts, cache. Quote values with spaces, e.g.": "字段：provider、route、agent、model、request、target、key、status、error、code、policy、protocol、stream、latency、tokens、input、output、cost、bytes、attempts、cache。值中含空格时要加引号，例如",
  "Filter by provider or model": "按服务商或模型筛选",
  "Filter by route or provider/model": "按路由或 provider/model 筛选",
  "Filter fallback targets": "筛选回退目标",
  "Filter models": "筛选模型",
  "Filter models by name": "按名称筛选模型",
  "Filter targets": "筛选目标",
  "finds requests without an error.": "查找没有错误的请求。",
  "Free web subscriptions, routed natively": "免费网页订阅，原生路由",
  "From preset": "从预设添加",
  "Gateway": "网关",
  "Gateway is not listening": "网关未在监听",
  "Gateway port": "网关端口",
  "Global Policies": "全局策略",
  "Global Policy": "全局策略",
  "greater than": "大于",
  "greater than or equal": "大于等于",
  "Group with parentheses.": "用括号分组。",
  "Hide options": "隐藏选项",
  "Hide paste form": "隐藏粘贴表单",
  "Home": "首页",
  "Home proxy": "家用代理",
  "Hostnames are resolved by the proxy, so DNS queries do not leave locally.": "主机名由代理解析，DNS 查询不会从本机发出。",
  "How each provider's key pool is used, and when a provider is skipped after repeated failures.": "每个服务商的密钥池如何使用，以及连续失败后何时跳过该服务商。",
  "How routing works": "路由如何工作",
  "How settings work": "设置如何工作",
  "How to search the request log": "如何搜索请求日志",
  "HTTP CONNECT proxy": "HTTP CONNECT 代理",
  "Import a Claude Code Router or OmniRoute config, export this one, or detect local router data.": "导入 Claude Code Router 或 OmniRoute 配置、导出当前配置，或检测本地的路由器数据。",
  "Import both (CCR + OmniRoute)": "两个都导入（CCR + OmniRoute）",
  "Import CCR": "导入 CCR",
  "Import config": "导入配置",
  "Import JSON": "导入 JSON",
  "Import OmniRoute": "导入 OmniRoute",
  "in ·": "输入 ·",
  "in order": "按顺序",
  "In the order selected": "按选择的顺序",
  "in this window.": "（当前时间范围内）。",
  "Input": "输入",
  "Keep sessions on one key": "同一会话固定使用一个密钥",
  "Key": "密钥",
  "Key name": "密钥名称",
  "Key pool": "密钥池",
  "Key scheduling": "密钥调度",
  "Keys": "密钥",
  "keys ·": "个密钥 ·",
  "Large-prompt threshold (characters)": "大提示词阈值（字符）",
  "Latency": "延迟",
  "less than": "小于",
  "less than or equal": "小于等于",
  "Limits JSON": "限额 JSON",
  "Lite — whitespace and ANSI only": "轻度：只处理空白和 ANSI 控制码",
  "Live": "实时",
  "Load file": "加载文件",
  "Loading gateway status": "正在加载网关状态",
  "Loading usage": "正在加载用量",
  "Loading…": "加载中…",
  "Local limits": "本地限额",
  "Login in progress": "登录中",
  "Logs": "日志",
  "Lower priority numbers go first. Higher tiers are used only when the preferred tier is cooling, exhausted, or has no headroom left.": "优先级数字越小越先使用。只有优先层在冷却、耗尽或没有余量时，才会使用更高的层。",
  "Map JSON fields with paths like $.data.balance. Set limit, used, or remaining; remaining is derived from limit minus used.": "用 $.data.balance 这样的路径映射 JSON 字段。可设置 limit、used 或 remaining；remaining 由 limit 减去 used 得出。",
  "Match": "匹配",
  "Match all requests": "匹配所有请求",
  "Match mode": "匹配模式",
  "Match source": "匹配来源",
  "Match value": "匹配值",
  "matches glob (*)": "匹配通配符（*）",
  "Merge": "合并",
  "Merge with current config": "与当前配置合并",
  "Meters JSON": "计量 JSON",
  "Migrated failover chains": "已迁移的故障转移链",
  "Minimum request size (characters)": "最小请求大小（字符）",
  "Model": "模型",
  "Model alias": "模型别名",
  "Model IDs": "模型 ID",
  "Model IDs, optionally `id | contextWindow | maxOutput`.": "模型 ID，可写成 `id | contextWindow | maxOutput`。",
  "model name used by agents.": "Agent 使用的模型名。",
  "Models": "模型",
  "Move down": "下移",
  "Move up": "上移",
  "Name": "名称",
  "new": "新",
  "New policy": "新建策略",
  "New route": "新建路由",
  "No agent requests recorded in this window.": "此时间范围内没有 Agent 请求记录。",
  "No agents detected": "未检测到 Agent",
  "No auth": "无认证",
  "No client keys yet. These are bearer keys for tools outside Orca — scripts, other editors, shared machines. Orca-launched agents use the internal launch token and need none.": "还没有客户端密钥。这些是给 Orca 之外的工具（脚本、其他编辑器、共享机器）使用的 Bearer 密钥。由 Orca 启动的 Agent 使用内部启动令牌，不需要这些密钥。",
  "no data": "无数据",
  "No expiry": "永不过期",
  "No fallback": "无回退",
  "no fallback set": "未设置回退",
  "no key": "无密钥",
  "No matching requests": "没有匹配的请求",
  "no models": "无模型",
  "No models discovered": "未发现模型",
  "No models match the filter.": "没有符合筛选条件的模型。",
  "No models match the search.": "没有符合搜索条件的模型。",
  "No policies yet. Add one to rewrite a request, set a default model, or append a fallback chain.": "还没有策略。添加一条来改写请求、设置默认模型或追加回退链。",
  "No provider could be resolved for this entry.": "无法为此条目找到服务商。",
  "No provider models yet.": "还没有服务商模型。",
  "No provider models yet. Add models under Providers first.": "还没有服务商模型。请先在“服务商”中添加模型。",
  "No provider returned any models.": "没有服务商返回模型。",
  "No provider spend recorded in this window.": "此时间范围内没有服务商支出记录。",
  "No requests yet": "还没有请求",
  "No requests yet.": "还没有请求。",
  "No rewrites. The policy can still select a model or attach a fallback.": "没有改写规则。策略仍然可以选择模型或挂接回退。",
  "No route requests recorded in this window.": "此时间范围内没有路由请求记录。",
  "No routes or provider models yet.": "还没有路由或服务商模型。",
  "No servers yet. Add one below, then pick it on a route.": "还没有服务器。在下面添加一个，再到路由里选择它。",
  "No targets match the filter.": "没有符合筛选条件的目标。",
  "No usage recorded": "没有用量记录",
  "No usage recorded yet. Launch an agent and send a request.": "还没有用量记录。启动一个 Agent 并发送请求试试。",
  "Not signed in": "未登录",
  "Number of attempts on the same target before moving to the next.": "切换到下一个目标前，在同一目标上尝试的次数。",
  "Numeric fields take >, >=, < and <=.": "数值字段支持 >、>=、< 和 <=。",
  "of": "/",
  "on a request to skip it.": "请求头。",
  "One local gateway for every coding agent in Orca. Point an agent at it and you can use any provider or subscription you've configured through a single OpenAI-, Anthropic- or Gemini-compatible address. Keys stay in Orca's secret store, are rotated across pools, and protocol and reasoning differences are handled for you — agent code doesn't change.": "为 Orca 里所有编程 Agent 提供一个本地网关。把 Agent 指向它，就能通过一个兼容 OpenAI、Anthropic 或 Gemini 的地址，使用你配置过的任何服务商或订阅。密钥保存在 Orca 的密钥库中，并在密钥池中轮换；协议和推理参数的差异由网关处理，Agent 代码无需改动。",
  "Only after moving to another target": "只在切换到其他目标后",
  "Only cache up to temperature": "只缓存不超过此温度的请求",
  "Open request log": "打开请求日志",
  "OpenAI base URL": "OpenAI 基础地址",
  "Opening Chrome…": "正在打开 Chrome…",
  "Opening…": "正在打开…",
  "Operation": "操作",
  "Operator": "运算符",
  "Opt-in prompt compression, failover context relay, and a response cache. When off, the gateway forwards your payload unchanged.": "可选的提示词压缩、故障转移上下文接力和响应缓存。关闭时，网关原样转发你的请求内容。",
  "Optimization ROI": "优化收益",
  "Optional. Requests rpm/rph/rpd, tokens tpm/tph/tpd, images ipm/iph/ipd, or quotas maxRequests / maxTokens.": "可选。请求数 rpm/rph/rpd、Token 数 tpm/tph/tpd、图片数 ipm/iph/ipd，或总额度 maxRequests / maxTokens。",
  "Options": "选项",
  "or": "或",
  "Or import from file path": "或从文件路径导入",
  "Orca did not find any coding agents on PATH. Install one, restart Orca, and it appears here.": "Orca 没有在 PATH 中找到任何编程 Agent。安装一个后重启 Orca，它就会出现在这里。",
  "Orca-launched agents use the internal launch token and need none of these.": "由 Orca 启动的 Agent 使用内部启动令牌，不需要这些密钥。",
  "Order:": "顺序：",
  "Ordered request matchers. The first one that matches can rewrite the request, set a default model, or append a fallback chain.": "按顺序匹配的请求规则。第一个匹配的规则可以改写请求、设置默认模型或追加回退链。",
  "Other Orca agents": "其他 Orca Agent",
  "out": "输出",
  "Output": "输出",
  "Overview": "概览",
  "Pass through": "直接放行",
  "Paste auth JSON": "粘贴认证 JSON",
  "Paste config JSON (Claude Code Router, OmniRoute, or native format)": "粘贴配置 JSON（Claude Code Router、OmniRoute 或原生格式）",
  "Paste the replacement key": "粘贴替换用的密钥",
  "Path": "路径",
  "Path to .sqlite or .json file": ".sqlite 或 .json 文件路径",
  "Paths use dot notation. JSON values such as numbers, booleans and objects are parsed automatically.": "路径使用点号表示法。数字、布尔值和对象等 JSON 值会自动解析。",
  "Per-provider endpoints, models and keys live under": "各服务商的端点、模型和密钥位于",
  "Pick a provider preset; it fills in the base URL, protocols and default models.": "选择一个服务商预设，它会自动填好基础地址、协议和默认模型。",
  "Point agents at these addresses": "让 Agent 指向这些地址",
  "Policies": "策略",
  "Policy": "策略",
  "Policy name": "策略名称",
  "Port": "端口",
  "Prefer keys with headroom": "优先使用有余量的密钥",
  "Prepend to array": "插入到数组开头",
  "Preset": "预设",
  "Priority": "优先级",
  "Priority tiers": "优先级分层",
  "Probe for a usage source": "探测用量来源",
  "profiles": "个配置档",
  "Prompt compression": "提示词压缩",
  "Protocol": "协议",
  "Provider": "服务商",
  "Provider circuit breaker": "服务商熔断",
  "Provider name": "服务商名称",
  "Provider quota": "服务商额度",
  "Provider quotas & balances": "服务商额度与余额",
  "Providers": "服务商",
  "providers ·": "个服务商 ·",
  "Providers are the model services your agents reach through the gateway — OpenAI, Anthropic, Gemini, a local server, a free web-chat account, or any compatible endpoint. Each owns its endpoints, protocols, model list and key pool. Keys are rotated by priority and weight, stored only as names in Orca's secret store, and a provider is skipped while its circuit is open. Use": "服务商是 Agent 通过网关访问的模型服务：OpenAI、Anthropic、Gemini、本地服务、免费网页聊天账号，或任何兼容的端点。每个服务商有自己的端点、协议、模型列表和密钥池。密钥按优先级和权重轮换，在 Orca 密钥库中只以名称保存；服务商熔断期间会被跳过。用",
  "Proxy password": "代理密码",
  "Proxy username": "代理用户名",
  "Pruned chars": "裁剪的字符数",
  "Quota": "额度",
  "quota unavailable": "额度不可用",
  "Recent activity": "最近活动",
  "Recent turns to leave untouched": "保持不动的最近轮数",
  "Reconnect": "重新连接",
  "Reconnect account": "重新连接账号",
  "Recovered": "已恢复",
  "Refresh quotas": "刷新额度",
  "Refresh status": "刷新状态",
  "Refresh usage": "刷新用量",
  "Remove": "移除",
  "Remove endpoint": "移除端点",
  "Remove from array": "从数组中移除",
  "Remove key": "移除密钥",
  "Remove this key": "移除此密钥",
  "Remove this rewrite": "移除此改写",
  "Remove usage source": "移除用量来源",
  "Replace in array": "在数组中替换",
  "Replay an identical successful response without calling upstream. The cache is scoped by client protocol, stream mode and resolved provider/model. Tools, images and requests above the temperature limit are skipped. Send": "对相同的请求直接重放之前成功的响应，不调用上游。缓存按客户端协议、流式模式和最终的 provider/model 区分。带工具、图片或温度超过上限的请求会被跳过。如需绕过缓存，请发送",
  "reqs ·": "次请求 ·",
  "request": "个请求",
  "Request body": "请求体",
  "Request header": "请求头",
  "Request headers": "请求头（全部）",
  "Request log": "请求日志",
  "Request optimization": "请求优化",
  "Requested": "请求的模型",
  "Requests": "请求数",
  "Requests above this temperature are treated as non-deterministic and are not cached. Default 0.": "温度高于此值的请求被视为非确定性的，不会缓存。默认 0。",
  "Requests sent to that provider.": "发往该服务商的请求。",
  "requests unpriced — cost is a lower bound.": "个请求未定价，费用为下限估计。",
  "Reset": "重置",
  "Resolved order": "最终顺序",
  "Response cache": "响应缓存",
  "Restart gateway": "重启网关",
  "Retries per target": "每个目标的重试次数",
  "Retries the same target": "重试同一目标",
  "Retry delays": "重试间隔",
  "Reusable HTTP CONNECT or SOCKS5 servers. Add as many as you like, then attach one to a route under Routing to tunnel that route's traffic through it.": "可复用的 HTTP CONNECT 或 SOCKS5 服务器。可以添加任意多个，然后在“路由”里把某个服务器挂到路由上，让该路由的流量经它转发。",
  "Reuse the same key for a session header or an identical prompt prefix, keeping upstream prompt caches warm.": "对相同的会话请求头或相同的提示词前缀复用同一个密钥，保持上游提示词缓存处于预热状态。",
  "Revoke key": "吊销密钥",
  "Rewrite": "改写",
  "Rewrites": "改写",
  "Route": "路由",
  "Routes": "路由",
  "Routes, policies and fallback chains decide where each request goes, and warm prompt caches are preserved. Add a provider under": "路由、策略和回退链决定每个请求发往哪里，并保留已预热的提示词缓存。先在",
  "Routing": "路由",
  "Running": "运行中",
  "Save": "保存",
  "Save changes": "保存修改",
  "Save credentials": "保存凭据",
  "Save key": "保存密钥",
  "Save key options": "保存密钥选项",
  "Save logs": "保存日志",
  "Save policy": "保存策略",
  "Save route": "保存路由",
  "Save usage source": "保存用量来源",
  "Save VPN server": "保存 VPN 服务器",
  "Saved as:": "已保存为：",
  "Saving...": "保存中...",
  "Saving…": "保存中…",
  "Search all providers": "搜索所有服务商",
  "Search logs .. provider=openrouter AND status=529": "搜索日志，例如 provider=openrouter AND status=529",
  "Search model name...": "搜索模型名称...",
  "Search models": "搜索模型",
  "Search request log": "搜索请求日志",
  "Select models": "选择模型",
  "selected": "已选",
  "Selected target": "选中的目标",
  "Semantic — also use embeddings": "语义：另外使用向量匹配",
  "Semantic mode calls the embedding model on a cache miss, then compares against stored prompts for the same target. Higher thresholds mean fewer, safer hits.": "语义模式会在缓存未命中时调用向量模型，再与同一目标下已保存的提示词比较。阈值越高，命中越少但越可靠。",
  "Server host": "服务器地址",
  "Server name": "服务器名称",
  "Server port": "服务器端口",
  "Set up": "设置",
  "Set value": "设置值",
  "Settings": "设置",
  "Show all": "显示全部",
  "Show less": "收起",
  "Similarity threshold (0–1)": "相似度阈值（0–1）",
  "Skip keys that are close to a configured limit while another key has room. The Weight option controls that key's share of traffic.": "当其他密钥还有余量时，跳过接近限额的密钥。“权重”选项决定该密钥分到的流量比例。",
  "Skip requests with tools": "跳过带工具的请求",
  "Something went wrong": "出错了",
  "Spend attribution": "支出归属",
  "Standard — also caps old plain-text tool output": "标准：另外限制旧的纯文本工具输出",
  "Start gateway": "启动网关",
  "starts with": "开头是",
  "Status": "状态",
  "Stop gateway": "停止网关",
  "Stopped": "已停止",
  "Stored in Orca's secret store.": "保存在 Orca 的密钥库中。",
  "Stored in Orca's secret store. Leave blank when editing to keep the current credentials.": "保存在 Orca 的密钥库中。编辑时留空则保留当前凭据。",
  "Stored in Orca's secret store. Limits: rpm/rph/rpd, tpm/tph/tpd, ipm/iph/ipd.": "保存在 Orca 的密钥库中。限额：rpm/rph/rpd、tpm/tph/tpd、ipm/iph/ipd。",
  "Stored only as an Orca secret. Revoke it here if it leaks.": "只以 Orca 密钥的形式保存。如果泄露，请在这里吊销。",
  "Success": "成功率",
  "Suggested models:": "推荐模型：",
  "Targets": "目标",
  "Targets are tried from top to bottom. Use the arrows to reorder.": "目标按从上到下的顺序尝试。用箭头调整顺序。",
  "targets. Routes are the only way to fail over across providers: if a target fails or is rate-limited, the gateway moves to the next one.": "目标。路由是跨服务商故障转移的唯一方式：某个目标失败或被限流时，网关会切换到下一个。",
  "Temporarily skip a provider after repeated 5xx or timeout failures, then let one probe through after the cooldown.": "服务商连续出现 5xx 或超时错误后暂时跳过它，冷却结束后放行一个探测请求。",
  "Test": "测试",
  "Test all": "全部测试",
  "Test every provider": "测试所有服务商",
  "Test providers": "测试服务商",
  "The endpoint did not return any models.": "该端点没有返回任何模型。",
  "The latest routed requests": "最近路由的请求",
  "The proxy receives a CONNECT for each upstream endpoint.": "代理会为每个上游端点收到一个 CONNECT 请求。",
  "The sample public proxy is untrusted: its operator can see your prompts and provider keys, and it may stop working at any time. Use it only for a quick test, then replace it with your own VPN.": "示例公共代理不可信：运营者能看到你的提示词和服务商密钥，而且随时可能失效。只用于快速测试，之后请换成你自己的 VPN。",
  "This is the list of coding agents Orca can launch. While the gateway is running, each enabled agent is pointed at it at launch: env-based agents get the gateway address and auth, and OpenCode and Codex also get a generated list of your providers and models. Turn an agent off to leave it on its own settings.": "这里列出的是 Orca 能启动的编程 Agent。网关运行时，每个已启用的 Agent 在启动时都会指向它：通过环境变量配置的 Agent 会拿到网关地址和认证信息，OpenCode 和 Codex 还会拿到自动生成的服务商和模型列表。关闭某个 Agent，它就会使用自己原来的设置。",
  "This policy applies to every request that reaches it.": "此策略作用于到达它的每个请求。",
  "This target has no model and no earlier target to reuse; it is skipped.": "此目标没有模型，前面也没有可复用的目标，将被跳过。",
  "Tick any number of targets. Their order is decided at request time.": "可以勾选任意多个目标，顺序在请求时决定。",
  "Tick targets to add them, then set their order below.": "勾选目标来添加，然后在下面设置顺序。",
  "Time": "时间",
  "to bypass it.": "请求头。",
  "to check connectivity and": "检查连通性，用",
  "to get started; this tab then shows the gateway addresses, usage, provider health and recent activity.": "中添加一个服务商即可开始；之后此页会显示网关地址、用量、服务商健康状况和最近活动。",
  "to pick which models it offers.": "选择它提供哪些模型。",
  "Today": "今天",
  "tok": "Token",
  "tok)": "Token)",
  "Token usage": "Token 用量",
  "Token volume": "Token 量",
  "Tokens": "Token",
  "Tokens by day": "每日 Token",
  "Tokens saved": "节省的 Token",
  "Top models": "热门模型",
  "Top providers": "热门服务商",
  "Total tokens": "总 Token",
  "Trims whitespace, ANSI codes and old tool output before forwarding. Code fences, inline code, URLs, whole JSON payloads and recent turns are left intact. Send": "转发前去掉多余空白、ANSI 控制码和旧的工具输出。代码块、行内代码、URL、完整的 JSON 内容和最近几轮对话保持不变。如果某个请求要跳过压缩，请发送",
  "Try sequence": "尝试顺序",
  "Try sequence picks fastest healthy first, by measured latency and circuit state, or the order you selected. A plain model name that isn't a route resolves to one provider/model and retries only that target. To add fallback after it, attach a": "尝试顺序可以按实测延迟和熔断状态优先选择最快的健康目标，也可以按你选择的顺序。不是路由的普通模型名只会解析到一个 provider/model，并且只重试这一个目标。如果要在它后面追加回退，请在“设置”中挂接一条",
  "Two terms with no operator mean AND.": "两个条件之间不写运算符表示“并且”（AND）。",
  "under Settings.": "。",
  "unpriced": "未定价",
  "Unpriced requests": "未定价的请求",
  "Upstream bytes": "上游字节数",
  "Usage": "用量",
  "Usage endpoint": "用量接口",
  "Usage failed: the endpoint could not be read.": "用量读取失败：无法读取该接口。",
  "Usage source": "用量来源",
  "Usage source removed.": "已移除用量来源。",
  "Usage: no meters returned": "用量：没有返回任何计量项",
  "Use target list": "使用目标列表",
  "used a model with no published pricing catalog entry.": "使用了没有公开定价信息的模型。",
  "Used only when the request has no model set; it is applied before rewrites. Leave blank to route the model the agent sent. A route name works here too.": "仅在请求没有指定模型时使用，并在改写之前生效。留空则按 Agent 发送的模型路由。这里也可以填路由名。",
  "Value": "值",
  "value to replace": "要替换的值",
  "VPN / proxy": "VPN / 代理",
  "VPN / proxy servers": "VPN / 代理服务器",
  "Web chat": "网页聊天",
  "Web login": "网页登录",
  "Weight": "权重",
  "What agents it works with": "支持哪些 Agent",
  "What Orca LLM Router does": "Orca LLM Router 是做什么的",
  "What providers are": "什么是服务商",
  "When": "条件",
  "When a request moves to another target, replace older turns with deterministic one-line handoff digests. No extra model call; the next provider sees the same recent turns and a compact history.": "请求切换到另一个目标时，把较早的对话替换成确定性的一行交接摘要。不会额外调用模型；下一个服务商看到的是同样的最近几轮对话和一份精简的历史。",
  "When every key is cooling or over its limit, requests return HTTP 420 with code": "当所有密钥都在冷却或超出限额时，请求会返回 HTTP 420，错误码为",
  "When to relay": "何时接力"
}

function isZh(): boolean {
  try {
    return read(uiLang) === 'zh'
  } catch {
    return true
  }
}

/** Pick the zh-CN or English form of a message that has interpolated values. */
function L(en: string, zh: string): string {
  return isZh() ? zh : en
}

// Worker error messages, translated where the panel shows them. Patterns are
// anchored on the English text so unknown messages pass through unchanged.
const ERR_ZH: [RegExp, string][] = [
  [/^unknown provider: (.+)$/, '未知服务商：$1'],
  [/^aborted$/, '已中止'],
  [/^not a web-chat provider: (.+)$/, '不是网页聊天服务商：$1'],
  [/^Import failed: ([\s\S]+)$/, '导入失败：$1'],
  [/^proxy CONNECT timed out$/, '代理 CONNECT 超时'],
  [/^every candidate provider is temporarily circuit-open$/, '所有候选服务商都暂时处于熔断状态'],
  [/^usage endpoint returned (\d+)$/, '用量接口返回了 HTTP $1'],
  [/^unsupported SOCKS5 auth method (.+)$/, '不支持的 SOCKS5 认证方式：$1'],
  [/^unknown web-chat transport: (.+)$/, '未知的网页聊天通道：$1'],
  [/^unknown web-chat preset: (.+)$/, '未知的网页聊天预设：$1'],
  [/^unknown preset: (.+)$/, '未知预设：$1'],
  [/^unknown key: (.+)$/, '未知密钥：$1'],
  [/^proxy CONNECT failed with (\d+)$/, '代理 CONNECT 失败，状态码 $1'],
  [/^provider already exists: (.+)$/, '服务商已存在：$1'],
  [/^models\.dev returned (\d+)$/, 'models.dev 返回了 HTTP $1'],
  [/^model list returned (\d+)$/, '模型列表接口返回了 HTTP $1'],
  [/^credentials could not be verified: ([\s\S]+)$/, '凭据无法验证：$1'],
  [/^Unknown source: (.+)$/, '未知来源：$1'],
  [/^SOCKS5 connect failed \((.+)\)$/, 'SOCKS5 连接失败（$1）'],
  [/^Credentials were captured but could not be verified: ([\s\S]+)$/, '已捕获凭据，但无法验证：$1'],
  [/^web-chat transport requires a chat request with messages$/, '网页聊天通道需要包含消息的聊天请求'],
  [/^usage fetch not configured$/, '未配置用量获取'],
  [/^response line too long$/, '响应行过长'],
  [/^request body too large$/, '请求体过大'],
  [/^request body is not valid JSON$/, '请求体不是有效的 JSON'],
  [/^no web-chat login session; start the login first$/, '没有网页聊天登录会话，请先开始登录'],
  [/^no response$/, '没有响应'],
  [/^no model was specified and no default model could be resolved$/, '请求未指定模型，也无法确定默认模型'],
  [/^no credential available$/, '没有可用的凭据'],
  [/^missing client API key$/, '缺少客户端 API 密钥'],
  [/^missing auth secret \(run the web-chat login\)$/, '缺少认证密钥（请先进行网页聊天登录）'],
  [/^key has no secret name$/, '密钥没有密钥名称'],
  [/^invalid client API key$/, '客户端 API 密钥无效'],
  [/^invalid SOCKS5 reply$/, '无效的 SOCKS5 响应'],
  [/^invalid SOCKS5 greeting$/, '无效的 SOCKS5 握手'],
  [/^empty key value$/, '密钥值为空'],
  [/^credentials must be a JSON object$/, '凭据必须是 JSON 对象'],
  [/^connection closed before the response completed$/, '响应完成前连接已关闭'],
  [/^client API keys are required when the gateway binds to a non-loopback host$/, '网关监听非本机地址时必须使用客户端 API 密钥'],
  [/^a key needs a secret name$/, '密钥需要一个密钥名称'],
  [/^a base URL is required to fetch models$/, '获取模型需要基础地址'],
  [/^a VPN server needs a type \(HTTP or SOCKS5\) and a host$/, 'VPN 服务器需要类型（HTTP 或 SOCKS5）和主机地址'],
  [/^Unrecognized config format\. Expected Orca Router, Claude Code Router, or OmniRoute\.$/, '无法识别的配置格式，应为 Orca Router、Claude Code Router 或 OmniRoute 格式。'],
  [/^SOCKS5 proxy requires authentication$/, 'SOCKS5 代理需要认证'],
  [/^SOCKS5 proxy has no acceptable auth method$/, 'SOCKS5 代理没有可接受的认证方式'],
  [/^SOCKS5 host name too long$/, 'SOCKS5 主机名过长'],
  [/^SOCKS5 handshake timed out$/, 'SOCKS5 握手超时'],
  [/^SOCKS5 authentication failed$/, 'SOCKS5 认证失败'],
  [/^OmniRoute installation not found$/, '未找到 OmniRoute 安装'],
  [/^No default app_config row found in Claude Code Router database$/, '在 Claude Code Router 数据库中没有找到默认的 app_config 记录'],
  [/^No JSON content or file path provided$/, '没有提供 JSON 内容或文件路径'],
  [/^Neither Claude Code Router nor OmniRoute installation was found$/, '没有找到 Claude Code Router 或 OmniRoute 安装'],
  [/^Config input must be an object, JSON string, or file path$/, '配置输入必须是对象、JSON 字符串或文件路径'],
  [/^Claude Code Router installation not found$/, '未找到 Claude Code Router 安装'],
  [/^fetch failed$/, '请求失败（网络错误）'],
  [/^The operation was aborted\.?$/, '操作已中止'],
  [/^This operation was aborted$/, '操作已中止']
]

function trErr(message: string): string {
  if (!message || !isZh()) return message
  for (const [pattern, zh] of ERR_ZH) if (pattern.test(message)) return message.replace(pattern, zh)
  return message
}

function tr(text: string): string {
  let lang = 'zh'
  try {
    lang = read(uiLang)
  } catch {
    /* read outside a reactive scope: keep the default */
  }
  if (lang !== 'zh') return text
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)
  if (!match) return text
  const zh = ZH[match[2].replace(/\s+/g, ' ')]
  return zh === undefined ? text : match[1] + zh + match[3]
}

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
  text: string
  tone: 'neutral' | 'success' | 'danger'
  action?: 'configure'
} | null>(null)
const usageDraft = atom({ endpoint: '', auth: 'provider-api-key', meters: '' })
const usageDetected = atom<{ provider: string; endpoint: string; connector: UsageConnector } | null>(null)
type UsageWindow = 'today' | '1h' | '7d' | '30d'
const usageTimeWindow = atom<UsageWindow>('usageTimeWindow', 'today', { persist: 'plugin' })
// Older builds persisted "24h"; fall back to Today rather than leaving no active window.
function currentUsageWindow(): UsageWindow {
  const value = read(usageTimeWindow)
  return value === '1h' || value === '7d' || value === '30d' ? value : 'today'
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
const message = atom('')
const error = atom('')
const createdKey = atom('')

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
const presetName = atom('')
const presetKeys = atom<KeyDraft[]>([blankKeyDraft()])

const customName = atom('')
const customEndpoints = atom<{ baseUrl: string; protocols: string[] }[]>([{ baseUrl: '', protocols: ['openai'] }])
const customModels = atom('')
const customKeys = atom<KeyDraft[]>([blankKeyDraft()])
const customUsageDraft = atom<{ endpoint: string; auth: string; meters: string }>({ endpoint: '', auth: 'provider-api-key', meters: '' })

// Naming fields stay quiet: the effective provider name is shown inline and
// only becomes an input when its edit icon is pressed. `fetchingModels`
// disables the model-pull buttons while a list is in flight.
const presetNameEditing = atom(false)
const fetchingModels = atom(false)

// Model discovery picker. Fetching a provider's models no longer writes the
// whole endpoint list into the config: the fetched ids are offered with
// checkboxes, a name filter and bulk select, and only chosen models are kept.
type ModelChoice = { id: string; checked: boolean; existing: boolean }
const modelPickerFor = atom('')
const modelPickerChoices = atom<ModelChoice[]>([])
const modelPickerFilter = atom('')
const modelPickerSaving = atom(false)

// Cross-provider model search. One request pulls every provider's models and
// they arrive as a single provider-grouped, searchable list; saving writes the
// picked ids into each provider's model list so they show up under Providers
// and as route targets alike.
type GlobalModelChoice = { provider: string; id: string; checked: boolean; existing: boolean }
const globalModelsOpen = atom(false)
const globalModelsFetching = atom(false)
const globalModelsSaving = atom(false)
const globalModelChoices = atom<GlobalModelChoice[]>([])
const globalModelFilter = atom('')
const globalModelErrors = atom<{ provider: string; message: string }[]>([])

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
// Models pulled by "Fetch all models from all providers" in a route's target editor that are not saved to
// their provider yet. Picking one adds it as a target; saving the route also
// writes it into that provider's model list.
const routeFetchedModels = atom<ModelTarget[]>('routeFetchedModels', [])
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
const providerEditEndpoints = atom<{ baseUrl: string; protocols: string[] }[]>('providerEditEndpoints', [])
const providerEditModels = atom('')
// Which provider's full model list is expanded under its header, so long
// endpoint lists stay compact until someone asks for all of them.
const modelsExpandedFor = atom('')

const policyEditIndex = atom(-1)

const SECTIONS = [
  { value: 'overview', get label() { return tr("Home") } },
  { value: 'providers', get label() { return tr("Providers") } },
  { value: 'routing', get label() { return tr("Routing") } },
  { value: 'profiles', get label() { return tr("Agents") } },
  { value: 'usage', get label() { return tr("Usage") } },
  { value: 'logs', get label() { return tr("Logs") } },
  { value: 'settings', get label() { return tr("Settings") } }
]

const SOURCE_OPTIONS = [
  { value: 'request.body', get label() { return tr("Request body") } },
  { value: 'request.header', get label() { return tr("Request header") } },
  { value: 'request.headers', get label() { return tr("Request headers") } }
]
// Operator values are the exact strings evaluateCondition() handles in the
// worker; keep this list in sync with its switch (worker/sidecar.mjs).
const OPERATOR_OPTIONS = [
  { value: 'equals', label: 'equals' },
  { value: '==', get label() { return tr("equals (loose / numeric)") } },
  { value: '!=', get label() { return tr("does not equal") } },
  { value: 'starts-with', get label() { return tr("starts with") } },
  { value: 'contains', label: 'contains' },
  { value: 'contains-deep', get label() { return tr("contains (deep)") } },
  { value: 'not-contains', get label() { return tr("does not contain") } },
  { value: 'matches', get label() { return tr("matches glob (*)") } },
  { value: '>', get label() { return tr("greater than") } },
  { value: '>=', get label() { return tr("greater than or equal") } },
  { value: '<', get label() { return tr("less than") } },
  { value: '<=', get label() { return tr("less than or equal") } }
]
// Operations accepted by applyRewrites() in the worker.
const REWRITE_OPERATIONS = [
  { value: 'set', get label() { return tr("Set value") } },
  { value: 'delete', get label() { return tr("Delete field") } },
  { value: 'array-append', get label() { return tr("Append to array") } },
  { value: 'array-prepend', get label() { return tr("Prepend to array") } },
  { value: 'array-remove', get label() { return tr("Remove from array") } },
  { value: 'array-replace', get label() { return tr("Replace in array") } }
]
// Keep an operator saved by an older panel visible in the Select even when it
// is no longer one of the current options (e.g. a legacy "not-equals" policy).
function operatorOptions() {
  const current = read(policyOperator)
  return OPERATOR_OPTIONS.some((option) => option.value === current)
    ? OPERATOR_OPTIONS
    : [{ value: current, label: current }, ...OPERATOR_OPTIONS]
}

function findPreset(id: string) {
  return read(presetList).find((item) => item.id === id)
}

function presetDescription(preset: ProviderPreset | undefined) {
  if (!preset) return tr("Pick a provider preset; it fills in the base URL, protocols and default models.")
  return `${preset.baseUrl} · ${preset.capabilities.map(friendlyProtocol).join(', ') || L('custom protocols', '自定义协议')}`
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

// Naming for the add-key draft rows: resolve the name each row will be saved
// under, so the form shows the real value and fresh defaults step past names
// that already exist.
function existingProviderNames() {
  return new Set((read(config)?.providers ?? []).map((provider) => provider.name))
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

// The effective provider name for the preset form: the typed override, else the
// preset id bumped past any provider that already uses it.
function presetProviderName() {
  const typed = read(presetName).trim()
  if (typed) return typed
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
    set(keyQuotaReports, result.providers)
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
    set(error, L(`Usage refresh failed: ${(cause as Error).message}`, `刷新用量失败：${trErr((cause as Error).message)}`))
  } finally {
    set(usageRefreshing, false)
  }
}

async function refresh() {
  set(error, '')
  try {
    const activeWindow = currentUsageWindow()
    const [status, loadedConfig, metrics, presets] = await Promise.all([
      plugin.request('router.status', {}),
      plugin.request('router.config.get', {}),
      plugin.request('router.usage', { window: activeWindow }).catch(() => null),
      plugin.request('router.presets', {}).catch(() => ({ presets: [] as ProviderPreset[] }))
    ])
    set(running, status.running)
    set(host, status.host)
    set(port, status.port)
    set(portDraft, String(status.port))
    set(providers, status.providers)
    set(policies, status.policies)
    set(aliases, status.aliases)
    set(clientKeys, status.clientKeys)
    set(agentList, status.agents ?? [])
    set(routeFailovers, status.routeFailovers ?? {})
    set(routeRequests, status.routeRequests ?? {})
    if (read(logLive)) set(logs, status.logs)
    set(config, loadedConfig.config)
    set(usage, metrics)
    set(presetList, presets.presets)
  } catch (cause) {
    set(error, L(`Status failed: ${(cause as Error).message}`, `获取状态失败：${trErr((cause as Error).message)}`))
  } finally {
    set(loaded, true)
    void refreshKeyQuotas()
  }
}

async function mutate(name: 'router.start' | 'router.stop' | 'router.restart') {
  set(error, '')
  set(message, '')
  try {
    await plugin.request(name, {})
    set(message, name === 'router.stop' ? L('Gateway stopped.', '网关已停止。') : L('Gateway is running.', '网关正在运行。'))
    await refresh()
  } catch (cause) {
    set(error, L(`${name.replace('router.', '')} failed: ${(cause as Error).message}`, `${name.replace('router.', '')} 失败：${trErr((cause as Error).message)}`))
  }
}

// The port lives in Orca's plugin settings (retries and timeouts read it the
// same way). Changing it restarts a running gateway so the new address applies
// immediately; a stopped one picks it up on the next start.
async function saveGatewayPort() {
  const next = Number(read(portDraft).trim())
  if (!Number.isInteger(next) || next < 1024 || next > 65535) {
    set(error, L('Gateway port must be a whole number between 1024 and 65535', '网关端口必须是 1024 到 65535 之间的整数'))
    return
  }
  const wasRunning = read(running)
  set(error, '')
  set(message, '')
  set(savingPort, true)
  try {
    await settings.set('port', next)
    if (wasRunning) {
      const result = await plugin.request('router.restart', {})
      await refresh()
      if (!result.running) {
        set(error, L(`Gateway did not start on port ${next}; the port may be in use.`, `网关没能在端口 ${next} 上启动，该端口可能已被占用。`))
        return
      }
      set(message, L(`Gateway restarted on port ${next}.`, `网关已在端口 ${next} 上重启。`))
    } else {
      await refresh()
      set(message, L(`Gateway port set to ${next}.`, `网关端口已设为 ${next}。`))
    }
    set(editingPort, false)
  } catch (cause) {
    set(error, L(`Port change failed: ${(cause as Error).message}`, `修改端口失败：${trErr((cause as Error).message)}`))
  } finally {
    set(savingPort, false)
  }
}

async function testProviders() {
  set(error, '')
  set(message, '')
  try {
    const { results } = await plugin.request('router.test', {})
    await refresh()
    const down = results.filter((result) => !result.ok)
    const fastest = results
      .filter((result) => result.ok && Number.isFinite(result.latencyMs))
      .sort((a, b) => a.latencyMs - b.latencyMs)[0]
    const fastestNote = fastest ? L(` · fastest ${fastest.provider} ${fastest.latencyMs}ms`, ` · 最快 ${fastest.provider} ${fastest.latencyMs}ms`) : ''
    set(
      message,
      down.length
        ? L(`Unreachable: ${down.map((result) => `${result.provider}${result.message ? ` (${result.message})` : ''}`).join(', ')}`, `无法连接：${down.map((result) => `${result.provider}${result.message ? `（${trErr(result.message)}）` : ''}`).join('、')}`)
        : L(`${results.length} provider${results.length === 1 ? '' : 's'} reachable${fastestNote}`, `${results.length} 个服务商可以连接${fastestNote}`)
    )
  } catch (cause) {
    set(error, L(`Connectivity test failed: ${(cause as Error).message}`, `连通性测试失败：${trErr((cause as Error).message)}`))
  }
}

async function testProvider(name: string) {
  set(error, '')
  set(message, '')
  try {
    const { results } = await plugin.request('router.testProvider', { provider: name })
    await refresh()
    const result = results[0]
    set(message, result?.ok
      ? L(`${name} is reachable (${result.latencyMs ?? '—'}ms)`, `${name} 可以连接（${result.latencyMs ?? '—'}ms）`)
      : L(`${name} failed${result?.status ? ` (HTTP ${result.status})` : ''}${result?.message ? `: ${result.message}` : ''}`, `${name} 连接失败${result?.status ? `（HTTP ${result.status}）` : ''}${result?.message ? `：${trErr(result.message)}` : ''}`))
  } catch (cause) {
    set(error, L(`Test failed: ${(cause as Error).message}`, `测试失败：${trErr((cause as Error).message)}`))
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

// `modelWindows` is populated by the worker (model discovery and the models.dev
// sync), never edited here, and re-merged from the worker's live copy on save.
// It grows with every discovered model, so round-tripping the whole cache
// through the panel can exceed Orca's panel-message size limit (64 KB) and make
// every save fail with "Message exceeds the size limit." Send everything the
// panel actually owns, but leave that cache out of the wire payload.
function configSavePayload(next: RouterConfig): RouterConfig {
  const payload = { ...next } as RouterConfig & { modelWindows?: unknown }
  delete payload.modelWindows
  return payload
}

async function saveConfig(mutator: (next: RouterConfig) => void) {
  const current = read(config)
  if (!current) {
    set(error, L('Config not loaded yet', '配置尚未加载'))
    return false
  }
  const next = structuredClone(current)
  mutator(next)
  try {
    await plugin.request('router.config.save', { config: configSavePayload(next) })
    set(config, next)
    await refresh()
    return true
  } catch (cause) {
    set(error, L(`Save failed: ${(cause as Error).message}`, `保存失败：${trErr((cause as Error).message)}`))
    return false
  }
}

async function dismissMigrationReport() {
  const saved = await saveConfig((next) => {
    next.migration = []
  })
  if (saved) set(message, L('Migration report dismissed', '已忽略迁移报告'))
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------
async function addPresetProvider() {
  const id = read(presetId).trim()
  if (!id) {
    set(error, L('Choose a preset first', '请先选择一个预设'))
    return
  }
  set(error, '')
  set(message, '')
  try {
    const result = await plugin.request('router.provider.addPreset', {
      presetId: id,
      name: presetProviderName()
    })
    let added = 0
    try {
      added = await addDraftKeys(result.provider, read(presetKeys), existingSecretNames())
    } catch (cause) {
      set(error, L(`Provider saved, but a key failed: ${(cause as Error).message}`, `服务商已保存，但有一个密钥保存失败：${trErr((cause as Error).message)}`))
    }
    set(message, L(`Added provider ${result.provider}${added ? ` with ${added} key${added === 1 ? '' : 's'}` : ''}`, `已添加服务商 ${result.provider}${added ? `，含 ${added} 个密钥` : ''}`))
    set(presetId, '')
    set(presetName, '')
    set(presetKeys, [blankKeyDraft()])
    set(presetNameEditing, false)
    set(addProviderOpen, false)
    closeModelPicker()
    await refresh()
  } catch (cause) {
    set(error, L(`Add provider failed: ${(cause as Error).message}`, `添加服务商失败：${trErr((cause as Error).message)}`))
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
    set(error, L('Custom provider needs a name and base URL', '自定义服务商需要填写名称和基础地址'))
    return
  }
  if (!endpoints.some((endpoint) => endpoint.protocols.length)) {
    set(error, L('Enable at least one protocol', '请至少启用一种协议'))
    return
  }
  const protocols = [...new Set(endpoints.flatMap((endpoint) => endpoint.protocols))]
  const models = parseModelLines(read(customModels)).map(({ id, contextWindow, maxOutput }) => ({
    id,
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutput ? { maxOutput } : {})
  }))
  set(error, '')
  set(message, '')
  const saved = await saveConfig((next) => {
    next.providers.push({ name, baseUrl: endpoints[0].baseUrl, endpoints, protocols, models, keys: [] })
  })
  if (!saved) return
  let added = 0
  try {
    added = await addDraftKeys(name, read(customKeys), existingSecretNames())
  } catch (cause) {
    set(error, L(`Provider saved, but a key failed: ${(cause as Error).message}`, `服务商已保存，但有一个密钥保存失败：${trErr((cause as Error).message)}`))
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
              auth: usage.auth === 'none' ? 'none' : 'provider-api-key',
              mapping: { meters: meters as UsageMeterMapping[] }
            }]
          }
        })
      }
    } catch {
      set(error, L('Usage source was not saved: check the endpoint and meters JSON', '用量来源未保存：请检查接口地址和计量 JSON'))
    }
  }
  set(message, L(`Added provider ${name}${added ? ` with ${added} key${added === 1 ? '' : 's'}` : ''}`, `已添加服务商 ${name}${added ? `，含 ${added} 个密钥` : ''}`))
  set(customName, '')
  set(customEndpoints, [{ baseUrl: '', protocols: ['openai'] }])
  set(customModels, '')
  set(customKeys, [blankKeyDraft()])
  set(customUsageDraft, { endpoint: '', auth: 'provider-api-key', meters: '' })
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
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(L('expected a JSON object', '需要一个 JSON 对象'))
      parsedLimits.push(parsed as Record<string, unknown>)
    } catch (cause) {
      throw new Error(
        L(`Key ${rows[index].position + 1} limits must be a JSON object like {"rpm":60,"rpd":1000} (${(cause as Error).message})`, `第 ${rows[index].position + 1} 个密钥的限额必须是 JSON 对象，例如 {"rpm":60,"rpd":1000}（${trErr((cause as Error).message)}）`)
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
    set(error, L('Add at least one API key', '请至少添加一个 API 密钥'))
    return
  }
  set(error, '')
  set(message, '')
  try {
    const added = await addDraftKeys(providerName, drafts, existingSecretNames())
    set(keyDrafts, [])
    set(keyFormFor, '')
    set(message, L(`Saved ${added} key${added === 1 ? '' : 's'} to ${providerName}`, `已为 ${providerName} 保存 ${added} 个密钥`))
    await refresh()
  } catch (cause) {
    set(error, L(`Key failed: ${(cause as Error).message}`, `密钥保存失败：${trErr((cause as Error).message)}`))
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
  set(error, '')
  set(message, '')
  try {
    await plugin.request('router.key.update', { provider: providerName, secretKey, ...patch })
    await refresh()
    return true
  } catch (cause) {
    set(error, L(`Key update failed: ${(cause as Error).message}`, `更新密钥失败：${trErr((cause as Error).message)}`))
    return false
  }
}

async function removeProviderKey(providerName: string, secretKey: string) {
  set(error, '')
  set(message, '')
  try {
    await plugin.request('router.key.remove', { provider: providerName, secretKey })
    set(message, L(`Removed key from ${providerName}`, `已从 ${providerName} 移除密钥`))
    await refresh()
  } catch (cause) {
    set(error, L(`Remove key failed: ${(cause as Error).message}`, `移除密钥失败：${trErr((cause as Error).message)}`))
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
  set(error, '')
  set(message, '')
  set(keyEditValueLoading, true)
  try {
    const value = await providerKeyValue(secretKey)
    if (read(keyEditFor) !== token) return
    set(keyEditValue, value)
    set(keyEditValueOpen, true)
  } catch (cause) {
    if (read(keyEditFor) !== token) return
    set(error, L(`Edit key failed: ${(cause as Error).message}`, `编辑密钥失败：${trErr((cause as Error).message)}`))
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
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(L('expected a JSON object', '需要一个 JSON 对象'))
      limits = parsed as Record<string, unknown>
    } catch (cause) {
      set(error, L(`Key limits must be a JSON object like {"rpm":60,"rpd":1000} (${(cause as Error).message})`, `密钥限额必须是 JSON 对象，例如 {"rpm":60,"rpd":1000}（${trErr((cause as Error).message)}）`))
      return
    }
  }
  set(error, '')
  const saved = await updateProviderKey(providerName, secretKey, {
    id: read(keyEditName).trim() || undefined,
    value: read(keyEditValue).trim() || undefined,
    priority: Number(read(keyEditPriority)) || 0,
    weight: Number(read(keyEditWeight)) || 1,
    limits
  })
  if (saved) {
    closeKeyEdit()
    set(message, L(`Saved key options for ${providerName}`, `已保存 ${providerName} 的密钥选项`))
  }
}

async function saveKeyValueEdit(providerName: string, secretKey: string) {
  const value = read(keyEditValue).trim()
  if (!value) {
    set(error, L('Enter a key value before saving', '保存前请先输入密钥'))
    return
  }
  set(error, '')
  const saved = await updateProviderKey(providerName, secretKey, { value })
  if (saved) {
    set(keyEditValue, '')
    set(keyEditValueOpen, false)
    set(message, L(`Updated API key for ${providerName}`, `已更新 ${providerName} 的 API 密钥`))
  }
}

// Key values never live in the config (which stores secret names only), so
// copying reads the encrypted value from Orca's secret store on demand.
async function providerKeyValue(secretKey: string) {
  const value = await secrets.get(secretKey)
  if (!value) throw new Error(L(`no stored value for ${secretKey}`, `${secretKey} 没有已保存的值`))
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
    if (!copied) throw new Error(L('clipboard is unavailable', '剪贴板不可用'))
  }
}

async function copyProviderKey(secretKey: string) {
  set(error, '')
  set(message, '')
  try {
    const value = await providerKeyValue(secretKey)
    await copyText(value)
    set(message, L(`Copied ${secretKey} to the clipboard.`, `已把 ${secretKey} 复制到剪贴板。`))
  } catch (cause) {
    set(error, L(`Copy key failed: ${(cause as Error).message}`, `复制密钥失败：${trErr((cause as Error).message)}`))
  }
}

async function discover(name: string) {
  set(error, '')
  set(message, '')
  set(fetchingModels, true)
  try {
    const result = await plugin.request('router.discoverModels', { provider: name })
    const knownIds = (configProvider(name)?.models ?? []).map((model) => model.id)
    openModelPicker(`provider:${name}`, result.models, knownIds)
    set(
      message,
      L(`Found ${result.models.length} model${result.models.length === 1 ? '' : 's'} for ${name}. Pick which to save.`, `为 ${name} 找到 ${result.models.length} 个模型，请选择要保存的模型。`)
    )
  } catch (cause) {
    set(error, L(`Fetch models failed: ${(cause as Error).message}`, `获取模型失败：${trErr((cause as Error).message)}`))
  } finally {
    set(fetchingModels, false)
  }
}

// The picker is global so only one fetched list is open at a time: a list on
// another provider (or in the add/edit form) closes when a new fetch lands.
function openModelPicker(token: string, fetched: string[], existingIds: string[]) {
  const known = new Set(existingIds)
  const seen = new Set<string>()
  const choices: ModelChoice[] = []
  for (const id of fetched) {
    const trimmed = id.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    choices.push({ id: trimmed, checked: known.has(trimmed), existing: known.has(trimmed) })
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
  set(error, '')
  set(target, next.map((id) => lineById.get(id) ?? id).join('\n'))
  closeModelPicker()
  set(message, L(`${label}: ${next.length} model${next.length === 1 ? '' : 's'}`, `${label}：${next.length} 个模型`))
}

// Save the selected fetched models as the provider's endpoint list. Models the
// endpoint did not return stay put, so hand-written extras are never dropped;
// unchecking a fetched model removes it. Known entries keep their
// description/pricing metadata.
async function savePickedModels(name: string) {
  const cfg = configProvider(name)
  if (!cfg) {
    set(error, L(`Provider ${name} no longer exists`, `服务商 ${name} 已不存在`))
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
  set(error, '')
  set(message, '')
  set(modelPickerSaving, true)
  try {
    const saved = await saveConfig((next) => {
      const provider = next.providers.find((item) => item.name === name)
      if (!provider) return
      provider.models = ids.map((id) => known.get(id) ?? { id })
    })
    if (!saved) return
    closeModelPicker()
    set(message, L(`Saved ${ids.length} model${ids.length === 1 ? '' : 's'} for ${name}`, `已为 ${name} 保存 ${ids.length} 个模型`))
  } finally {
    set(modelPickerSaving, false)
  }
}

// Fetch every provider's models in one request and open the cross-provider
// picker, seeding each row from the models the provider already has saved.
async function fetchAllModels() {
  set(error, '')
  set(message, '')
  set(globalModelsFetching, true)
  try {
    const result = await plugin.request('router.discoverAllModels', {})
    const choices: GlobalModelChoice[] = []
    const seen = new Set<string>()
    const errors: { provider: string; message: string }[] = []
    let reached = 0
    for (const entry of result.providers) {
      if (entry.error) errors.push({ provider: entry.provider, message: entry.error })
      if (entry.models.length) reached++
      const known = new Set((configProvider(entry.provider)?.models ?? []).map((model) => model.id))
      for (const raw of entry.models) {
        const id = raw.trim()
        if (!id) continue
        const key = `${entry.provider}\u0000${id}`
        if (seen.has(key)) continue
        seen.add(key)
        choices.push({ provider: entry.provider, id, checked: known.has(id), existing: known.has(id) })
      }
    }
    set(globalModelChoices, choices)
    set(globalModelErrors, errors)
    set(globalModelFilter, '')
    set(globalModelsOpen, true)
    set(
      message,
      choices.length
        ? L(`Found ${choices.length} model${choices.length === 1 ? '' : 's'} across ${reached} provider${
            reached === 1 ? '' : 's'
          }. Pick which to make available.`, `在 ${reached} 个服务商中找到 ${choices.length} 个模型，请选择要启用的模型。`)
        : L('No provider returned any models.', '没有服务商返回模型。')
    )
  } catch (cause) {
    set(error, L(`Search models failed: ${(cause as Error).message}`, `搜索模型失败：${trErr((cause as Error).message)}`))
  } finally {
    set(globalModelsFetching, false)
  }
}

function closeGlobalModels() {
  set(globalModelsOpen, false)
  set(globalModelChoices, [])
  set(globalModelFilter, '')
  set(globalModelErrors, [])
}

function toggleGlobalModel(provider: string, id: string, checked: boolean) {
  update(globalModelChoices, (list) =>
    list.map((choice) => (choice.provider === provider && choice.id === id ? { ...choice, checked } : choice))
  )
}

// Bulk actions take explicit keys, so callers can target every fetched model or
// only the rows left after filtering.
function setGlobalModelChoices(keys: string[], checked: boolean) {
  const target = new Set(keys)
  update(globalModelChoices, (list) =>
    list.map((choice) =>
      target.has(`${choice.provider}\u0000${choice.id}`) ? { ...choice, checked } : choice
    )
  )
}

// Persist the picked models into every provider's list. A provider whose fetch
// failed has no rows and keeps its models untouched; models the endpoint did not
// return are kept too, so hand-written extras survive.
async function saveGlobalModels() {
  const choices = read(globalModelChoices)
  const selected = choices.filter((choice) => choice.checked)
  set(error, '')
  set(message, '')
  set(globalModelsSaving, true)
  try {
    const saved = await saveConfig((next) => {
      for (const provider of next.providers) {
        const rows = choices.filter((choice) => choice.provider === provider.name)
        if (!rows.length) continue
        const fetched = new Set(rows.map((row) => row.id))
        const selectedSet = new Set(rows.filter((row) => row.checked).map((row) => row.id))
        const known = new Map((provider.models ?? []).map((model) => [model.id, model]))
        const ids = (provider.models ?? [])
          .map((model) => model.id)
          .filter((id) => !fetched.has(id) || selectedSet.has(id))
        const present = new Set(ids)
        for (const row of rows) {
          if (!row.checked || present.has(row.id)) continue
          present.add(row.id)
          ids.push(row.id)
        }
        provider.models = ids.map((id) => known.get(id) ?? { id })
      }
    })
    if (!saved) return
    set(globalModelsOpen, false)
    set(globalModelChoices, [])
    set(globalModelErrors, [])
    set(message, L(`Made ${selected.length} model${selected.length === 1 ? '' : 's'} available.`, `已启用 ${selected.length} 个模型。`))
  } finally {
    set(globalModelsSaving, false)
  }
}

// Route target editor variant of the cross-provider pull: fetch every provider,
// then offer the models that are not saved to their provider yet as extra target
// choices. Ticking one adds it as a target; saving the route also writes it into
// that provider's model list, so there is no second list to reconcile.
async function fetchRouteModels() {
  set(error, '')
  set(message, '')
  set(globalModelsFetching, true)
  try {
    const result = await plugin.request('router.discoverAllModels', {})
    const existing = new Set<string>()
    for (const provider of read(providers)) {
      for (const model of provider.models ?? []) existing.add(`${provider.name}\u0000${model}`)
    }
    const fetched: ModelTarget[] = []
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
        if (existing.has(key)) continue
        fetched.push({ provider: entry.provider, model: id })
      }
    }
    set(routeFetchedModels, fetched)
    set(
      message,
      fetched.length
        ? L(`Found ${total} models; ${fetched.length} not saved yet — tick them to add and save.`, `找到 ${total} 个模型，其中 ${fetched.length} 个尚未保存，勾选后即可添加并保存。`)
        : L(`Found ${total} models, all already available${failed ? ` (${failed} provider(s) unreachable)` : ''}.`, `找到 ${total} 个模型，已全部可用${failed ? `（${failed} 个服务商无法连接）` : ''}。`)
    )
  } catch (cause) {
    set(error, L(`Search models failed: ${(cause as Error).message}`, `搜索模型失败：${trErr((cause as Error).message)}`))
  } finally {
    set(globalModelsFetching, false)
  }
}

type ParsedModelLine = { id: string; contextWindow?: number; maxOutput?: number }

// A model line is `id`, or `id | contextWindow | maxOutput` for providers whose
// /v1/models response does not expose limits. The extra columns are optional
// and stored on the model entry, which takes precedence over discovery data.
function parseModelLines(text: string): ParsedModelLine[] {
  const entries: ParsedModelLine[] = []
  const seen = new Set<string>()
  for (const raw of text.split(/[\n,]/)) {
    const line = raw.trim()
    if (!line) continue
    const [idPart, contextPart, outputPart] = line.split('|').map((part) => part.trim())
    const id = idPart ?? ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const contextWindow = Number.parseInt(contextPart ?? '', 10)
    const maxOutput = Number.parseInt(outputPart ?? '', 10)
    entries.push({
      id,
      ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
      ...(Number.isFinite(maxOutput) && maxOutput > 0 ? { maxOutput } : {})
    })
  }
  return entries
}

function modelTextIds(text: string) {
  return parseModelLines(text).map((entry) => entry.id)
}

function formatModelLines(models: { id: string; contextWindow?: number; maxOutput?: number }[] | undefined) {
  return (models ?? [])
    .map((model) => {
      if (!model.contextWindow && !model.maxOutput) return model.id
      return [model.id, model.contextWindow ?? '', model.maxOutput ?? ''].join(' | ').trim()
    })
    .join('\n')
}

// Fill the custom provider's model textarea from its endpoint. The form is not
// saved yet, so the base URL, protocols and (optional) key come straight from
// the fields. The fetched list lands in the picker first.
async function fetchCustomModels() {
  const endpoint = read(customEndpoints)[0]
  const baseUrl = endpoint?.baseUrl.trim() ?? ''
  if (!baseUrl) {
    set(error, L('Add a base URL before fetching models', '获取模型前请先添加基础地址'))
    return
  }
  const protocols = endpoint.protocols
  set(error, '')
  set(message, '')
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
    openModelPicker('custom', result.models, modelTextIds(read(customModels)))
    set(message, L(`Found ${result.models.length} model${result.models.length === 1 ? '' : 's'}. Pick which to save.`, `找到 ${result.models.length} 个模型，请选择要保存的模型。`))
  } catch (cause) {
    set(error, L(`Fetch models failed: ${(cause as Error).message}`, `获取模型失败：${trErr((cause as Error).message)}`))
  } finally {
    set(fetchingModels, false)
  }
}

// Fill the provider edit model textarea from the saved provider (its endpoint
// and enabled key). Nothing is persisted until Save changes.
async function fetchEditModels(name: string) {
  set(error, '')
  set(message, '')
  set(fetchingModels, true)
  try {
    const result = await plugin.request('router.discoverModels', { provider: name })
    openModelPicker(`edit:${name}`, result.models, modelTextIds(read(providerEditModels)))
    set(
      message,
      L(`Found ${result.models.length} model${result.models.length === 1 ? '' : 's'} for ${name}. Pick which to save.`, `为 ${name} 找到 ${result.models.length} 个模型，请选择要保存的模型。`)
    )
  } catch (cause) {
    set(error, L(`Fetch models failed: ${(cause as Error).message}`, `获取模型失败：${trErr((cause as Error).message)}`))
  } finally {
    set(fetchingModels, false)
  }
}

function usageMeterSummary(meters: ProviderUsageMeter[]) {
  return meters
    .map((meter) => {
      const value = meter.remaining ?? meter.used ?? meter.limit
      return `${meter.label ?? meter.id ?? 'meter'}: ${value ?? 'n/a'} ${meter.unit ?? ''}`.trim()
    })
    .join('; ')
}

async function fetchUsage(name: string) {
  set(error, '')
  set(message, '')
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
        text: summary || (errors.length ? L(`Usage failed: ${errors[0].message}`, `用量读取失败：${trErr(errors[0].message)}`) : tr("Usage: no meters returned")),
        tone: summary ? 'success' : 'danger'
      })
      return
    }
    if (report?.reason === 'no-keys') {
      set(usageNote, { provider: name, text: tr("Add a key to read provider usage."), tone: 'neutral' })
      return
    }
    if (report?.reason === 'error') {
      set(usageNote, { provider: name, text: tr("Usage failed: the endpoint could not be read."), tone: 'danger' })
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
        text: L(`Detected ${usageMeterSummary(probe.meters)} from ${probe.endpoint}. Save it to keep it.`, `从 ${probe.endpoint} 检测到 ${usageMeterSummary(probe.meters)}。保存后才会保留。`),
        tone: 'success'
      })
      return
    }
    const tried = probe.tried?.length ?? 0
    set(usageNote, {
      provider: name,
      text: probe.reason === 'no-keys'
        ? tr("Add a key to read provider usage.")
        : L(`No usage source found${tried ? ` after trying ${tried} endpoint${tried === 1 ? '' : 's'}` : ''}.`, `没有找到用量来源${tried ? `（已尝试 ${tried} 个接口）` : ''}。`),
      tone: 'neutral',
      action: probe.reason === 'no-keys' ? undefined : 'configure'
    })
  } catch (cause) {
    set(usageNote, { provider: name, text: L(`Usage failed: ${(cause as Error).message}`, `用量读取失败：${trErr((cause as Error).message)}`), tone: 'danger' })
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
  set(providerEditEndpoints, editEndpointsFor(cfg, provider))
  set(providerEditModels, formatModelLines(cfg?.models))
  set(usageDraft, {
    endpoint: connector?.endpoint ?? '',
    auth: connector?.auth === 'none' ? 'none' : 'provider-api-key',
    meters: connector?.mapping?.meters?.length ? JSON.stringify(connector.mapping.meters, null, 2) : ''
  })
  set(usageDetected, null)
}

async function saveUsageSource(name: string) {
  const draft = read(usageDraft)
  const endpoint = draft.endpoint.trim()
  if (!/^https?:\/\//i.test(endpoint)) {
    set(error, L('Usage endpoint must start with http:// or https://', '用量接口必须以 http:// 或 https:// 开头'))
    return
  }
  let meters: unknown
  try {
    meters = JSON.parse(draft.meters || '[]')
  } catch {
    set(error, L('Meters must be valid JSON', '计量项必须是有效的 JSON'))
    return
  }
  if (!Array.isArray(meters) || !meters.length) {
    set(error, L('Add at least one meter mapping', '请至少添加一个计量映射'))
    return
  }
  set(error, '')
  try {
    await plugin.request('router.provider.usage', {
      provider: name,
      usageFetch: {
        enabled: true,
        connectors: [{
          id: 'custom',
          type: 'http-json',
          endpoint,
          auth: draft.auth === 'none' ? 'none' : 'provider-api-key',
          mapping: { meters: meters as UsageMeterMapping[] }
        }]
      }
    })
    set(usageDetected, null)
    await refresh()
    await fetchUsage(name)
    set(message, L('Usage source saved', '用量来源已保存'))
  } catch (cause) {
    set(error, L(`Usage source failed: ${(cause as Error).message}`, `用量来源保存失败：${trErr((cause as Error).message)}`))
  }
}

async function clearUsageSource(name: string) {
  set(error, '')
  try {
    await plugin.request('router.provider.usage', { provider: name, usageFetch: null })
    set(keyQuotaReports, read(keyQuotaReports).filter((item) => item.provider !== name))
    set(usageDetected, null)
    await refresh()
    set(usageNote, { provider: name, text: tr("Usage source removed."), tone: 'neutral' })
  } catch (cause) {
    set(error, L(`Usage source failed: ${(cause as Error).message}`, `用量来源保存失败：${trErr((cause as Error).message)}`))
  }
}

async function saveDetectedUsage(name: string) {
  const detected = read(usageDetected)
  if (!detected || detected.provider !== name) return
  set(error, '')
  try {
    await plugin.request('router.provider.usage', {
      provider: name,
      usageFetch: { enabled: true, connectors: [detected.connector] }
    })
    set(usageDetected, null)
    await refresh()
    await fetchUsage(name)
    set(message, L('Usage source saved', '用量来源已保存'))
  } catch (cause) {
    set(error, L(`Usage source failed: ${(cause as Error).message}`, `用量来源保存失败：${trErr((cause as Error).message)}`))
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
    set(error, L('Provider needs a base URL', '服务商需要填写基础地址'))
    return
  }
  if (!endpoints.some((endpoint) => endpoint.protocols.length)) {
    set(error, L('Enable at least one protocol', '请至少启用一种协议'))
    return
  }
  // Keep description/pricing on models that survive the edit. The optional
  // `| context | output` columns override what discovery cached, and omitting
  // them clears a previous override.
  const known = new Map((cfg?.models ?? []).map((model) => [model.id, model]))
  const models = parseModelLines(read(providerEditModels)).map(({ id, contextWindow, maxOutput }) => {
    const entry = { ...(known.get(id) ?? { id }), id }
    if (contextWindow) entry.contextWindow = contextWindow
    else delete entry.contextWindow
    if (maxOutput) entry.maxOutput = maxOutput
    else delete entry.maxOutput
    return entry
  })
  const displayName = read(providerEditDisplayName).trim()
  const protocols = [...new Set(endpoints.flatMap((endpoint) => endpoint.protocols))]
  set(error, '')
  set(message, '')
  const saved = await saveConfig((next) => {
    const provider = next.providers.find((item) => item.name === name)
    if (!provider) return
    provider.baseUrl = endpoints[0].baseUrl
    provider.endpoints = endpoints
    provider.protocols = protocols
    provider.models = models
    if (displayName) provider.displayName = displayName
    else delete provider.displayName
  })
  if (saved) {
    set(providerEditFor, '')
    set(message, L(`Updated provider ${name}`, `已更新服务商 ${name}`))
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
    if (!provider) return null
    return { provider: provider.name, model: text.slice(slash + 1), entry: selector, duplicate: false }
  }
  const owner = list.find((provider) => !disabled.has(provider.name) && (provider.models ?? []).includes(text))
  if (owner) return { provider: owner.name, model: text, entry: selector, duplicate: false }
  const named = byName.get(text)
  if (named) return { provider: named.name, model: fallbackModel, entry: selector, duplicate: false }
  return null
}

function previewChain(
  primaryModel: string,
  rows: ChainRow[],
  list: ProviderView[],
  aliasMap: Record<string, string>,
  disabled: Set<string>
): ChainPreview {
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
    seen.add(`${primary.provider}/${primary.model}`)
    targets.push(primary)
    if (disabled.has(primary.provider)) {
      warnings.push({ entry: primaryModel, message: L(`${primary.provider} is disabled; requests will not reach it.`, `${primary.provider} 已禁用，请求不会发往它。`) })
    }
  }

  for (const row of rows) {
    const model = row.model.trim()
    const entry = row.provider === ANY_PROVIDER ? model : model ? `${row.provider}/${model}` : row.provider
    if (!entry) {
      warnings.push({ entry: '(empty)', message: tr("An empty target is skipped.") })
      continue
    }
    if (row.provider !== ANY_PROVIDER) {
      const provider = byName.get(row.provider)
      if (!provider) {
        warnings.push({ entry, message: L(`Provider "${row.provider}" is not configured; this target is skipped.`, `服务商“${row.provider}”未配置，将跳过此目标。`) })
      } else {
        if (disabled.has(row.provider)) {
          warnings.push({ entry, message: L(`${provider.displayName || provider.name} is disabled.`, `${provider.displayName || provider.name} 已禁用。`) })
        }
        if (model && !(provider.models ?? []).includes(model)) {
          warnings.push({
            entry,
            message: L(`"${model}" is not in ${provider.displayName || provider.name}'s model list. It will still be sent.`, `“${model}”不在 ${provider.displayName || provider.name} 的模型列表中，但仍会发送。`)
          })
        }
      }
    } else {
      const slash = model.indexOf('/')
      if (slash > 0) {
        if (!byName.has(model.slice(0, slash))) {
          warnings.push({
            entry,
            message: L(`Provider "${model.slice(0, slash)}" is not configured; this target is skipped.`, `服务商“${model.slice(0, slash)}”未配置，将跳过此目标。`)
          })
        }
      } else if (!aliasMap[model] && !list.some((provider) => !disabled.has(provider.name) && (provider.models ?? []).includes(model))) {
        warnings.push({ entry, message: L(`No provider lists "${model}"; this target is skipped.`, `没有服务商提供“${model}”，将跳过此目标。`) })
      }
    }

    const target =
      row.provider !== ANY_PROVIDER && !model
        ? byName.get(row.provider)
          ? { provider: row.provider, model: bare, entry, duplicate: false }
          : null
        : resolveChainTarget(entry, bare, list, aliasMap, disabled)
    if (!target) {
      warnings.push({ entry, message: tr("No provider could be resolved for this entry.") })
      continue
    }
    if (!target.model) {
      warnings.push({ entry, message: tr("This target has no model and no earlier target to reuse; it is skipped.") })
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
  return rows
    .filter((row) => row.provider !== ANY_PROVIDER && row.provider && !row.model.trim())
    .map((row) => L(`${row.provider}/ has no model; choose one or remove the target.`, `${row.provider}/ 没有指定模型，请选择一个模型或移除这个目标。`))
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
  const labels = (route.targets ?? [])
    .map((target) => (target.provider ? `${target.provider}/${target.model || '…'}` : target.model))
    .filter(Boolean)
  // Keep the list-row summary short so the row actions (edit/delete) stay visible.
  const MAX_SHOWN = 2
  if (labels.length <= MAX_SHOWN) return labels.join(' → ')
  const rest = labels.length - MAX_SHOWN
  return L(`${labels.slice(0, MAX_SHOWN).join(' → ')} → +${rest} more`, `${labels.slice(0, MAX_SHOWN).join(' → ')} → 另外 ${rest} 个`)
}

async function saveRoute() {
  const name = read(routeName).trim()
  if (!name) {
    set(error, L('Route needs a name', '路由需要填写名称'))
    return
  }
  const rows = read(routeTargets)
  if (routeTargetWarnings(rows).length) {
    set(error, routeTargetWarnings(rows).join(' ') || L('Choose a model for every target', '请为每个目标选择模型'))
    return
  }
  const targets = routeTargetsFromRows(rows)
  if (!targets.length) {
    set(error, L('Add at least one provider/model target', '请至少添加一个 provider/model 目标'))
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
    set(message, L(`Saved route ${name}`, `已保存路由 ${name}`))
  }
}

function startEditRoute(route: ModelRoute) {
  set(routeEditName, route.name)
  set(routeName, route.name)
  set(routeTargets, routeTargetsToRows(route.targets))
  set(routeFetchedModels, [])
  set(routeTargetFilter, '')
  set(routeFastest, route.strategy !== 'ordered')
  set(routeRetries, String(route.retries ?? 2))
  set(routeVpn, route.vpn ?? '')
  set(routeOpen, true)
}

function resetRouteForm() {
  set(routeOpen, false)
  set(routeName, '')
  set(routeTargets, [])
  set(routeFetchedModels, [])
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
  set(message, L(`Deleted route ${name}`, `已删除路由 ${name}`))
}

async function addPolicy() {
  const name = read(policyName).trim()
  const matchAll = read(policyMatchAll)
  const field = read(policyField).trim()
  const value = read(policyValue)
  if (!matchAll && (!field || !value)) {
    set(error, L('Policy needs a condition field and a value (or enable "Match all requests")', '策略需要填写条件字段和值（或启用“匹配所有请求”）'))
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
        set(error, L(`Rewrite ${index + 1} needs a path`, `第 ${index + 1} 条改写需要填写路径`))
        return
      }
      continue
    }
    const needsValue = operation !== 'delete'
    if (needsValue && !draft.value.trim()) {
      set(error, L(`Rewrite ${index + 1} needs a value`, `第 ${index + 1} 条改写需要填写值`))
      return
    }
    const rewrite: PolicyRewrite = { key, operation: operation as PolicyRewrite['operation'] }
    if (needsValue) rewrite.value = parseMaybe(draft.value)
    if (operation === 'array-replace') {
      if (!draft.match.trim()) {
        set(error, L(`Rewrite ${index + 1} needs a match value`, `第 ${index + 1} 条改写需要填写匹配值`))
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
  if (saved) resetPolicyForm()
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
async function toggleAgent(route: AgentRoute, enabled: boolean) {
  await saveConfig((next) => {
    const index = next.agentProfiles.findIndex((profile) => profile.agent === route.agent)
    if (index >= 0) {
      next.agentProfiles[index].enabled = enabled
      next.agentProfiles[index].name = next.agentProfiles[index].name || route.name
      return
    }
    next.agentProfiles.push({ agent: route.agent, name: route.name, model: '', enabled })
  })
}

// ---------------------------------------------------------------------------
// Gateway client keys
// ---------------------------------------------------------------------------
async function createClientKey() {
  const name = read(clientKeyName).trim()
  const expires = read(clientKeyExpires).trim()
  const limitsText = read(clientKeyLimits).trim()
  set(error, '')
  set(message, '')
  set(createdKey, '')
  try {
    const result = await plugin.request('router.clientKeys.create', {
      ...(name ? { name } : {}),
      ...(expires ? { expiresAt: expires } : {}),
      ...(limitsText ? { limits: parseMaybe(limitsText) as Record<string, unknown> } : {})
    })
    set(createdKey, result.key)
    set(message, L(`Created gateway key ${result.id}. Copy it now — Orca stores only the secret.`, `已创建网关密钥 ${result.id}。请立即复制，之后 Orca 只以密钥形式保存它。`))
    set(clientKeyName, '')
    set(clientKeyExpires, '')
    set(clientKeyLimits, '')
    set(clientKeyOpen, false)
    await refresh()
  } catch (cause) {
    set(error, L(`Create key failed: ${(cause as Error).message}`, `创建密钥失败：${trErr((cause as Error).message)}`))
  }
}

async function revokeClientKey(id: string) {
  set(createdKey, '')
  try {
    await plugin.request('router.clientKeys.revoke', { id })
    set(message, L(`Revoked gateway key ${id}`, `已吊销网关密钥 ${id}`))
    await refresh()
  } catch (cause) {
    set(error, L(`Revoke failed: ${(cause as Error).message}`, `吊销失败：${trErr((cause as Error).message)}`))
  }
}

async function clearLogs() {
  set(error, '')
  set(message, '')
  try {
    await plugin.request('router.clearLogs', {})
    set(logs, [])
    set(pendingLogs, [])
    set(logExpanded, '')
    set(message, L('Request log cleared.', '请求日志已清空。'))
  } catch (cause) {
    set(error, L(`Clear failed: ${(cause as Error).message}`, `清空失败：${trErr((cause as Error).message)}`))
  }
}

// ---------------------------------------------------------------------------
// Import and export
// ---------------------------------------------------------------------------
async function exportConfig() {
  set(error, '')
  set(message, '')
  try {
    const result = await plugin.request('router.config.export', {})
    set(message, L(`Config exported to ${result.file} (${result.json.length} bytes).`, `配置已导出到 ${result.file}（${result.json.length} 字节）。`))
  } catch (cause) {
    set(error, L(`Export failed: ${(cause as Error).message}`, `导出失败：${trErr((cause as Error).message)}`))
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
  set(error, '')
  set(message, '')
  try {
    const result = await plugin.request('router.config.importLocal', { source, merge: read(importMerge) })
    const sourceLabel = source === 'both' ? L('both Claude Code Router and OmniRoute', 'Claude Code Router 和 OmniRoute') : source === 'ccr' ? 'Claude Code Router' : 'OmniRoute'
    set(message, L(`Imported from ${sourceLabel}: ${result.providers} providers, ${result.aliases} aliases${result.merged ? ' (merged)' : ''}`, `已从 ${sourceLabel} 导入：${result.providers} 个服务商、${result.aliases} 个别名${result.merged ? '（已合并）' : ''}`))
    await refresh()
    await checkLocalRouters()
  } catch (cause) {
    set(error, L(`Import failed: ${(cause as Error).message}`, `导入失败：${trErr((cause as Error).message)}`))
  }
}

async function importPath() {
  const path = read(importPathText).trim()
  if (!path) {
    set(error, L('Enter a file path to import', '请输入要导入的文件路径'))
    return
  }
  set(error, '')
  set(message, '')
  try {
    const result = await plugin.request('router.config.import', { path, merge: read(importMerge) })
    set(message, L(`Imported ${result.importedFrom} config: ${result.providers} providers, ${result.aliases} aliases${result.merged ? ' (merged)' : ''}`, `已导入 ${result.importedFrom} 配置：${result.providers} 个服务商、${result.aliases} 个别名${result.merged ? '（已合并）' : ''}`))
    set(importPathText, '')
    await refresh()
  } catch (cause) {
    set(error, L(`Import failed: ${(cause as Error).message}`, `导入失败：${trErr((cause as Error).message)}`))
  }
}

async function importJson() {
  const json = read(importJsonText).trim()
  if (!json) {
    set(error, L('Paste a config JSON to import', '请先粘贴要导入的配置 JSON'))
    return
  }
  set(error, '')
  set(message, '')
  try {
    const result = await plugin.request('router.config.import', { json, merge: read(importMerge) })
    set(message, L(`Imported ${result.importedFrom} config: ${result.providers} providers, ${result.aliases} aliases${result.merged ? ' (merged)' : ''}`, `已导入 ${result.importedFrom} 配置：${result.providers} 个服务商、${result.aliases} 个别名${result.merged ? '（已合并）' : ''}`))
    set(importJsonText, '')
    await refresh()
  } catch (cause) {
    set(error, L(`Import failed: ${(cause as Error).message}`, `导入失败：${trErr((cause as Error).message)}`))
  }
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
function conditionSummary(policy: RequestPolicy) {
  const condition = policy.condition
  if (!condition) return tr("Always matches")
  return `${condition.source.replace('request.', '')} · ${condition.field} ${condition.operator.replace(/-/g, ' ')} ${condition.value}`
}

function rewriteSummary(policy: RequestPolicy) {
  const rewrites = policy.rewrites ?? []
  if (!rewrites.length) return tr("Pass through")
  return rewrites
    .map((rewrite) => {
      const operation = rewrite.operation ?? 'set'
      const value =
        rewrite.value === undefined ? '(empty)' : typeof rewrite.value === 'string' ? rewrite.value : JSON.stringify(rewrite.value)
      if (operation === 'delete') return L(`${rewrite.key} → delete`, `${rewrite.key} → 删除`)
      if (operation === 'set') return `${rewrite.key} = ${value}`
      if (operation === 'array-replace') {
        const match =
          rewrite.match === undefined ? '(any)' : typeof rewrite.match === 'string' ? rewrite.match : JSON.stringify(rewrite.match)
        return L(`${rewrite.key}: replace ${match} → ${value}`, `${rewrite.key}：替换 ${match} → ${value}`)
      }
      return `${rewrite.key}: ${operation} ${value}`
    })
    .join(', ')
}

function fallbackSummary(policy: RequestPolicy) {
  const fallback = policy.fallback
  if (!fallback || fallback.mode === 'off') return tr("No fallback")
  if (fallback.mode === 'retry') return tr("Retries the same target")
  return (fallback.models ?? []).join(' → ') || tr("no fallback set")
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
  const lines: string[] = []
  if (usage) {
    const images = usage.images.day ? L(` · ${formatNumber(usage.images.day)} img`, ` · ${formatNumber(usage.images.day)} 张图片`) : ''
    lines.push(L(`24h: ${formatNumber(usage.requests.day)} req · ${formatNumber(usage.tokens.day)} tok${images}`, `24 小时：${formatNumber(usage.requests.day)} 次请求 · ${formatNumber(usage.tokens.day)} Token${images}`))
  }
  const meters = (quota?.meters ?? [])
    .map((meter) => ({ meter, progress: providerMeterProgress(meter) }))
    .filter((entry) => entry.progress)
    .sort((a, b) => (b.progress!.used / b.progress!.limit) - (a.progress!.used / a.progress!.limit))
  for (const { meter, progress } of meters) {
    if (!progress) continue
    const label = meter.label ?? meter.id ?? 'Quota'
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
  const runRefresh = async () => {
    if (refreshInFlight) return
    refreshInFlight = true
    try { await refresh() } finally { refreshInFlight = false }
  }
  const poll = setInterval(() => void runRefresh(), 5000)
  ctx.subscriptions.push({ dispose: () => clearInterval(poll) })
  ctx.subscriptions.push({
    dispose: () => {
      for (const timer of webchatPollTimers.values()) clearTimeout(timer)
      webchatPollTimers.clear()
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

// A quiet naming control: shows the value that will actually be saved, with an
// edit icon that reveals an input. Used for the optional provider name and key
// secret name, which default from the preset or provider name.
function InlineNameField({
  label,
  value,
  placeholder,
  editing,
  onEdit,
  onChange
}: {
  label: string
  value: string
  placeholder: string
  editing: boolean
  onEdit: () => void
  onChange: (value: string) => void
}) {
  if (editing) {
    return <Input label={label} placeholder={placeholder} value={value} onChange={onChange} />
  }
  return (
    <Row justify="between" align="center" gap="sm">
      <Text size="sm" muted truncate>
        {label}: {value}
      </Text>
      <IconButton size="xs" icon="edit" label={L(`Edit ${label.toLowerCase()}`, `编辑${label}`)} tooltip={L(`Edit ${label.toLowerCase()}`, `编辑${label}`)} onPress={onEdit} />
    </Row>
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
  const names = draftKeyNames(drafts, taken)
  return (
    <>
      {drafts.map((draft, index) => (
        <Box key={index} background="muted" radius="md" padding="sm">
          <Stack gap="sm">
            <Input
              label={tr("API key")}
              type="password"
              placeholder="sk-..."
              value={draft.value}
              onChange={(value) => onChange(index, { value })}
            />
            <Row justify="between" align="center" gap="sm" wrap>
              <Text muted size="xs" truncate>{tr("Saved as: ")}{names[index]}
              </Text>
              <Row gap="xs" align="center">
                <Button size="xs" variant="ghost" onPress={() => onChange(index, { open: !draft.open })}>
                  {draft.open ? tr("Hide options") : tr("Options")}
                </Button>
                {drafts.length > 1 ? (
                  <IconButton
                    size="xs"
                    icon="delete"
                    label={L(`Remove key ${index + 1}`, `移除第 ${index + 1} 个密钥`)}
                    tooltip={tr("Remove this key")}
                    onPress={() => onRemove(index)}
                  />
                ) : null}
              </Row>
            </Row>
            {draft.open ? (
              <Stack gap="sm">
                <Input
                  label={tr("Key name")}
                  placeholder={names[index]}
                  value={draft.name}
                  onChange={(value) => onChange(index, { name: value })}
                />
                <Input
                  label={tr("Priority")}
                  placeholder="0"
                  value={draft.priority}
                  onChange={(value) => onChange(index, { priority: value })}
                />
                <Input
                  label={tr("Weight")}
                  placeholder="1"
                  value={draft.weight}
                  onChange={(value) => onChange(index, { weight: value })}
                />
                <Input
                  label={tr("Limits JSON")}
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

// The fetched-model checklist: saved models start checked, new ones start
// unchecked, and the filter narrows a long list. Selected rows sort to the
// top so what is kept stays easy to scan. The bulk toggle acts on all
// rows, or only the rows currently shown when a filter is active.
function ModelPicker({
  token,
  saving = false,
  saveLabel = 'Add',
  onSave,
  onCancel
}: {
  token: string
  saving?: boolean
  saveLabel?: string
  onSave: () => void
  onCancel: () => void
}) {
  if (read(modelPickerFor) !== token) return null
  const choices = read(modelPickerChoices)
  const filter = read(modelPickerFilter)
  const needle = filter.trim().toLowerCase()
  const shown = (needle ? choices.filter((choice) => matchesFilter(choice.id, filter)) : choices).slice().sort(
    (a, b) => Number(b.checked) - Number(a.checked)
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
      ? L('Deselect shown', '取消选择显示的项')
      : L('Select shown', '选择显示的项')
    : allShownChecked
      ? L('Deselect all', '全部取消')
      : L('Select all', '全选')
  const actionLabel =
    added && !removed
      ? L(`${saveLabel} ${added} model${added === 1 ? '' : 's'}`, `${saveLabel} ${added} 个模型`)
      : removed && !added
        ? L(`Remove ${removed} model${removed === 1 ? '' : 's'}`, `移除 ${removed} 个模型`)
        : L('Apply changes', '应用修改')
  return (
    <Box background="muted" radius="md" padding="sm">
      <Stack gap="sm">
        <Row justify="between" align="center" gap="sm">
          <Text size="sm" weight="semibold">{tr("Select models")}</Text>
          <IconButton size="xs" icon="close" label={tr("Close model picker")} tooltip={tr("Close")} onPress={onCancel} />
        </Row>
        <Input
          label={tr("Filter models")}
          labelHidden
          type="search"
          placeholder={tr("Filter models by name")}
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
          {choices.length ? (
            <>
              {selected}{tr(" of ")}{choices.length}{tr(" selected")}{added ? L(` · ${added} new`, ` · 新增 ${added} 个`) : ''}
              {removed ? L(` · ${removed} will be removed`, ` · 将移除 ${removed} 个`) : ''}
              {needle ? L(` · showing ${shown.length}`, ` · 显示 ${shown.length} 个`) : ''}
            </>
          ) : (
            tr("The endpoint did not return any models.")
          )}
        </Text>
        {shown.length ? (
          <Box maxHeight={240} scroll="y">
            <Stack gap="xs">
              {shown.map((choice) => (
                <Checkbox
                  key={choice.id}
                  label={choice.id}
                  checked={choice.checked}
                  onChange={(checked) => toggleModelChoice(choice.id, checked)}
                />
              ))}
            </Stack>
          </Box>
        ) : (
          <Text muted size="xs">
            {needle ? tr("No models match the filter.") : tr("The endpoint did not return any models.")}
          </Text>
        )}
        <Row gap="xs" wrap>
          <Button
            size="xs"
            variant="solid"
            tone="accent"
            disabled={saving || (!added && !removed)}
            onPress={onSave}
          >
            {saving ? tr("Saving…") : actionLabel}
          </Button>
          <Button size="xs" variant="ghost" onPress={onCancel}>{tr("Cancel")}</Button>
        </Row>
      </Stack>
    </Box>
  )
}

// Cross-provider model search. One provider-grouped, searchable checkbox list
// for every model the configured endpoints returned; saving writes the selection
// into each provider's model list.
function GlobalModelPicker() {
  if (!read(globalModelsOpen)) return null
  const choices = read(globalModelChoices)
  const filter = read(globalModelFilter)
  const saving = read(globalModelsSaving)
  const errors = read(globalModelErrors)
  const needle = filter.trim().toLowerCase()
  const shown = needle
    ? choices.filter((choice) => matchesFilter(`${choice.provider}/${choice.id}`, filter))
    : choices
  const providerNames = [...new Set(shown.map((choice) => choice.provider))]
  const shownKeys = shown.map((choice) => `${choice.provider}\u0000${choice.id}`)
  const allKeys = choices.map((choice) => `${choice.provider}\u0000${choice.id}`)
  const selected = choices.filter((choice) => choice.checked).length
  const added = choices.filter((choice) => choice.checked && !choice.existing).length
  const removed = choices.filter((choice) => !choice.checked && choice.existing).length
  const allShownChecked = shown.length > 0 && shown.every((choice) => choice.checked)
  const bulkLabel = needle
    ? allShownChecked
      ? L('Deselect shown', '取消选择显示的项')
      : L('Select shown', '选择显示的项')
    : allShownChecked
      ? L('Deselect all', '全部取消')
      : L('Select all', '全选')
  const actionLabel =
    added && !removed
      ? L(`Make ${added} model${added === 1 ? '' : 's'} available`, `启用 ${added} 个模型`)
      : removed && !added
        ? L(`Remove ${removed} model${removed === 1 ? '' : 's'}`, `移除 ${removed} 个模型`)
        : L('Apply changes', '应用修改')
  return (
    <Box background="muted" radius="md" padding="sm">
      <Stack gap="sm">
        <Row justify="between" align="center" gap="sm">
          <Text size="sm" weight="semibold">{tr("Search all providers")}</Text>
          <Row gap="xs" align="center">
            <Button
              size="xs"
              variant="ghost"
              disabled={!shown.length}
              onPress={() => setGlobalModelChoices(needle ? shownKeys : allKeys, !allShownChecked)}
            >
              {bulkLabel}
            </Button>
            <IconButton
              size="xs"
              icon="close"
              label={tr("Close model search")}
              tooltip={tr("Close")}
              onPress={closeGlobalModels}
            />
          </Row>
        </Row>
        <Input
          label={tr("Search models")}
          labelHidden
          type="search"
          placeholder={tr("Filter by provider or model")}
          value={filter}
          onChange={(value) => set(globalModelFilter, value)}
        />
        <Text muted size="xs">
          {choices.length
            ? L(`${selected} of ${choices.length} selected${added ? ` · ${added} new` : ''}${
                removed ? ` · ${removed} will be removed` : ''
              }${needle ? ` · showing ${shown.length}` : ''}`, `已选 ${selected} / ${choices.length}${added ? ` · 新增 ${added} 个` : ''}${ removed ? ` · 将移除 ${removed} 个` : '' }${needle ? ` · 显示 ${shown.length} 个` : ''}`)
            : tr("No provider returned any models.")}
        </Text>
        {shown.length ? (
          <Box maxHeight={280} scroll="y">
            <Stack gap="sm">
              {providerNames.map((name) => (
                <Stack key={name} gap="xs">
                  <Text size="xs" weight="semibold">
                    {name}
                  </Text>
                  {shown
                    .filter((choice) => choice.provider === name)
                    .map((choice) => (
                      <Checkbox
                        key={`${choice.provider}/${choice.id}`}
                        label={choice.id}
                        checked={choice.checked}
                        onChange={(checked) => toggleGlobalModel(choice.provider, choice.id, checked)}
                      />
                    ))}
                </Stack>
              ))}
            </Stack>
          </Box>
        ) : (
          <Text muted size="xs">
            {needle ? tr("No models match the search.") : tr("No provider returned any models.")}
          </Text>
        )}
        {errors.length ? (
          <Callout tone="warning">
            <Text size="xs">{tr("Couldn't reach ")}{errors.map((entry) => entry.provider).join(', ')}{tr(". Their saved models are unchanged.")}</Text>
          </Callout>
        ) : null}
        <Row gap="xs" wrap>
          <Button
            size="xs"
            variant="solid"
            tone="accent"
            disabled={saving || (!added && !removed)}
            onPress={() => void saveGlobalModels()}
          >
            {saving ? tr("Saving...") : actionLabel}
          </Button>
          <Button size="xs" variant="ghost" onPress={closeGlobalModels}>{tr("Cancel")}</Button>
        </Row>
      </Stack>
    </Box>
  )
}

// A danger confirmation shown inline in place of the action it guards. Orca has
// no dialog primitive, so destructive deletes expand a Callout here instead.
function ConfirmDelete({
  message,
  confirmLabel = 'Delete',
  onConfirm,
  onCancel
}: {
  message: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <Callout tone="danger">
      <Stack gap="sm">
        <Text size="sm">{message}</Text>
        <Row gap="xs" wrap>
          <Button size="xs" variant="solid" tone="danger" icon="delete" onPress={onConfirm}>
            {confirmLabel}
          </Button>
          <Button size="xs" variant="ghost" onPress={onCancel}>{tr("Cancel")}</Button>
        </Row>
      </Stack>
    </Callout>
  )
}

// The primary "add" affordance for a tab: one full-width action pinned to the
// top that expands its form in a muted card. It stays a single line, so the old
// title-plus-subtitle pair is gone.
function AddSection({
  label,
  open,
  onOpenChange,
  extra,
  showToggle = true,
  children
}: WithChildren & {
  label: string
  open: boolean
  onOpenChange: (open: boolean) => void
  extra?: WithChildren['children']
  /** Hide the built-in Add/Cancel toggle when the caller draws its own actions. */
  showToggle?: boolean
}) {
  return (
    <Stack gap="sm" align="stretch">
      {showToggle || extra ? (
        <Row gap="xs" wrap align="center">
          {showToggle ? (
            <Button
              variant={open ? 'ghost' : 'solid'}
              tone={open ? undefined : 'accent'}
              icon={open ? 'close' : 'add'}
              onPress={() => onOpenChange(!open)}
            >
              {open ? tr("Cancel") : label}
            </Button>
          ) : null}
          {extra}
        </Row>
      ) : null}
      {open ? (
        <Box background="muted" radius="md" padding="sm">
          {children}
        </Box>
      ) : null}
    </Stack>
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
        label={open ? tr("Collapse details") : tr("Expand details")}
        tooltip={open ? tr("Collapse") : tr("Expand")}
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

function logStatusLabel(entry: LogEntry) {
  if (entry.status < 400) return tr("Success")
  if (entry.errorCode) return entry.errorCode.replaceAll('_', ' ')
  return `HTTP ${entry.status}`
}

function logSearchText(entry: LogEntry) {
  return [
    entry.route, entry.requestModel, entry.resolvedModel, entry.model,
    entry.resolvedProvider, entry.upstream, entry.credential,
    entry.protocol, entry.errorCode, entry.error, entry.policyId,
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
    L(`# Orca LLM Router Usage Export (${win}) - ${new Date().toISOString()}`, `# Orca LLM Router 用量导出（${win}）- ${new Date().toISOString()}`),
    L(`# Spend: ${formatUsd(metric.cost)} | Tokens: ${metric.totalTokens} | Requests: ${metric.requests} | Cache Saved: ${formatUsd(metric.cacheSavedCost ?? 0)}`, `# 支出：${formatUsd(metric.cost)} | Token：${metric.totalTokens} | 请求数：${metric.requests} | 缓存节省：${formatUsd(metric.cacheSavedCost ?? 0)}`),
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
  const metric = read(usage)
  if (!metric) return
  const win = currentUsageWindow()
  const summary = [
    L(`Orca LLM Router Usage (${win}):`, `Orca LLM Router 用量（${win}）：`),
    L(`• Spend: ${formatUsd(metric.cost)}${metric.unpricedRequests ? ` (${metric.unpricedRequests} unpriced reqs)` : ''}`, `• 支出：${formatUsd(metric.cost)}${metric.unpricedRequests ? `（${metric.unpricedRequests} 个请求未定价）` : ''}`),
    L(`• Tokens: ${formatNumber(metric.totalTokens)} (${formatNumber(metric.inputTokens)} in · ${formatNumber(metric.outputTokens)} out · ${formatNumber(metric.cachedTokens ?? 0)} cached)`, `• Token：${formatNumber(metric.totalTokens)}（输入 ${formatNumber(metric.inputTokens)} · 输出 ${formatNumber(metric.outputTokens)} · 缓存 ${formatNumber(metric.cachedTokens ?? 0)}）`),
    L(`• Requests: ${formatNumber(metric.requests)} (${(metric.successRate * 100).toFixed(1)}% success, avg ${formatLatency(metric.avgLatencyMs)})`, `• 请求数：${formatNumber(metric.requests)}（成功率 ${(metric.successRate * 100).toFixed(1)}%，平均 ${formatLatency(metric.avgLatencyMs)}）`),
    (metric.cacheSavedCost ?? 0) > 0 ? L(`• Cache Savings: ${formatUsd(metric.cacheSavedCost ?? 0)} (${formatNumber(metric.cacheHits ?? 0)} hits, ${formatNumber(metric.cacheSavedTokens ?? 0)} tokens)`, `• 缓存节省：${formatUsd(metric.cacheSavedCost ?? 0)}（命中 ${formatNumber(metric.cacheHits ?? 0)} 次，${formatNumber(metric.cacheSavedTokens ?? 0)} Token）`) : '',
    (metric.compressionSavedChars ?? 0) > 0 ? L(`• Compression Savings: ${formatNumber(metric.compressionSavedChars ?? 0)} chars`, `• 压缩节省：${formatNumber(metric.compressionSavedChars ?? 0)} 字符`) : ''
  ].filter(Boolean).join('\n')
  try {
    await copyText(summary)
    set(message, L('Copied usage summary to clipboard.', '已把用量摘要复制到剪贴板。'))
  } catch (cause) {
    set(error, L(`Copy summary failed: ${(cause as Error).message}`, `复制摘要失败：${trErr((cause as Error).message)}`))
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
  const parts = tokenParts(entry)
  const summary = [
    { label: tr("Time"), value: formatLogTimestamp(entry.at) },
    { label: tr("Requested"), value: entry.requestModel ?? entry.model ?? '—' },
    { label: tr("Route"), value: entry.route ?? '—' },
    ...(entry.vpn ? [{ label: 'VPN', value: entry.vpn }] : []),
    { label: tr("Selected target"), value: logTarget(entry) },
    { label: tr("Credential"), value: entry.credential ?? '—' },
    { label: tr("Protocol"), value: `${entry.protocol}${entry.stream ? ' · stream' : ''}` },
    ...(entry.policyId ? [{ label: tr("Policy"), value: entry.policyId }] : []),
    { label: tr("Status"), value: `${entry.status} · ${logStatusLabel(entry)}` },
    ...(entry.failedOver ? [{ label: tr("Recovered"), value: L('a target failed before this response', '在此响应之前有目标失败'), tone: 'warning' as Tone }] : []),
    { label: tr("Latency"), value: formatLatency(entry.latencyMs) },
    { label: tr("Tokens"), value: parts
      ? L(`${formatNumber(parts.input)} in · ${formatNumber(parts.output)} out${parts.cache ? ` · ${formatNumber(parts.cache)} cached` : ''}`, `输入 ${formatNumber(parts.input)} · 输出 ${formatNumber(parts.output)}${parts.cache ? ` · 缓存 ${formatNumber(parts.cache)}` : ''}`)
      : '—' },
    ...(entry.cost != null ? [{ label: tr("Cost"), value: formatUsd(entry.cost) }] : []),
    ...(entry.bytes != null ? [{ label: tr("Upstream bytes"), value: formatNumber(entry.bytes) }] : []),
    ...(entry.cache ? [{ label: tr("Cache"), value: entry.cache }] : []),
    ...(entry.compression ? [{ label: tr("Compression"), value: L(`${entry.compression.mode} · saved ${entry.compression.saved} chars`, `${entry.compression.mode} · 节省 ${entry.compression.saved} 字符`) }] : []),
    ...(entry.relay ? [{ label: tr("Context relay"), value: L(`${entry.relay.relayed} digests · saved ${entry.relay.before - entry.relay.after} chars`, `${entry.relay.relayed} 条摘要 · 节省 ${entry.relay.before - entry.relay.after} 字符`) }] : []),
    ...(entry.delaysMs?.length ? [{ label: tr("Retry delays"), value: `${entry.delaysMs.join(', ')} ms` }] : [])
  ]
  return (
    <Stack gap="xs">
      <KeyValue items={summary} />
      {entry.attempts.length ? (
        <Stack gap="xs">
          <Text muted size="xs" weight="semibold">{tr("Failover trail")}</Text>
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
  const rowKey = `${entry.at}-${entry.credential ?? ''}-${entry.resolvedModel ?? entry.model ?? ''}`
  const expanded = !compact && read(logExpanded) === rowKey
  const target = logTarget(entry)
  const parts = tokenParts(entry)
  const failoverCount = entry.failures?.length ?? Math.max(0, entry.attempts.length - 1)
  const meta = [
    entry.credential ?? L('no key', '无密钥'),
    parts ? L(`${tokenCount(entry)} tok${parts.output ? ` (${formatNumber(parts.output)} out)` : ''}`, `${tokenCount(entry)} Token${parts.output ? `（输出 ${formatNumber(parts.output)}）` : ''}`) : null,
    entry.cost != null ? formatUsd(entry.cost) : null
  ].filter(Boolean).join(' · ')
  return (
    <Box background="muted" radius="md" padding="xs">
      <Row gap="xs" align="center">
        <Box width={52} shrink={false}>
          <Stack gap="xs" align="center">
            <Text muted size="xs" truncate><RelativeTime at={entry.at} format="duration" /></Text>
            <Text muted size="xs">{tr("ago")}</Text>
          </Stack>
        </Box>
        <Box width={84} shrink={false}>
          <Stack gap="xs" align="center">
            <Badge tone={logStatusTone(entry)}>{String(entry.status)}</Badge>
            {entry.failedOver ? (
              <Row gap="xs" align="center">
                <Text size="xs" weight="semibold" tone="warning">{failoverCount}</Text>
                <Text size="xs" muted>{tr("failovers")}</Text>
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
            label={expanded ? tr("Collapse request details") : tr("Expand request details")}
            tooltip={expanded ? tr("Collapse") : tr("Details")}
            onPress={() => set(logExpanded, expanded ? '' : rowKey)}
          />
        )}
      </Row>
      {!compact && (entry.cache || entry.compression || entry.relay) ? (
        <Row gap="xs" wrap>
          {entry.cache ? (
            <Badge tone={entry.cache === 'hit' || entry.cache === 'semantic-hit' ? 'success' : 'neutral'}>{entry.cache}</Badge>
          ) : null}
          {entry.compression ? <Badge tone="neutral">{L(`compressed ${entry.compression.saved} chars`, `已压缩 ${entry.compression.saved} 字符`)}</Badge> : null}
          {entry.relay ? <Badge tone="neutral">{L(`relay ${entry.relay.relayed} digests`, `接力 ${entry.relay.relayed} 条摘要`)}</Badge> : null}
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

function logSummary(entries: LogEntry[]) {
  if (!entries.length) return ''
  const errors = entries.filter((entry) => entry.status >= 400).length
  const latency = entries.map((entry) => entry.latencyMs).filter((value): value is number => value != null)
  const avg = latency.length ? latency.reduce((sum, value) => sum + value, 0) / latency.length : null
  const tokens = entries.reduce((sum, entry) => sum + (entry.tokens?.input ?? 0) + (entry.tokens?.output ?? 0), 0)
  const parts = [`${entries.length} requests`, `${errors} errors`, formatLatency(avg), `${formatNumber(tokens)} tokens`]
  return parts.join(' · ')
}

function Navigation() {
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
            {section.label}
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
  const isRunning = read(running)
  const providerCount = read(providers).length
  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="sm" wrap>
        <Heading>Orca LLM Router</Heading>
        <Row gap="xs" align="center">
          <Button
            size="xs"
            variant="ghost"
            onPress={() => set(uiLang, read(uiLang) === 'zh' ? 'en' : 'zh')}
          >
            {read(uiLang) === 'zh' ? 'EN' : '中文'}
          </Button>
          <IconButton
            icon={isRunning ? 'stop' : 'play'}
            label={isRunning ? tr("Stop gateway") : tr("Start gateway")}
            tooltip={isRunning ? tr("Stop gateway") : tr("Start gateway")}
            variant={isRunning ? 'outline' : 'solid'}
            tone={isRunning ? undefined : 'accent'}
            onPress={() => void mutate(isRunning ? 'router.stop' : 'router.start')}
          />
          <IconButton
            icon="zap"
            label={tr("Restart gateway")}
            tooltip={tr("Restart gateway")}
            onPress={() => void mutate('router.restart')}
          />
          <IconButton
            icon="activity"
            label={tr("Test providers")}
            tooltip={providerCount ? tr("Test every provider") : tr("Add a provider first")}
            disabled={!providerCount}
            onPress={() => void testProviders()}
          />
          <IconButton icon="refresh" label={tr("Refresh status")} tooltip={tr("Refresh status")} onPress={() => void refresh()} />
        </Row>
      </Row>
      <Row gap="xs" align="center" wrap>
        <Badge tone={isRunning ? 'success' : 'warning'}>{isRunning ? tr("Running") : tr("Stopped")}</Badge>
        <Text muted size="xs" truncate>
          {isRunning ? `${read(host)}:${read(port)}` : tr("Gateway is not listening")}
        </Text>
      </Row>

      {read(message) ? (
        <Callout tone="success" title={tr("Done")} icon="check">
          <Text size="sm">{read(message)}</Text>
        </Callout>
      ) : null}
      {read(error) ? (
        <Callout tone="danger" title={tr("Something went wrong")} icon="error">
          <Text size="sm">{read(error)}</Text>
        </Callout>
      ) : null}
    </Stack>
  )
}

function Loading() {
  return (
    <Stack gap="md">
      <Card title={tr("Gateway")}>
        <Skeleton lines={4} label={tr("Loading gateway status")} />
      </Card>
      <Card title={tr("Usage")}>
        <Skeleton lines={3} label={tr("Loading usage")} />
      </Card>
    </Stack>
  )
}

function Overview() {
  const ups = read(providers)
  const metric = read(usage)
  const mixInput = Math.max(0, (metric?.uncachedTokens ?? 0) - (metric?.outputTokens ?? 0))
  const mixOutput = metric?.outputTokens ?? 0
  const mixCached = metric?.cachedTokens ?? 0
  const mixTotal = mixInput + mixOutput + mixCached || 1
  const mixSegments: { key: string; label: string; value: number; tone: Tone }[] = [
    { key: 'input', label: tr("Input"), value: mixInput, tone: 'warning' },
    { key: 'output', label: tr("Output"), value: mixOutput, tone: 'success' },
    { key: 'cached', label: tr("Cached"), value: mixCached, tone: 'danger' }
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
        title={tr("What Orca LLM Router does")}
        open={read(overviewInfoOpen) ?? ups.length === 0}
        onOpenChange={(open) => set(overviewInfoOpen, open)}
      >
        <Stack gap="sm">
          <Text size="sm">{tr("One local gateway for every coding agent in Orca. Point an agent at it and you can use any provider or subscription you've configured through a single OpenAI-, Anthropic- or Gemini-compatible address. Keys stay in Orca's secret store, are rotated across pools, and protocol and reasoning differences are handled for you — agent code doesn't change.")}</Text>
          <Text size="sm">{tr("Routes, policies and fallback chains decide where each request goes, and warm prompt caches are preserved. Add a provider under ")}<Code>{tr("Providers")}</Code>{tr(" to get started; this tab then shows the gateway addresses, usage, provider health and recent activity.")}</Text>
          <Row gap="xs" wrap>
            <Button
              variant="solid"
              tone="accent"
              onPress={() => {
                set(tab, 'providers')
                set(addMode, 'preset')
                set(addProviderOpen, true)
              }}
            >{tr("Add a provider")}</Button>
            <Button variant="ghost" onPress={() => set(tab, 'settings')}>{tr("Import config")}</Button>
          </Row>
        </Stack>
      </InfoBanner>

      <Card>
        <Stack gap="sm">
          <Grid columns={3} gap="xs">
            <StatChip label={tr("Providers")} value={String(ups.length)} tone={ups.length ? 'success' : 'warning'} />
            <StatChip label={tr("Models")} value={String(modelCount)} tone={modelCount ? undefined : 'warning'} />
            <StatChip label={tr("Agents")} value={String(routedAgents)} />
            <StatChip label={tr("Policies")} value={String(policyCount)} />
            <StatChip label={tr("Routes")} value={String(routeCount)} />
          </Grid>

          <Grid columns={3} gap="xs">
            <StatChip label={tr("Requests")} value={metric ? formatNumber(metric.requests) : '—'} />
            <StatChip
              label={tr("Success")}
              value={metric && hasTraffic ? `${(metric.successRate * 100).toFixed(1)}%` : '—'}
              tone={successTone}
            />
            <StatChip
              label={tr("Errors")}
              value={metric ? formatNumber(metric.errors) : '—'}
              tone={metric && hasTraffic ? (metric.errors ? 'danger' : 'success') : undefined}
            />
            <StatChip
              label={tr("Failovers")}
              value={metric ? formatNumber(totalFailovers) : '—'}
              tone={totalFailovers ? 'warning' : undefined}
            />
            <StatChip label={tr("Avg latency")} value={metric && hasTraffic ? formatLatency(metric.avgLatencyMs) : '—'} />
          </Grid>
        </Stack>
      </Card>

      {metric ? (
        <Card>
          <Stack gap="sm">
            <Text size="sm" weight="semibold">{tr("Token usage")}</Text>
            <Grid columns={3} gap="xs">
              <StatChip label={tr("Total tokens")} value={formatNumber(metric.totalTokens)} />
              <StatChip label={tr("Estimated cost")} value={formatUsd(metric.cost)} tone="success" />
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
                {topProviders.length ? <UsageRankList title={tr("Top providers")} items={topProviders} tone="accent" /> : null}
                {topModels.length ? <UsageRankList title={tr("Top models")} items={topModels} tone="success" /> : null}
              </Grid>
            ) : null}

            {(metric.unpricedRequests ?? 0) > 0 ? (
              <Text size="xs" muted>
                {formatNumber(metric.unpricedRequests ?? 0)}{tr(" requests unpriced — cost is a lower bound.")}</Text>
            ) : null}
          </Stack>
        </Card>
      ) : null}

      {!metric ? (
        <Text muted size="sm">{tr("No usage recorded yet. Launch an agent and send a request.")}</Text>
      ) : null}

      <Card>
        <Stack gap="sm">
          <Row align="center" gap="xs">
            <Heading level={2}>{tr("Gateway")}</Heading>
            <Text muted size="xs">{tr("Port")}</Text>
            {!read(editingPort) ? (
              <>
                <Text size="sm" weight="semibold">
                  {read(port)}
                </Text>
                <IconButton
                  size="xs"
                  icon="edit"
                  label={tr("Edit gateway port")}
                  tooltip={tr("Change port")}
                  onPress={() => {
                    set(portDraft, String(read(port)))
                    set(editingPort, true)
                  }}
                />
              </>
            ) : null}
          </Row>
          <Text muted size="sm">{tr("Point agents at these addresses")}</Text>
          {read(editingPort) ? (
            <Stack gap="xs">
              <Row gap="xs" align="center">
                <Box grow>
                  <Input
                    label={tr("Gateway port")}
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
                  {read(savingPort) ? tr("Saving…") : tr("Save")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onPress={() => {
                    set(portDraft, String(read(port)))
                    set(editingPort, false)
                  }}
                >{tr("Cancel")}</Button>
              </Row>
              <Text muted size="xs">{tr("Changing the port restarts a running gateway; both base URLs above follow it.")}</Text>
            </Stack>
          ) : null}
          <EndpointTile label={tr("OpenAI base URL")} value={`${gateway}/v1`} />
          <EndpointTile label={tr("Anthropic base URL")} value={gateway} />
        </Stack>
      </Card>

      <Card title={tr("Recent activity")} description={tr("The latest routed requests")}>
        {recent.length ? (
          <Stack gap="xs">
            {recent.map((entry, index) => (
              <LogRow key={`${entry.at}-${index}`} entry={entry} compact />
            ))}
          </Stack>
        ) : (
          <Text muted size="sm">{tr("No requests yet.")}</Text>
        )}
        <Button variant="ghost" onPress={() => set(tab, 'logs')}>{tr("Open request log")}</Button>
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

function KeyBadges({ usage, quota }: { usage?: ProviderKeyUsage; quota?: KeyProviderUsage }) {
  const cooling = (usage?.cooldownUntil ?? 0) > Date.now()
  const limited = !cooling && usage?.state === 'limited'
  const quotaUnavailable = Boolean(quota) && !keyProviderItems(quota).length
  if (!cooling && !limited && !quotaUnavailable) return null
  return (
    <Row gap="xs" align="center" wrap>
      {cooling ? (
        <Text size="xs" tone="warning">{tr("cooling")}</Text>
      ) : null}
      {limited ? (
        <Text size="xs" tone="danger">{tr("at limit")}</Text>
      ) : null}
      {quotaUnavailable ? (
        <Text size="xs" tone="warning">{tr("quota unavailable")}</Text>
      ) : null}
    </Row>
  )
}

function KeyUsageBar({ usage, quota }: { usage?: ProviderKeyUsage; quota?: KeyProviderUsage }) {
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
          <Text muted size="xs" weight="medium">{tr("Provider quota")}</Text>
          {providerBars.map(({ meter, progress }, index) => (
            <QuotaBar
              key={`bar-${meter.id ?? meter.label ?? index}`}
              caption={`${meter.label ?? meter.id ?? 'Quota'} · ${formatUsageValue(progress.used, meter.unit)} / ${formatUsageValue(progress.limit, meter.unit)}`}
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
                label={meter.label ?? meter.id ?? tr("Quota")}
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
            <Text muted size="xs" weight="medium">{tr("Local limits")}</Text>
          ) : null}
          {localMeters.map((meter) => (
            <QuotaBar
              key={meter.field}
              caption={L(`${usageField(meter.field)} ${formatNumber(meter.used)} / ${formatNumber(meter.limit)} per ${usageWindow(meter.windowMs)}`, `${usageField(meter.field)} ${formatNumber(meter.used)} / ${formatNumber(meter.limit)}，每 ${usageWindow(meter.windowMs)}`)}
              percent={usagePercent(meter.utilization)}
              tone={usageTone(meter.utilization)}
            />
          ))}
        </Stack>
      ) : null}
      {!providerItems.length && !localMeters.length ? (
        <Box background="muted" radius="full" height={6} width="100%" />
      ) : null}
    </Stack>
  )
}

function ProviderCard({ provider }: { provider: ProviderView }) {
  const cfg = configProvider(provider.name)
  const enabled = cfg?.enabled !== false
  const models = provider.models ?? []
  const health = provider.health
  const showHealthBadge = Boolean(health && health.state !== 'unknown')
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
  const editing = read(providerEditFor) === provider.name
  const drafts = read(keyDrafts)
  const filledDrafts = drafts.filter((draft) => draft.value.trim()).length
  const draftNames = draftKeyNames(drafts, existingSecretNames())
  function addAnotherKey() {
    set(keyDrafts, [...drafts, blankKeyDraft()])
  }
  return (
    <Card>
      <Stack gap="md">
        <Stack gap="xs">
          <Row gap="xs" align="center" wrap>
            <Heading level={3}>{provider.displayName || provider.name}</Heading>
            <Badge tone="neutral">
              {enabled ? (keyCount ? `${keyCount} ${keyCount === 1 ? 'key' : 'keys'}` : tr("no key")) : tr("disabled")}
            </Badge>
            <Badge tone={models.length ? 'neutral' : 'warning'}>
              {models.length ? `${models.length} ${models.length === 1 ? 'model' : 'models'}` : tr("no models")}
            </Badge>
            {showHealthBadge ? (
              <Badge tone={healthTone(health?.state)}>{healthLabel(health?.state)}</Badge>
            ) : null}
          </Row>
          {editing ? null : (
            <Text muted size="xs">
              {provider.baseUrl}
            </Text>
          )}
          {showHealthMetrics && health?.latencyMs != null ? (
            <Row gap="xs" align="center" wrap>
              <Text muted size="xs">
                {L(`Response avg ${health.latencyMs} ms / ${health.samples} req${health.samples === 1 ? '' : 's'}`, `平均响应 ${health.latencyMs} ms / ${health.samples} 次请求`)}
              </Text>
              {lastOutcomeAt ? (
                <>
                  <Text muted size="xs">
                    {' · '}
                  </Text>
                  {lastOutcomeFailed ? (
                    <Text tone="warning" size="xs">
                      {L('failed ', '失败 ')}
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
        </Stack>

        {models.length && !editing ? (
          <Stack gap="xs">
            {read(modelsExpandedFor) === provider.name ? (
              <>
                <Box maxHeight={220} scroll="y">
                  <Stack gap="xs">
                    {models.map((model) => (
                      <Text key={model} size="xs">
                        {model}
                      </Text>
                    ))}
                  </Stack>
                </Box>
                <Button size="xs" variant="ghost" icon="collapse" onPress={() => set(modelsExpandedFor, '')}>{tr("Show less")}</Button>
              </>
            ) : (
              <Row gap="xs" align="center">
                <Box grow minWidth={0}>
                  <Text muted size="xs" truncate>
                    {models.slice(0, 6).join(', ')}
                    {models.length > 6 ? ', ...' : ''}
                  </Text>
                </Box>
                {models.length > 4 ? (
                  <Box shrink={false}>
                    <Link onPress={() => set(modelsExpandedFor, provider.name)}>{tr("Show all")}</Link>
                  </Box>
                ) : null}
              </Row>
            )}
          </Stack>
        ) : editing ? null : (
          <Text muted size="xs">{tr("No models discovered")}</Text>
        )}

        {editing ? (
          <Stack gap="xs">
            <Row gap="xs" align="center">
              <Text size="xs" muted>{tr("Display name")}</Text>
              <Box grow>
                <Input
                  label={tr("Display name")}
                  labelHidden
                  placeholder={provider.name}
                  value={read(providerEditDisplayName)}
                  onChange={(value) => set(providerEditDisplayName, value)}
                />
              </Box>
            </Row>
            <FormGroup
              title={read(providerEditEndpoints).length > 1 ? tr("Endpoints") : tr("Endpoint")}
              description={tr("Base URLs and the protocols each one serves.")}
            >
                {read(providerEditEndpoints).map((endpoint, index) => (
              <Stack key={index} gap="xs">
                <Row gap="xs" align="center">
                  <Text size="xs" muted>
                    {read(providerEditEndpoints).length > 1 ? L(`Base URL ${index + 1}`, `基础地址 ${index + 1}`) : tr("Base URL")}
                  </Text>
                  <Box grow>
                    <Input
                      label={read(providerEditEndpoints).length > 1 ? L(`Base URL ${index + 1}`, `基础地址 ${index + 1}`) : tr("Base URL")}
                      labelHidden
                      placeholder="https://api.example.com/v1"
                      value={endpoint.baseUrl}
                      onChange={(value) => updateEditEndpoint(index, { baseUrl: value })}
                    />
                  </Box>
                  {read(providerEditEndpoints).length > 1 ? (
                    <IconButton
                      size="xs"
                      icon="delete"
                      label={L(`Remove endpoint ${index + 1}`, `移除端点 ${index + 1}`)}
                      tooltip={tr("Remove endpoint")}
                      onPress={() =>
                        set(
                          providerEditEndpoints,
                          read(providerEditEndpoints).filter((_, position) => position !== index)
                        )
                      }
                    />
                  ) : null}
                </Row>
                <Text muted size="xs">{tr("Protocol")}</Text>
                <ProtocolChips
                  active={(id) => endpoint.protocols.includes(id)}
                  onToggle={(id, next) => toggleEditEndpointProtocol(index, id, next)}
                />
                </Stack>
              ))}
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
                  >{tr("Add endpoint")}</Button>
                </Row>
              </FormGroup>
              <FormGroup title={tr("Models")} description={tr("Model IDs, optionally `id | contextWindow | maxOutput`.")}>
                <Textarea
                label={tr("Model IDs")}
                labelHidden
                placeholder={'gpt-4o | 128000 | 16384\nclaude-sonnet-4-20250514'}
                rows={4}
                value={read(providerEditModels)}
                onChange={(value) => set(providerEditModels, value)}
              />
                <Row gap="xs" wrap align="center">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="search"
                    disabled={read(fetchingModels)}
                    onPress={() => void fetchEditModels(provider.name)}
                  >
                    {read(fetchingModels) ? tr("Fetching…") : tr("Fetch models")}
                  </Button>
                </Row>
                <ModelPicker
                  token={`edit:${provider.name}`}
                  saveLabel={L('Use', '使用')}
                  onSave={() => applyPickedModelsTo(providerEditModels, L('Updated the model list', '已更新模型列表'))}
                  onCancel={closeModelPicker}
                />
              </FormGroup>
              <Row gap="xs" wrap>
                <Button size="xs" variant="solid" tone="accent" onPress={() => void saveProviderEdit(provider.name)}>{tr("Save changes")}</Button>
              <Button size="xs" variant="ghost" onPress={() => set(providerEditFor, '')}>{tr("Cancel")}</Button>
            </Row>
            <FormGroup title={tr("Usage source")}>
                <Input
                  label={tr("Usage endpoint")}
              placeholder="https://api.example.com/v1/credits"
              value={read(usageDraft).endpoint}
              onChange={(value) => set(usageDraft, { ...read(usageDraft), endpoint: value })}
            />
            <Select
              label={tr("Auth")}
              value={read(usageDraft).auth}
              options={[
                { value: 'provider-api-key', label: L('Bearer provider key', 'Bearer 服务商密钥') },
                { value: 'none', label: tr("No auth") }
              ]}
              onChange={(value) => set(usageDraft, { ...read(usageDraft), auth: value })}
            />
            <Textarea
              label={tr("Meters JSON")}
              placeholder={'[{"id":"balance","kind":"balance","label":"Balance","remaining":"$.data.balance","unit":"USD"}]'}
              rows={5}
              value={read(usageDraft).meters}
              onChange={(value) => set(usageDraft, { ...read(usageDraft), meters: value })}
            />
            <Text muted size="xs">{tr("Map JSON fields with paths like $.data.balance. Set limit, used, or remaining; remaining is derived from limit minus used.")}</Text>
                <Row gap="xs" wrap>
                  <Button size="xs" variant="outline" onPress={() => void saveUsageSource(provider.name)}>{tr("Save usage source")}</Button>
                  {cfg?.usageFetch?.connectors?.length ? (
                    <Button size="xs" variant="ghost" onPress={() => void clearUsageSource(provider.name)}>{tr("Remove usage source")}</Button>
                  ) : null}
                </Row>
              </FormGroup>
          </Stack>
        ) : null}

        <Row gap="xs" wrap align="center">
          <Button size="xs" variant="outline" icon="activity" onPress={() => void testProvider(provider.name)}>{tr("Test")}</Button>
          <Button size="xs" variant="ghost" icon="search" disabled={read(fetchingModels)} onPress={() => void discover(provider.name)}>{tr("Fetch models")}</Button>
          <Button
            size="xs"
            variant="ghost"
            icon="edit"
            onPress={() => (editing ? set(providerEditFor, '') : startEditProvider(provider))}
          >
            {editing ? tr("Close") : tr("Edit")}
          </Button>
          <IconButton
            size="xs"
            icon="delete"
            label={L(`Remove provider ${provider.name}`, `移除服务商 ${provider.name}`)}
            tooltip={L(`Remove ${provider.displayName || provider.name}`, `移除 ${provider.displayName || provider.name}`)}
            onPress={() => set(confirmTarget, `provider:${provider.name}`)}
          />
        </Row>

        {note?.provider === provider.name ? (
          <Row gap="xs" align="center" wrap>
            <Text size="xs" tone={note.tone} muted={note.tone === 'neutral'}>
              {note.text}
            </Text>
            {detected?.provider === provider.name ? (
              <Button size="xs" variant="ghost" onPress={() => void saveDetectedUsage(provider.name)}>{tr("Save usage source")}</Button>
            ) : null}
            {note.action === 'configure' ? (
              <Button size="xs" variant="ghost" onPress={() => startEditProvider(provider)}>{tr("Set up")}</Button>
            ) : null}
          </Row>
        ) : null}

        <ModelPicker
          token={`provider:${provider.name}`}
          saving={read(modelPickerSaving)}
          onSave={() => void savePickedModels(provider.name)}
          onCancel={closeModelPicker}
        />

        {read(confirmTarget) === `provider:${provider.name}` ? (
          <ConfirmDelete
            confirmLabel={tr("Delete provider")}
            message={L(`Delete ${provider.displayName || provider.name}${
              keyCount ? ` and its ${keyCount} key${keyCount === 1 ? '' : 's'}` : ''
            }? This can't be undone.`, `删除 ${provider.displayName || provider.name}${ keyCount ? ` 及其 ${keyCount} 个密钥` : '' }？此操作无法撤销。`)}
            onConfirm={() => {
              set(confirmTarget, '')
              void removeProvider(provider.name)
            }}
            onCancel={() => set(confirmTarget, '')}
          />
        ) : null}

        <Stack gap="sm">
          <Row justify="between" align="center" gap="sm" wrap>
            <Text size="sm" weight="semibold">{tr("Keys")}</Text>
            <Row gap="xs" wrap align="center">
              <Button
                size="xs"
                variant="ghost"
                icon="bar-chart-3"
                disabled={read(usageBusy) === provider.name}
                tooltip={provider.usageSource ? tr("Fetch the provider's reported usage") : tr("Probe for a usage source")}
                onPress={() => void fetchUsage(provider.name)}
              >
                {read(usageBusy) === provider.name ? tr("Checking...") : tr("Fetch usage")}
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
                >{tr("Add key")}</Button>
              )}
            </Row>
          </Row>

          {formOpen ? (
            <Stack gap="sm">
              {drafts.map((draft, index) => (
                <Box key={index} background="muted" radius="md" padding="sm">
                  <Stack gap="sm">
                    <Row justify="between" align="center" gap="sm">
                      <Text size="sm" weight="semibold">{tr("Key ")}{index + 1}
                      </Text>
                      {drafts.length > 1 ? (
                        <IconButton
                          size="xs"
                          icon="delete"
                          label={L(`Remove key ${index + 1}`, `移除第 ${index + 1} 个密钥`)}
                          tooltip={tr("Remove this key")}
                          onPress={() => removeKeyDraft(index)}
                        />
                      ) : null}
                    </Row>
                    <Input
                      label={tr("API key")}
                      type="password"
                      placeholder="sk-..."
                      value={draft.value}
                      onChange={(value) => updateKeyDraft(index, { value })}
                    />
                    <Row justify="between" align="center" gap="sm" wrap>
                      <Text muted size="xs" truncate>{tr("Saved as: ")}{draftNames[index]}
                      </Text>
                      <Button size="xs" variant="ghost" onPress={() => updateKeyDraft(index, { open: !draft.open })}>
                        {draft.open ? tr("Hide options") : tr("Options")}
                      </Button>
                    </Row>
                    {draft.open ? (
                      <Stack gap="sm">
                        <Input
                          label={tr("Key name")}
                          placeholder={draftNames[index]}
                          value={draft.name}
                          onChange={(value) => updateKeyDraft(index, { name: value })}
                        />
                        <Input
                          label={tr("Priority")}
                          placeholder="0"
                          value={draft.priority}
                          onChange={(value) => updateKeyDraft(index, { priority: value })}
                        />
                        <Input
                          label={tr("Weight")}
                          placeholder="1"
                          value={draft.weight}
                          onChange={(value) => updateKeyDraft(index, { weight: value })}
                        />
                        <Input
                          label={tr("Limits JSON")}
                          placeholder='{"rpm":60,"rpd":1000}'
                          value={draft.limits}
                          onChange={(value) => updateKeyDraft(index, { limits: value })}
                        />
                      </Stack>
                    ) : null}
                  </Stack>
                </Box>
              ))}
              <Button size="xs" variant="outline" icon="add" onPress={addAnotherKey}>{tr("Add another key")}</Button>
              <Row gap="xs" wrap>
                <Button size="xs" variant="solid" tone="accent" onPress={() => void submitKeyDrafts(provider.name)}>
                  {filledDrafts > 1 ? L(`Add ${filledDrafts} keys`, `添加 ${filledDrafts} 个密钥`) : tr("Add key")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onPress={() => {
                    set(keyFormFor, '')
                    set(keyDrafts, [])
                  }}
                >{tr("Cancel")}</Button>
              </Row>
              <Text muted size="xs">{tr("Stored in Orca's secret store. Limits: rpm/rph/rpd, tpm/tph/tpd, ipm/iph/ipd.")}</Text>
            </Stack>
          ) : null}

          {pool.map((key) => {
            const token = `key:${provider.name}:${key.secretKey}`
            const editToken = `key-edit:${provider.name}:${key.secretKey || key.id || ''}`
            const editingKey = read(keyEditFor) === editToken
            const keyUsageEntry = keyUsage.get(key.secretKey)
            const keyQuotaEntry = keyQuota.get(key.secretKey)
            const rateLines = keyRateLines(keyUsageEntry, keyQuotaEntry)
            const keyMeta = [
              (key.priority ?? 0) !== 0 ? `Priority ${key.priority}` : '',
              (key.weight ?? 1) !== 1 ? `Weight ${key.weight}` : '',
              key.limits && Object.keys(key.limits).length ? `Limits ${JSON.stringify(key.limits)}` : ''
            ].filter(Boolean).join(' · ')
            return (
              <Stack key={key.secretKey || key.id} gap="sm">
                <Row justify="between" align="start" gap="sm">
                  <Box grow minWidth={120}>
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
                    <Box shrink={false}>
                      <Stack gap="xs" align="end">
                        {rateLines.map((line, index) => (
                          <Text key={`${index}-${line}`} muted size="xs">
                            {line}
                          </Text>
                        ))}
                      </Stack>
                    </Box>
                  ) : null}
                  <Button
                    size="xs"
                    variant="ghost"
                    icon="edit"
                    tooltip={tr("Edit key options")}
                    onPress={() => {
                      if (editingKey) closeKeyEdit()
                      else startKeyEdit(provider.name, key)
                    }}
                  >
                    {editingKey ? tr("Close") : tr("Options")}
                  </Button>
                </Row>
                <KeyUsageBar usage={keyUsageEntry} quota={keyQuotaEntry} />
                {!editingKey && keyMeta ? (
                  <Text muted size="xs">
                    {keyMeta}
                  </Text>
                ) : null}
                {editingKey ? (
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
                            {read(keyEditValueLoading) ? tr("Loading…") : tr("Edit key")}
                          </Button>
                        )}
                        <Button size="xs" variant="ghost" icon="copy" onPress={() => void copyProviderKey(key.secretKey)}>{tr("Copy key")}</Button>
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
                      >{tr("Remove key")}</Button>
                    </Row>
                    {read(keyEditValueOpen) ? (
                      <Stack gap="sm">
                        <Input
                          label={tr("API key")}
                          type="text"
                          placeholder={tr("Paste the replacement key")}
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
                          >{tr("Cancel")}</Button>
                          <Button
                            size="xs"
                            variant="solid"
                            tone="accent"
                            onPress={() => void saveKeyValueEdit(provider.name, key.secretKey)}
                          >{tr("Save key")}</Button>
                        </Row>
                      </Stack>
                    ) : null}
                    <Separator />
                    <Input
                      label={tr("Key name")}
                      placeholder={key.secretKey}
                      value={read(keyEditName)}
                      onChange={(value) => set(keyEditName, value)}
                    />
                    <Row gap="sm" align="start">
                      <Input
                        label={tr("Priority")}
                        placeholder="0"
                        value={read(keyEditPriority)}
                        onChange={(value) => set(keyEditPriority, value)}
                      />
                      <Input
                        label={tr("Weight")}
                        placeholder="1"
                        value={read(keyEditWeight)}
                        onChange={(value) => set(keyEditWeight, value)}
                      />
                    </Row>
                    <Input
                      label={tr("Limits JSON")}
                      placeholder='{"rpm":60,"rpd":1000}'
                      value={read(keyEditLimits)}
                      onChange={(value) => set(keyEditLimits, value)}
                    />
                    <Row gap="xs">
                      <Button size="xs" variant="solid" tone="accent" onPress={() => void saveKeyEdit(provider.name, key.secretKey)}>{tr("Save key options")}</Button>
                      <Button size="xs" variant="ghost" onPress={closeKeyEdit}>{tr("Cancel")}</Button>
                    </Row>
                  </Stack>
                ) : null}
                {read(confirmTarget) === token ? (
                  <ConfirmDelete
                    message={L(`Remove key ${key.id || key.secretKey} from ${provider.name}?`, `从 ${provider.name} 移除密钥 ${key.id || key.secretKey}？`)}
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
      </Stack>
    </Card>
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
    set(error, L('VPN server needs a host', 'VPN 服务器需要填写主机地址'))
    return
  }
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    set(error, L('VPN port must be between 1 and 65535', 'VPN 端口必须在 1 到 65535 之间'))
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
    set(message, L(`Saved VPN server ${result.server.name}`, `已保存 VPN 服务器 ${result.server.name}`))
    await refresh()
  } catch (cause) {
    set(error, L(`Save failed: ${(cause as Error).message}`, `保存失败：${trErr((cause as Error).message)}`))
  }
}

async function removeVpnServer(id: string) {
  try {
    await plugin.request('router.vpn.remove', { id })
    resetVpnForm()
    set(message, L('VPN server removed', '已移除 VPN 服务器'))
    await refresh()
  } catch (cause) {
    set(error, L(`Remove failed: ${(cause as Error).message}`, `移除失败：${trErr((cause as Error).message)}`))
  }
}

function VpnServersCard() {
  const servers = vpnServers()
  const editing = Boolean(read(vpnEditId))
  return (
    <Card
      title={tr("VPN / proxy servers")}
      description={tr("Reusable HTTP CONNECT or SOCKS5 servers. Add as many as you like, then attach one to a route under Routing to tunnel that route's traffic through it.")}
    >
      <Stack gap="sm">
        {servers.some((server) => server.id === 'sample-us-proxy' || server.name.includes('(sample)')) ? (
          <Callout tone="warning">
            <Text size="xs">{tr("The sample public proxy is untrusted: its operator can see your prompts and provider keys, and it may stop working at any time. Use it only for a quick test, then replace it with your own VPN.")}</Text>
          </Callout>
        ) : null}
        {servers.length ? (
          <Stack gap="xs">
            {servers.map((server) => (
              <Box key={server.id} direction="row" align="center" gap="sm" background="muted" radius="md" padding="sm" wrap>
                <Box grow minWidth={0}>
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      <Text size="sm" weight="medium" truncate>{server.name}</Text>
                      <Badge tone="neutral">{server.type.toUpperCase()}</Badge>
                      {server.enabled === false ? <Badge tone="neutral">{tr("disabled")}</Badge> : null}
                      {server.secretKey ? <Badge tone="success">{tr("auth")}</Badge> : null}
                    </Row>
                    <Text muted size="xs" truncate>{server.host}:{server.port}</Text>
                  </Stack>
                </Box>
                <Row gap="xs" align="center">
                  <IconButton size="xs" icon="edit" label={L(`Edit VPN ${server.name}`, `编辑 VPN ${server.name}`)} tooltip={tr("Edit")} onPress={() => startEditVpn(server)} />
                  <IconButton size="xs" icon="delete" label={L(`Remove VPN ${server.name}`, `移除 VPN ${server.name}`)} tooltip={tr("Remove")} onPress={() => void removeVpnServer(server.id)} />
                </Row>
              </Box>
            ))}
          </Stack>
        ) : (
          <Text muted size="xs">{tr("No servers yet. Add one below, then pick it on a route.")}</Text>
        )}

        <Button
          size="xs"
          variant="outline"
          icon={read(vpnFormOpen) ? 'close' : 'add'}
          onPress={() => { if (read(vpnFormOpen)) resetVpnForm(); else set(vpnFormOpen, true) }}
        >
          {read(vpnFormOpen) ? tr("Cancel") : editing ? tr("Edit VPN server") : tr("Add VPN server")}
        </Button>

        {read(vpnFormOpen) ? (
          <Stack gap="sm">
            <Input label={tr("Server name")} placeholder={tr("Home proxy")} value={read(vpnName)} onChange={(value) => set(vpnName, value)} />
            <Select
              label={tr("Protocol")}
              value={read(vpnType)}
              options={[
                { value: 'socks5', label: 'SOCKS5' },
                { value: 'http', label: tr("HTTP CONNECT proxy") }
              ]}
              onChange={(value) => set(vpnType, value as 'http' | 'socks5')}
            />
            <Row gap="sm" wrap>
              <Box grow minWidth={0}>
                <Input label={tr("Server host")} placeholder="127.0.0.1" value={read(vpnHost)} onChange={(value) => set(vpnHost, value)} />
              </Box>
              <Box width={120}>
                <Input label={tr("Server port")} placeholder={read(vpnType) === 'socks5' ? '1080' : '8080'} value={read(vpnPort)} onChange={(value) => set(vpnPort, value)} />
              </Box>
            </Row>
            <Text muted size="xs">
              {read(vpnType) === 'socks5'
                ? tr("Hostnames are resolved by the proxy, so DNS queries do not leave locally.")
                : tr("The proxy receives a CONNECT for each upstream endpoint.")}
            </Text>
            <Separator />
            <Text size="sm" weight="semibold">{tr("Credentials (optional)")}</Text>
            <Text muted size="xs">{tr("Stored in Orca's secret store. Leave blank when editing to keep the current credentials.")}</Text>
            <Input label={tr("Proxy username")} value={read(vpnUsername)} onChange={(value) => set(vpnUsername, value)} />
            <Input label={tr("Proxy password")} value={read(vpnPassword)} onChange={(value) => set(vpnPassword, value)} />
            <Row justify="end">
              <Button size="xs" variant="solid" tone="accent" onPress={() => void saveVpnServer()}>
                {editing ? tr("Save VPN server") : tr("Add VPN server")}
              </Button>
            </Row>
          </Stack>
        ) : null}
      </Stack>
    </Card>
  )
}

function SchedulerSettings() {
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
      title={tr("Key scheduling")}
      description={tr("How each provider's key pool is used, and when a provider is skipped after repeated failures.")}
    >
      <Stack gap="sm">
        <Heading level={3}>{tr("Key pool")}</Heading>
        <Switch
          label={tr("Priority tiers")}
          checked={scheduler.priorityTiers !== false}
          onChange={(checked) => saveScheduler({ priorityTiers: checked })}
        />
        <Text muted size="xs">{tr("Lower priority numbers go first. Higher tiers are used only when the preferred tier is cooling, exhausted, or has no headroom left.")}</Text>
        <Switch
          label={tr("Prefer keys with headroom")}
          checked={scheduler.utilizationAware !== false}
          onChange={(checked) => saveScheduler({ utilizationAware: checked })}
        />
        <Text muted size="xs">{tr("Skip keys that are close to a configured limit while another key has room. The Weight option controls that key's share of traffic.")}</Text>
        <Switch
          label={tr("Keep sessions on one key")}
          checked={scheduler.cacheAffinity !== false}
          onChange={(checked) => saveScheduler({ cacheAffinity: checked })}
        />
        <Text muted size="xs">{tr("Reuse the same key for a session header or an identical prompt prefix, keeping upstream prompt caches warm.")}</Text>

        <Separator />
        <Heading level={3}>{tr("Circuit breaker")}</Heading>
        <Switch
          label={tr("Provider circuit breaker")}
          checked={circuit.enabled !== false}
          onChange={(checked) => saveCircuit({ enabled: checked })}
        />
        <Text muted size="xs">{tr("Temporarily skip a provider after repeated 5xx or timeout failures, then let one probe through after the cooldown.")}</Text>
        <Text muted size="xs">{tr("When every key is cooling or over its limit, requests return HTTP 420 with code")}{' '}
          <Code>all_keys_exhausted</Code>.
        </Text>
      </Stack>
    </Card>
  )
}

const USAGE_WINDOWS: { value: UsageWindow; label: string }[] = [
  { value: 'today', get label() { return tr("Today") } },
  { value: '1h', label: '1h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' }
]

const USAGE_DIMENSIONS: { value: 'model' | 'agent' | 'route' | 'provider'; label: string }[] = [
  { value: 'model', get label() { return tr("Model") } },
  { value: 'agent', get label() { return tr("Agent") } },
  { value: 'route', get label() { return tr("Route") } },
  { value: 'provider', get label() { return tr("Provider") } }
]

function Usage() {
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
    { key: 'input', label: tr("Input"), value: mixInput, tone: 'warning' },
    { key: 'output', label: tr("Output"), value: mixOutput, tone: 'success' },
    { key: 'cached', label: tr("Cached"), value: mixCached, tone: 'danger' }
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
                {w.label}
              </Button>
            ))}
          </Row>
          <Row gap="xs" align="center">
            <IconButton
              size="xs"
              icon="refresh"
              label={tr("Refresh usage")}
              tooltip={tr("Refresh usage")}
              disabled={isRefreshing}
              onPress={() => void refreshUsage()}
            />
            <IconButton
              size="xs"
              icon="download"
              label={tr("Export usage CSV")}
              tooltip={tr("Export CSV")}
              disabled={!hasData}
              onPress={exportUsageCsv}
            />
            <IconButton
              size="xs"
              icon="copy"
              label={tr("Copy usage summary")}
              tooltip={tr("Copy summary")}
              disabled={!hasData}
              onPress={() => void copyUsageSummary()}
            />
          </Row>
        </Row>
      </Box>

      {!hasData ? (
        <EmptyState
          title={tr("No usage recorded")}
          description={L(`No requests were recorded for the "${activeWindow}" window. Send a request or select another time window above.`, `“${activeWindow}”时间范围内没有请求记录。发送一个请求，或在上方选择其他时间范围。`)}
        />
      ) : (
        <>
          {/* 2. Executive KPIs */}
          <Card title={tr("Overview")}>
            <Stack gap="sm">
              <Grid columns={2} gap="xs">
                <StatChip
                  label={tr("Estimated spend")}
                  value={formatUsd(metric.cost)}
                  tone="success"
                  hint={(metric.unpricedRequests ?? 0) > 0 ? L(`${formatNumber(metric.unpricedRequests ?? 0)} unpriced`, `${formatNumber(metric.unpricedRequests ?? 0)} 个未定价`) : undefined}
                />
                <StatChip
                  label={tr("Token volume")}
                  value={formatNumber(metric.totalTokens)}
                  hint={L(`${formatNumber(metric.inputTokens)} in · ${formatNumber(metric.outputTokens)} out`, `输入 ${formatNumber(metric.inputTokens)} · 输出 ${formatNumber(metric.outputTokens)}`)}
                />
                <StatChip
                  label={tr("Requests")}
                  value={formatNumber(metric.requests)}
                  tone={successTone}
                  hint={`${(metric.successRate * 100).toFixed(1)}% ok · ${formatLatency(metric.avgLatencyMs).replace(/\s/g, '')}`}
                />
                <StatChip
                  label={tr("Cost saved")}
                  value={formatUsd(metric.cacheSavedCost ?? 0)}
                  tone={(metric.cacheSavedCost ?? 0) > 0 ? 'accent' : undefined}
                  hint={L(`${formatNumber(metric.cacheHits ?? 0)} hits`, `命中 ${formatNumber(metric.cacheHits ?? 0)} 次`)}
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
            <Card title={tr("Optimization ROI")}>
              <Grid columns={3} gap="xs">
                <StatChip
                  label={tr("Cache hits")}
                  value={`${formatNumber(metric.cacheHits ?? 0)} (${cacheHitRate}%)`}
                  tone="accent"
                />
                <StatChip
                  label={tr("Tokens saved")}
                  value={formatNumber(metric.cacheSavedTokens ?? 0)}
                  tone="success"
                />
                <StatChip
                  label={tr("Pruned chars")}
                  value={metric.compressionSavedChars ? formatNumber(metric.compressionSavedChars) : '0'}
                  hint={metric.relayEvents ? L(`${metric.relayEvents} relays`, `接力 ${metric.relayEvents} 次`) : undefined}
                />
              </Grid>
            </Card>
          ) : null}

          {/* 4. Multi-Dimensional Attribution */}
          <Card title={tr("Spend attribution")}>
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
                    {dim.label}
                  </Button>
                ))}
              </Row>

              {activeDimension === 'model' ? (
                <Stack gap="xs">
                  {rawModelRows.length > 4 ? (
                    <Input
                      label={tr("Filter models")}
                      labelHidden
                      type="search"
                      placeholder={tr("Search model name...")}
                      value={read(usageSearch)}
                      onChange={(value) => set(usageSearch, value)}
                    />
                  ) : null}
                  {!modelRows.length ? (
                    <Text muted size="xs">{tr("No models match the filter.")}</Text>
                  ) : (
                    modelRows.map((row) => (
                      <Box key={row.model} background="muted" radius="md" padding="xs">
                        <Stack gap="xs">
                          <Row justify="between" align="center" gap="xs">
                            <Row gap="xs" align="center">
                              <Text size="xs" weight="semibold" truncate>{row.model}</Text>
                              {row.priced === false || (row.unpricedRequests ?? 0) > 0 ? (
                                <Badge tone="warning">{tr("unpriced")}</Badge>
                              ) : null}
                            </Row>
                            <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                          </Row>
                          {barPercent(row.cost, maxModelCost) > 0 ? (
                            <TrendBar value={row.cost} max={maxModelCost} tone="accent" />
                          ) : null}
                          <Row justify="between" align="center" gap="xs" wrap>
                            <Text muted size="xs">
                              {formatNumber(row.requests)}{tr(" reqs · ")}{formatNumber(row.input)}{tr(" in · ")}{formatNumber(row.output)}{tr(" out")}</Text>
                            {row.cacheRead + row.cacheWrite > 0 ? (
                              <Text muted size="xs">
                                {formatNumber(row.cacheRead + row.cacheWrite)}{tr(" cache")}</Text>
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
                    <Text muted size="xs">{tr("No agent requests recorded in this window.")}</Text>
                  ) : (
                    agentRows.map((row) => (
                      <Box key={row.agent} background="muted" radius="md" padding="xs">
                        <Stack gap="xs">
                          <Row justify="between" align="center" gap="xs">
                            <Row gap="xs" align="center">
                              <Text size="xs" weight="semibold" truncate>{row.agent}</Text>
                              {row.failovers ? <Badge tone="warning">{row.failovers}{tr(" failover")}{row.failovers === 1 ? '' : 's'}</Badge> : null}
                            </Row>
                            <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                          </Row>
                          {barPercent(row.cost, maxAgentCost) > 0 ? (
                            <TrendBar value={row.cost} max={maxAgentCost} tone="success" />
                          ) : null}
                          <Text muted size="xs">{formatNumber(row.requests)}{tr(" reqs · ")}{formatNumber(row.tokens ?? 0)}{tr(" tok")}</Text>
                        </Stack>
                      </Box>
                    ))
                  )}
                </Stack>
              ) : null}

              {activeDimension === 'route' ? (
                <Stack gap="xs">
                  {!routeRows.length ? (
                    <Text muted size="xs">{tr("No route requests recorded in this window.")}</Text>
                  ) : (
                    routeRows.map((row) => (
                      <Box key={row.route} background="muted" radius="md" padding="xs">
                        <Stack gap="xs">
                          <Row justify="between" align="center" gap="xs">
                            <Row gap="xs" align="center">
                              <Text size="xs" weight="semibold" truncate>{row.route}</Text>
                              {row.failovers ? <Badge tone="warning">{row.failovers}{tr(" failover")}{row.failovers === 1 ? '' : 's'}</Badge> : null}
                            </Row>
                            <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                          </Row>
                          {barPercent(row.cost, maxRouteCost) > 0 ? (
                            <TrendBar value={row.cost} max={maxRouteCost} tone="accent" />
                          ) : null}
                          <Text muted size="xs">{formatNumber(row.requests)}{tr(" reqs · ")}{formatNumber(row.tokens ?? 0)}{tr(" tok")}</Text>
                        </Stack>
                      </Box>
                    ))
                  )}
                </Stack>
              ) : null}

              {activeDimension === 'provider' ? (
                <Stack gap="xs">
                  {!providerSpendRows.length ? (
                    <Text muted size="xs">{tr("No provider spend recorded in this window.")}</Text>
                  ) : (
                    <>
                      {providerSpendRows.map((row) => (
                        <Box key={row.provider} background="muted" radius="md" padding="xs">
                          <Stack gap="xs">
                            <Row justify="between" align="center" gap="xs">
                              <Row gap="xs" align="center">
                                <Text size="xs" weight="semibold" truncate>{row.provider}</Text>
                                {row.failovers ? <Badge tone="warning">{row.failovers}{tr(" failover")}{row.failovers === 1 ? '' : 's'}</Badge> : null}
                              </Row>
                              <Text size="xs" weight="semibold">{formatUsd(row.cost)}</Text>
                            </Row>
                            {barPercent(row.cost, maxProviderCost) > 0 ? (
                              <TrendBar value={row.cost} max={maxProviderCost} tone="warning" />
                            ) : null}
                            <Text muted size="xs">{formatNumber(row.requests)}{tr(" reqs · ")}{formatNumber(row.tokens ?? 0)}{tr(" tok")}</Text>
                          </Stack>
                        </Box>
                      ))}

                      {keySpendRows.length ? (
                        <Stack gap="xs">
                          <Separator />
                          <Text size="xs" muted weight="semibold">{tr("By credential key")}</Text>
                          {keySpendRows.map((k) => (
                            <Row key={k.credential} justify="between" align="center" gap="xs">
                              <Text size="xs" truncate>{k.credential}</Text>
                              <Text size="xs" weight="medium">{formatUsd(k.cost)} ({formatNumber(k.requests)}{tr(" reqs · ")}{formatNumber(k.tokens ?? 0)}{tr(" tok)")}</Text>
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
            <Card title={tr("Provider quotas & balances")}>
              <Stack gap="sm">
                <Row justify="end">
                  <Button size="xs" variant="ghost" icon="refresh" onPress={() => void refreshKeyQuotas(true)}>{tr("Refresh quotas")}</Button>
                </Row>
                {quotaReportsWithMeters.map((report) => (
                  <Stack key={report.provider} gap="xs">
                    <Text size="xs" weight="semibold" truncate>{report.provider}</Text>
                    {report.keys.map((k) => (
                      <Stack key={k.secretKey} gap="xs">
                        {k.meters.map((meter, mi) => {
                          const meterLabel = meter.label ?? meter.id ?? 'Balance'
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
            <Card title={tr("Daily activity")}>
              <Stack gap="md">
                <Stack gap="xs">
                  <Text muted size="xs">{tr("Tokens by day")}</Text>
                  {dailyRows.map((day) => {
                    const total = day.input + day.output + day.cacheRead + day.cacheWrite
                    return <TrendBar key={day.day} label={day.day.slice(5)} value={total} max={maxDailyTokens} display={formatNumber(total)} />
                  })}
                </Stack>
                <Stack gap="xs">
                  <Text muted size="xs">{tr("Cost by day")}</Text>
                  {dailyRows.map((day) => (
                    <TrendBar key={`cost-${day.day}`} label={day.day.slice(5)} value={day.cost} max={maxDailyCost} display={formatUsd(day.cost)} tone="success" />
                  ))}
                  {totalFailovers > 0 ? (
                    <Text muted size="xs">
                      {totalFailovers}{tr(" failover")}{totalFailovers === 1 ? '' : 's'}{tr(" in this window.")}</Text>
                  ) : null}
                </Stack>
              </Stack>
            </Card>
          ) : null}

          {/* 7. Pricing Transparency */}
          {(metric.unpricedRequests ?? 0) > 0 ? (
            <Callout tone="warning" title={tr("Unpriced requests")}>
              <Text size="xs">
                {formatNumber(metric.unpricedRequests ?? 0)}{tr(" request")}{(metric.unpricedRequests ?? 0) === 1 ? '' : 's'}{tr(" used a model with no published pricing catalog entry.")}</Text>
            </Callout>
          ) : null}
        </>
      )}
    </Stack>
  )
}

function Providers() {
  const ups = read(providers)
  const preset = findPreset(read(presetId))
  return (
    <Stack gap="md">
      <InfoBanner
        title={tr("What providers are")}
        open={read(providersInfoOpen) ?? ups.length === 0}
        onOpenChange={(open) => set(providersInfoOpen, open)}
      >
        <Text size="sm">{tr("Providers are the model services your agents reach through the gateway — OpenAI, Anthropic, Gemini, a local server, a free web-chat account, or any compatible endpoint. Each owns its endpoints, protocols, model list and key pool. Keys are rotated by priority and weight, stored only as names in Orca's secret store, and a provider is skipped while its circuit is open. Use ")}<Code>{tr("Test all")}</Code>{tr(" to check connectivity and")}{' '}
          <Code>{tr("Fetch all models")}</Code>{tr(" to pick which models it offers.")}</Text>
      </InfoBanner>

      <AddSection
        label={tr("Add provider")}
        open={read(addProviderOpen)}
        onOpenChange={(open) => set(addProviderOpen, open)}
        extra={
          <Row gap="xs" wrap>
            <Button variant="outline" icon="search" disabled={read(globalModelsFetching)} onPress={() => void fetchAllModels()}>
              {read(globalModelsFetching) ? tr("Fetching...") : tr("Fetch all models")}
            </Button>
            <Button variant="outline" icon="refresh" onPress={() => void testProviders()}>{tr("Test all")}</Button>
          </Row>
        }
      >
        <Stack gap="sm">
          <Row gap="xs" wrap>
            <Button
              size="xs"
              variant={read(addMode) === 'preset' ? 'solid' : 'outline'}
              tone={read(addMode) === 'preset' ? 'accent' : undefined}
              onPress={() => {
                set(addMode, 'preset')
                set(customKeys, [blankKeyDraft()])
              }}
            >{tr("From preset")}</Button>
            <Button
              size="xs"
              variant={read(addMode) === 'custom' ? 'solid' : 'outline'}
              tone={read(addMode) === 'custom' ? 'accent' : undefined}
              onPress={() => {
                set(addMode, 'custom')
                set(presetNameEditing, false)
                set(presetKeys, [blankKeyDraft()])
              }}
            >{tr("Custom provider")}</Button>
            <Button
              size="xs"
              variant={read(addMode) === 'webchat' ? 'solid' : 'outline'}
              tone={read(addMode) === 'webchat' ? 'accent' : undefined}
              onPress={() => {
                set(addMode, 'webchat')
                void refreshWebchat()
              }}
            >{tr("Web chat")}</Button>
          </Row>

          {read(addMode) === 'preset' ? (
            <Stack gap="sm">
              <Select
                label={tr("Preset")}
                value={read(presetId)}
                placeholder={tr("Choose a provider preset")}
                options={read(presetList).map((item) => ({ value: item.id, label: `${item.name} — ${item.id}` }))}
                onChange={(value) => set(presetId, value)}
              />
              <Text muted size="xs">
                {presetDescription(preset)}
              </Text>
              {preset?.defaultModels.length ? (
                <Text muted size="xs">{tr("Suggested models: ")}{preset.defaultModels.join(', ')}
                </Text>
              ) : null}
              <InlineNameField
                label={tr("Provider name")}
                value={presetProviderName()}
                placeholder={presetProviderName()}
                editing={read(presetNameEditing)}
                onEdit={() => set(presetNameEditing, true)}
                onChange={(value) => set(presetName, value)}
              />
              <FormGroup title={tr("Keys")} description={tr("Stored in Orca's secret store.")}>
                <KeyDraftRows
                  drafts={read(presetKeys)}
                  taken={existingSecretNames()}
                  onChange={(index, patch) => patchDraft(presetKeys, index, patch)}
                  onRemove={(index) => dropDraft(presetKeys, index)}
                />
                <Button size="xs" variant="outline" icon="add" onPress={() => appendDraft(presetKeys)}>{tr("Add another key")}</Button>
              </FormGroup>
              <Row gap="xs" wrap>
                <Button variant="solid" tone="accent" disabled={!read(presetId)} onPress={() => void addPresetProvider()}>{tr("Add provider")}</Button>
              </Row>
              <Text muted size="xs">{tr("Add as many keys as you like; they form the provider's pool. Names are filled in for you, and keys are stored in Orca's secret store.")}</Text>
            </Stack>
          ) : read(addMode) === 'webchat' ? (
            <WebChat />
          ) : (
            <Stack gap="sm">
              <Row gap="xs" align="center">
                <Text size="xs" muted>{tr("Provider name")}</Text>
                <Box grow>
                  <Input label={tr("Name")} labelHidden placeholder="my-provider" value={read(customName)} onChange={(value) => set(customName, value)} />
                </Box>
              </Row>
              <FormGroup
                title={read(customEndpoints).length > 1 ? tr("Endpoints") : tr("Endpoint")}
                description={tr("Base URLs and the protocols each one serves.")}
              >
                {read(customEndpoints).map((endpoint, index) => (
                  <Stack key={index} gap="xs">
                    <Row gap="xs" align="center">
                      <Text size="xs" muted>
                        {read(customEndpoints).length > 1 ? L(`Base URL ${index + 1}`, `基础地址 ${index + 1}`) : tr("Base URL")}
                      </Text>
                      <Box grow>
                        <Input
                          label={read(customEndpoints).length > 1 ? L(`Base URL ${index + 1}`, `基础地址 ${index + 1}`) : tr("Base URL")}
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
                          label={L(`Remove endpoint ${index + 1}`, `移除端点 ${index + 1}`)}
                          tooltip={tr("Remove endpoint")}
                          onPress={() =>
                            set(customEndpoints, read(customEndpoints).filter((_, position) => position !== index))
                          }
                        />
                      ) : null}
                    </Row>
                    <Text muted size="xs">{tr("Protocol")}</Text>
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
                  >{tr("Add endpoint")}</Button>
                </Row>
              </FormGroup>
              <FormGroup title={tr("Models")} description={tr("Model IDs, optionally `id | contextWindow | maxOutput`.")}>
                <Textarea
                  label={tr("Model IDs")}
                  labelHidden
                  placeholder={'gpt-4o | 128000 | 16384\nclaude-sonnet-4-20250514'}
                  rows={4}
                  value={read(customModels)}
                  onChange={(value) => set(customModels, value)}
                />
                <Row gap="xs" wrap align="center">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="search"
                    disabled={read(fetchingModels) || !read(customEndpoints)[0]?.baseUrl.trim()}
                    onPress={() => void fetchCustomModels()}
                  >
                    {read(fetchingModels) ? tr("Fetching…") : tr("Fetch models")}
                  </Button>
                </Row>
                <ModelPicker
                  token="custom"
                  saveLabel={L('Use', '使用')}
                  onSave={() => applyPickedModelsTo(customModels, L('Updated the model list', '已更新模型列表'))}
                  onCancel={closeModelPicker}
                />
              </FormGroup>
              <FormGroup title={tr("Usage source")}>
                <Input
                  label={tr("Usage endpoint")}
                  placeholder="https://api.example.com/v1/credits"
                  value={read(customUsageDraft).endpoint}
                  onChange={(value) => set(customUsageDraft, { ...read(customUsageDraft), endpoint: value })}
                />
                <Select
                  label={tr("Auth")}
                  value={read(customUsageDraft).auth}
                  options={[
                    { value: 'provider-api-key', label: L('Bearer provider key', 'Bearer 服务商密钥') },
                    { value: 'none', label: tr("No auth") }
                  ]}
                  onChange={(value) => set(customUsageDraft, { ...read(customUsageDraft), auth: value })}
                />
                <Textarea
                  label={tr("Meters JSON")}
                  placeholder={'[{"id":"balance","kind":"balance","label":"Balance","remaining":"$.data.balance","unit":"USD"}]'}
                  rows={5}
                  value={read(customUsageDraft).meters}
                  onChange={(value) => set(customUsageDraft, { ...read(customUsageDraft), meters: value })}
                />
                <Text muted size="xs">{tr("Map JSON fields with paths like $.data.balance. Set limit, used, or remaining; remaining is derived from limit minus used.")}</Text>
              </FormGroup>
              <FormGroup title={tr("Keys")} description={tr("Stored in Orca's secret store.")}>
                <KeyDraftRows
                  drafts={read(customKeys)}
                  taken={existingSecretNames()}
                  onChange={(index, patch) => patchDraft(customKeys, index, patch)}
                  onRemove={(index) => dropDraft(customKeys, index)}
                />
                <Button size="xs" variant="outline" icon="add" onPress={() => appendDraft(customKeys)}>{tr("Add another key")}</Button>
              </FormGroup>
              <Row gap="xs" wrap>
                <Button variant="solid" tone="accent" onPress={() => void addCustomProvider()}>{tr("Add provider")}</Button>
              </Row>
            </Stack>
          )}
        </Stack>
      </AddSection>

      <GlobalModelPicker />

      {ups.length ? (
        <Stack gap="sm">
          {ups.map((provider) => (
            <ProviderCard key={provider.name} provider={provider} />
          ))}
        </Stack>
      ) : null}
    </Stack>
  )
}

function PolicyCard({ policy, index }: { policy: RequestPolicy; index: number }) {
  const summary = [
    { label: tr("When"), value: conditionSummary(policy) },
    ...(policy.model ? [{ label: tr("Default model"), value: policy.model }] : []),
    { label: tr("Rewrite"), value: rewriteSummary(policy) },
    { label: tr("Fallback"), value: fallbackSummary(policy) }
  ]
  return (
    <Card title={policy.name}>
      <Stack gap="sm">
        <KeyValue items={summary} />
        <Row justify="between" align="center" wrap gap="sm">
          <Switch
            label={tr("Enabled")}
            checked={policy.enabled !== false}
            onChange={(checked) => void togglePolicy(index, checked)}
          />
          <Row gap="xs" align="center">
            <Button size="xs" variant="ghost" icon="edit" onPress={() => startEditPolicy(index)}>{tr("Edit")}</Button>
            <IconButton size="xs" icon="delete" label={L(`Delete policy ${policy.name}`, `删除策略 ${policy.name}`)} onPress={() => set(confirmTarget, `policy:${index}`)} />
          </Row>
        </Row>
        {read(confirmTarget) === `policy:${index}` ? (
          <ConfirmDelete
            confirmLabel={tr("Delete policy")}
            message={L(`Delete policy ${policy.name}? Traffic it matched falls through to the next policy.`, `删除策略 ${policy.name}？原本匹配它的流量会交给下一条策略。`)}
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

function PoliciesCard() {
  const policyList = read(policies)
  return (
    <Card
      title={tr("Global Policies")}
      description={tr("Ordered request matchers. The first one that matches can rewrite the request, set a default model, or append a fallback chain.")}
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
        >{tr("New policy")}</Button>
      </Row>

      {read(policyOpen) || read(policyEditIndex) >= 0 ? (
        <AddSection
          label={read(policyEditIndex) >= 0 ? tr("Edit policy") : tr("Add a policy")}
          open={read(policyOpen)}
          onOpenChange={(open) => {
            if (open) set(policyOpen, true)
            else cancelPolicyEdit()
          }}
        >
        <Stack gap="sm">
          <Heading level={3}>{tr("Match")}</Heading>
          <Input label={tr("Policy name")} placeholder={tr("Claude requests")} value={read(policyName)} onChange={(value) => set(policyName, value)} />
          <Switch
            label={tr("Match all requests")}
            checked={read(policyMatchAll)}
            onChange={(checked) => set(policyMatchAll, checked)}
          />
          {read(policyMatchAll) ? (
            <Text muted size="xs">{tr("This policy applies to every request that reaches it.")}</Text>
          ) : (
            <>
              <Select label={tr("Match source")} value={read(policySource)} options={SOURCE_OPTIONS} onChange={(value) => set(policySource, value)} />
              <Input label={tr("Field")} placeholder="model" value={read(policyField)} onChange={(value) => set(policyField, value)} />
              <Select label={tr("Operator")} value={read(policyOperator)} options={operatorOptions()} onChange={(value) => set(policyOperator, value)} />
              <Input label={tr("Value")} placeholder="claude-" value={read(policyValue)} onChange={(value) => set(policyValue, value)} />
            </>
          )}

          <Separator />
          <Heading level={3}>{tr("Default model")}</Heading>
          <Input
            label={tr("Default model (optional)")}
            placeholder="anthropic/claude-sonnet-4-20250514"
            value={read(policyModel)}
            onChange={(value) => set(policyModel, value)}
          />
          <Text muted size="xs">{tr("Used only when the request has no model set; it is applied before rewrites. Leave blank to route the model the agent sent. A route name works here too.")}</Text>

          <Separator />
          <Heading level={3}>{tr("Rewrites")}</Heading>
          {read(policyRewrites).length ? (
            <Stack gap="sm">
              {read(policyRewrites).map((draft, index) => (
                <Box key={index} background="muted" radius="md" padding="sm">
                  <Stack gap="sm">
                    <Row justify="between" align="center" gap="sm">
                      <Text size="sm" weight="semibold">{tr("Rewrite ")}{index + 1}
                      </Text>
                      <IconButton
                        size="xs"
                        icon="delete"
                        label={L(`Remove rewrite ${index + 1}`, `移除第 ${index + 1} 条改写`)}
                        tooltip={tr("Remove this rewrite")}
                        onPress={() => removeRewriteDraft(index)}
                      />
                    </Row>
                    <Input
                      label={tr("Path")}
                      placeholder="request.body.model"
                      value={draft.key}
                      onChange={(value) => updateRewriteDraft(index, { key: value })}
                    />
                    <Select
                      label={tr("Operation")}
                      value={draft.operation}
                      options={REWRITE_OPERATIONS}
                      onChange={(value) => updateRewriteDraft(index, { operation: value })}
                    />
                    {draft.operation !== 'delete' ? (
                      <Input
                        label={tr("Value")}
                        placeholder="anthropic/claude-sonnet-4-20250514"
                        value={draft.value}
                        onChange={(value) => updateRewriteDraft(index, { value })}
                      />
                    ) : null}
                    {draft.operation === 'array-replace' ? (
                      <Input
                        label={tr("Match value")}
                        placeholder={tr("value to replace")}
                        value={draft.match}
                        onChange={(value) => updateRewriteDraft(index, { match: value })}
                      />
                    ) : null}
                  </Stack>
                </Box>
              ))}
            </Stack>
          ) : (
            <Text muted size="xs">{tr("No rewrites. The policy can still select a model or attach a fallback.")}</Text>
          )}
          <Button size="xs" variant="outline" icon="add" onPress={addRewriteDraft}>{tr("Add rewrite")}</Button>
          <Text muted size="xs">{tr("Paths use dot notation. JSON values such as numbers, booleans and objects are parsed automatically.")}</Text>

          <Separator />
          <Heading level={3}>{tr("Failover")}</Heading>
          <Text muted size="xs">{tr("A policy fallback runs after the primary target fails. Add routes or raw provider/model targets in the order they should be tried.")}</Text>
          <Row justify="between" align="center" wrap gap="sm">
            <Text size="xs" weight="semibold">{tr("Fallback chain")}</Text>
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
              {read(policyFallbackRaw) ? tr("Use target list") : tr("Edit as text")}
            </Button>
          </Row>
          {read(policyFallbackRaw) ? (
            <Input
              label={tr("Fallback entries")}
              placeholder="fast-route, openai/gpt-5"
              value={read(policyFallbackText)}
              onChange={(value) => set(policyFallbackText, value)}
            />
          ) : (
            <PolicyFallbackPicker entries={read(policyFallback)} onChange={(entries) => set(policyFallback, entries)} />
          )}

          <Button variant="solid" tone="accent" onPress={() => void addPolicy()}>
            {read(policyEditIndex) >= 0 ? tr("Save policy") : tr("Add policy")}
          </Button>
        </Stack>
      </AddSection>
      ) : null}

      {policyList.length ? (
        <Stack gap="sm">
          {policyList.map((policy, index) => (
            <PolicyCard key={`${policy.id ?? policy.name}-${index}`} policy={policy} index={index} />
          ))}
        </Stack>
      ) : (
        <Text muted size="sm">{tr("No policies yet. Add one to rewrite a request, set a default model, or append a fallback chain.")}</Text>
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
  const list = read(providers)
  const routeChoices = read(mergedRoutesView)
    .filter((route) => route.enabled !== false)
    .map((route) => ({ value: route.name, label: route.name, kind: 'route' as const }))
  const targetChoices = list.flatMap((provider) =>
    (provider.models ?? []).map((model) => ({
      value: `${provider.name}/${model}`,
      label: `${provider.name}/${model}`,
      kind: 'target' as const
    }))
  )
  const choices = [...routeChoices, ...targetChoices]
  const filter = read(policyFallbackFilter)
  const needle = filter.trim().toLowerCase()
  const shown = (needle ? choices.filter((choice) => matchesFilter(choice.value, filter)) : choices)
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
      ? L('Deselect shown', '取消选择显示的项')
      : L('Select shown', '选择显示的项')
    : allShownChecked
      ? L('Deselect all', '全部取消')
      : L('Select all', '全选')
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
        label={tr("Filter fallback targets")}
        labelHidden
        type="search"
        placeholder={tr("Filter by route or provider/model")}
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
          ? L(`${selected} selected${needle ? ` · showing ${shown.length}` : ''}`, `已选 ${selected}${needle ? ` · 显示 ${shown.length} 个` : ''}`)
          : tr("Add providers and routes first, or use Edit as text.")}
      </Text>
      {entries.length ? (
        <Text size="xs">{tr("Order: ")}{entries.join(' → ')}
        </Text>
      ) : null}
      {shown.length ? (
        <Box maxHeight={240} scroll="y">
          <Stack gap="xs">
            {shown.map((choice) => (
              <Checkbox
                key={choice.value}
                label={choice.kind === 'route' ? L(`${choice.label} (route)`, `${choice.label}（路由）`) : choice.label}
                checked={entries.includes(choice.value)}
                onChange={(checked) => toggle(choice.value, checked)}
              />
            ))}
          </Stack>
        </Box>
      ) : (
        <Text muted size="xs">
          {needle ? tr("No targets match the filter.") : tr("No routes or provider models yet.")}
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
  const list = read(providers)
  const filter = read(routeTargetFilter)
  const choices = routeTargetChoices(rows, list, fetched)
  const needle = filter.trim().toLowerCase()
  const shown = (
    needle
      ? choices.filter((choice) => matchesFilter(`${choice.target.provider}/${choice.target.model}`, filter))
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
      ? L('Deselect shown', '取消选择显示的项')
      : L('Select shown', '选择显示的项')
    : allShownChecked
      ? L('Deselect all', '全部取消')
      : L('Select all', '全选')
  return (
    <Stack gap="sm">
      <Row gap="xs" align="center" wrap>
        <Box grow>
          <Input
            label={tr("Filter targets")}
            labelHidden
            type="search"
            placeholder={tr("Filter by provider or model")}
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
                ? tr("Tick targets to add them, then set their order below.")
                : tr("Tick any number of targets. Their order is decided at request time.")
              : L(`${selected} of ${choices.length} selected${
                  newCount ? ` · fetched ${newCount} new model${newCount === 1 ? '' : 's'}` : ''
                }${needle ? ` · showing ${shown.length}` : ''}`, `已选 ${selected} / ${choices.length}${ newCount ? ` · 新获取 ${newCount} 个模型` : '' }${needle ? ` · 显示 ${shown.length} 个` : ''}`)
            : tr("No provider models yet. Add models under Providers first.")}
        </Text>
      </Row>
      {shown.length ? (
        <Box maxHeight={240} scroll="y">
          <Stack gap="xs">
            {shown.map((choice) => (
              <Row key={targetIdentity(choice.target)} gap="sm" align="center">
                <Box grow>
                  <Checkbox
                    label={
                      choice.target.provider ? `${choice.target.provider}/${choice.target.model}` : choice.target.model
                    }
                    checked={choice.checked}
                    onChange={(checked) => toggle(choice, checked)}
                  />
                </Box>
                {choice.fetched ? <Badge tone="accent">{tr("new")}</Badge> : null}
              </Row>
            ))}
          </Stack>
        </Box>
      ) : (
        <Text muted size="xs">
          {needle ? tr("No targets match the filter.") : tr("No provider models yet.")}
        </Text>
      )}
      {choices.length ? (
        <Box>
          <Stack gap="xs">
            <Row justify="between" align="center" gap="sm" wrap>
              <Text size="xs" weight="semibold">{tr("Resolved order")}</Text>
              <Box width={240}>
                <Select
                  label={tr("Try sequence")}
                  labelHidden
                  value={ordered ? 'ordered' : 'fastest'}
                  options={[
                    { value: 'fastest', label: tr("Fastest available first") },
                    { value: 'ordered', label: tr("In the order selected") }
                  ]}
                  onChange={(value) => set(routeFastest, value === 'fastest')}
                />
              </Box>
            </Row>
            {ordered ? (
              <>
                <Text muted size="xs">{tr("Targets are tried from top to bottom. Use the arrows to reorder.")}</Text>
                {rows.map((row, index) => {
                  const label = row.provider === ANY_PROVIDER ? row.model : `${row.provider}/${row.model || '…'}`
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
                          tooltip={tr("Move up")}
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
                          tooltip={tr("Move down")}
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
              <Text muted size="xs">{tr("Fastest first ranks targets at request time. Switch to ordered to set a fixed sequence.")}</Text>
            )}
          </Stack>
        </Box>
      ) : null}
    </Stack>
  )
}

function RoutesPane() {
  const routes = read(mergedRoutesView)
  const ups = read(providers)
  const routePreview = previewChain('', read(routeTargets), ups, read(aliases), disabledProviderNames())
  return (
    <Stack gap="md">
      {read(config)?.migration?.length ? (
        <Card title={tr("Migrated failover chains")}>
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
            <Button size="xs" variant="outline" onPress={() => void dismissMigrationReport()}>{tr("Dismiss")}</Button>
          </Stack>
        </Card>
      ) : null}

      <Row justify="between" align="center" gap="sm" wrap>
        <Box grow>
          <SectionHeading title={tr("Routes")} />
        </Box>
        <Button
          variant="solid"
          tone="accent"
          icon="add"
          onPress={() => {
            resetRouteForm()
            set(routeOpen, true)
          }}
        >{tr("New route")}</Button>
      </Row>

      {read(routeOpen) || read(routeEditName) ? (
        <AddSection
          label={read(routeEditName) ? tr("Edit route") : tr("Add a route")}
          open={read(routeOpen)}
          showToggle={false}
          onOpenChange={(open) => {
            if (open) {
              set(routeOpen, true)
            } else {
              resetRouteForm()
            }
          }}
        >
        <Stack gap="sm">
          <Stack gap="xs">
            <Row gap="sm" align="center" wrap>
              <Text size="sm" weight="semibold">{tr("Model alias")}</Text>
              <Text muted size="xs">{tr("model name used by agents.")}</Text>
            </Row>
            <Input
              label={tr("Model alias")}
              labelHidden
              placeholder="fast"
              value={read(routeName)}
              onChange={(value) => set(routeName, value)}
            />
          </Stack>

          <Row justify="between" align="center" wrap gap="sm">
            <Text size="sm" weight="semibold">{tr("Targets")}</Text>
            <Button
              size="xs"
              variant="ghost"
              icon="search"
              disabled={read(globalModelsFetching)}
              onPress={() => void fetchRouteModels()}
            >
              {read(globalModelsFetching) ? tr("Fetching...") : tr("Fetch all models from all providers")}
            </Button>
          </Row>
          <RouteTargetPicker
            rows={read(routeTargets)}
            fetched={read(routeFetchedModels)}
            onChange={(rows) => set(routeTargets, rows)}
          />
          {routePreview.warnings.length ? (
            <Stack gap="xs">
              {routePreview.warnings.map((warning, index) => (
                <Text key={`${warning.entry}-${index}`} size="xs" tone="warning">
                  {warning.message}
                </Text>
              ))}
            </Stack>
          ) : null}

          <Separator />
          <Input
            label={tr("Retries per target")}
            placeholder="2"
            value={read(routeRetries)}
            onChange={(value) => set(routeRetries, value)}
          />
          <Text muted size="xs">{tr("Number of attempts on the same target before moving to the next.")}</Text>

          <Separator />
          <Select
            label={tr("VPN / proxy")}
            value={read(routeVpn) || 'direct'}
            options={[
              { value: 'direct', label: tr("Direct (no VPN)") },
              ...vpnServers()
                .filter((server) => server.enabled !== false)
                .map((server) => ({ value: server.id, label: server.name }))
            ]}
            onChange={(value) => set(routeVpn, value === 'direct' ? '' : value)}
          />
          <Text muted size="xs">{tr("All upstream calls for this route — including streams — go through the selected server. Other routes stay direct. Add servers under Settings.")}</Text>

          {routeTargetWarnings(read(routeTargets)).length ? (
            <Text size="xs" tone="warning">
              {routeTargetWarnings(read(routeTargets)).join(' ')}
            </Text>
          ) : null}

          <Separator />
          <Row justify="end" gap="xs" wrap align="center">
            <Button variant="ghost" onPress={() => resetRouteForm()}>{tr("Cancel")}</Button>
            <Button variant="solid" tone="accent" onPress={() => void saveRoute()}>
              {read(routeEditName) ? tr("Save route") : tr("Add route")}
            </Button>
          </Row>
        </Stack>
      </AddSection>
      ) : null}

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
                        {route.strategy === 'ordered' ? tr("in order") : 'fastest'}
                      </Badge>
                      {route.vpn ? (
                        <Badge tone="accent">
                          {`VPN: ${vpnServers().find((server) => server.id === route.vpn)?.name ?? route.vpn}`}
                        </Badge>
                      ) : null}
                      {read(routeRequests)[route.name] ? (
                        <Badge tone="neutral">{L(`${read(routeRequests)[route.name]} requests`, `${read(routeRequests)[route.name]} 次请求`)}</Badge>
                      ) : null}
                      {read(routeFailovers)[route.name] ? (
                        <Badge tone="warning">{L(`${read(routeFailovers)[route.name]} failovers`, `${read(routeFailovers)[route.name]} 次故障转移`)}</Badge>
                      ) : null}
                      {route.enabled === false ? <Badge tone="neutral">{tr("disabled")}</Badge> : null}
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
                      label={L(`Edit route ${route.name}`, `编辑路由 ${route.name}`)}
                      tooltip={tr("Edit route")}
                      onPress={() => startEditRoute(route)}
                    />
                    <IconButton
                      size="xs"
                      icon="delete"
                      label={L(`Delete route ${route.name}`, `删除路由 ${route.name}`)}
                      onPress={() => set(confirmTarget, `route:${route.name}`)}
                    />
                  </Row>
                </Box>
              </Box>
              {read(confirmTarget) === `route:${route.name}` ? (
                <ConfirmDelete
                  confirmLabel={tr("Delete route")}
                  message={L(`Delete route ${route.name}? Agents sending this model name will no longer route.`, `删除路由 ${route.name}？发送这个模型名的 Agent 将无法再被路由。`)}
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
  if (state === 'healthy') return tr("healthy")
  if (state === 'open') return tr("circuit open")
  if (state === 'degraded') return tr("degraded")
  if (state === 'stale') return tr("stale")
  return tr("no data")
}

function Routing() {
  const routeCount = read(mergedRoutesView).length
  return (
    <Stack gap="md">
      <InfoBanner
        title={tr("How routing works")}
        open={read(routingInfoOpen) ?? routeCount === 0}
        onOpenChange={(open) => set(routingInfoOpen, open)}
      >
        <Stack gap="sm">
          <Text size="sm">{tr("A route is the model name your agents send — like ")}<Code>smart</Code>{tr(" or ")}<Code>fast</Code>{tr(" — backed by one or more ")}<Code>provider/model</Code>{tr(" targets. Routes are the only way to fail over across providers: if a target fails or is rate-limited, the gateway moves to the next one.")}</Text>
          <Text size="sm">{tr("Try sequence picks fastest healthy first, by measured latency and circuit state, or the order you selected. A plain model name that isn't a route resolves to one provider/model and retries only that target. To add fallback after it, attach a ")}<Code>{tr("Global Policy")}</Code>{tr(" under Settings.")}</Text>
        </Stack>
      </InfoBanner>

      <RoutesPane />
    </Stack>
  )
}

function Settings() {
  const ups = read(providers)
  return (
    <Stack gap="md">
      <InfoBanner
        title={tr("How settings work")}
        open={read(settingsInfoOpen) ?? ups.length === 0}
        onOpenChange={(open) => set(settingsInfoOpen, open)}
      >
        <Stack gap="sm">
          <Text size="sm">{tr("Everything here is global: it applies to every provider and route. Global Policies are matched in order and can rewrite a request or append a fallback chain. The other cards control request optimization, key scheduling and circuit breaking, client API keys for tools outside Orca, and config import/export.")}</Text>
          <Text size="sm">{tr("Per-provider endpoints, models and keys live under ")}<Code>{tr("Providers")}</Code>{tr("; the model names your agents send live under ")}<Code>{tr("Routing")}</Code>.
          </Text>
        </Stack>
      </InfoBanner>

      <PoliciesCard />
      <VpnServersCard />
      <RequestOptimization />
      <SchedulerSettings />
      <Card
        title={tr("Client access")}
        description={L("Bearer keys for tools outside Orca — scripts, other editors, or shared machines.", "Bearer keys，供 Orca 之外的工具使用：脚本、其他编辑器或共享机器。")}
      >
        <Stack gap="sm">
          <Text muted size="xs">{tr("Orca-launched agents use the internal launch token and need none of these.")}</Text>
          <ClientAccess />
        </Stack>
      </Card>
      <Card
        title={tr("Configuration")}
        description={tr("Import a Claude Code Router or OmniRoute config, export this one, or detect local router data.")}
      >
        <Import />
      </Card>
    </Stack>
  )
}

function RequestOptimization() {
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
      title={tr("Request optimization")}
      description={tr("Opt-in prompt compression, failover context relay, and a response cache. When off, the gateway forwards your payload unchanged.")}
    >
      <Stack gap="sm">
        <Heading level={3}>{tr("Prompt compression")}</Heading>
        <Switch
          label={tr("Compress prompts")}
          checked={compression.enabled === true}
          onChange={(checked) => saveCompression({ enabled: checked })}
        />
        <Text muted size="xs">{tr("Trims whitespace, ANSI codes and old tool output before forwarding. Code fences, inline code, URLs, whole JSON payloads and recent turns are left intact. Send ")}<Code>x-router-compression: off</Code>{tr(" on a request to skip it.")}</Text>

        {compression.enabled ? (
          <>
            <Select
              label={tr("Compression mode")}
              value={compression.mode ?? 'lite'}
              options={[
                { value: 'lite', label: tr("Lite — whitespace and ANSI only") },
                { value: 'standard', label: tr("Standard — also caps old plain-text tool output") },
                { value: 'aggressive', label: tr("Aggressive — also shortens old turns") }
              ]}
              onChange={(value) => saveCompression({ mode: value as NonNullable<RouterConfig['compression']>['mode'] })}
            />
            <Input
              label={tr("Minimum request size (characters)")}
              placeholder="2000"
              value={String(compression.minChars ?? 2000)}
              onChange={(value) => saveCompression({ minChars: numberFrom(value, compression.minChars) })}
            />
            <Input
              label={tr("Recent turns to leave untouched")}
              placeholder="4"
              value={String(compression.keepRecentMessages ?? 4)}
              onChange={(value) => saveCompression({ keepRecentMessages: numberFrom(value, compression.keepRecentMessages) })}
            />
            <Switch
              label={tr("Compress old tool output")}
              checked={compression.toolResults !== false}
              onChange={(checked) => saveCompression({ toolResults: checked })}
            />
          </>
        ) : null}

        <Separator />
        <Heading level={3}>{tr("Context relay")}</Heading>
        <Switch
          label={tr("Context relay on failover")}
          checked={relay.enabled === true}
          onChange={(checked) => saveRelay({ enabled: checked })}
        />
        <Text muted size="xs">{tr("When a request moves to another target, replace older turns with deterministic one-line handoff digests. No extra model call; the next provider sees the same recent turns and a compact history.")}</Text>

        {relay.enabled ? (
          <>
            <Select
              label={tr("When to relay")}
              value={relay.trigger ?? 'failover'}
              options={[
                { value: 'failover', label: tr("Only after moving to another target") },
                { value: 'always', label: tr("Every request") },
                { value: 'both', label: tr("Failover or when the prompt is large") }
              ]}
              onChange={(value) => saveRelay({ trigger: value as NonNullable<RouterConfig['contextRelay']>['trigger'] })}
            />
            <Input
              label={tr("Large-prompt threshold (characters)")}
              placeholder="24000"
              value={String(relay.maxChars ?? 24_000)}
              onChange={(value) => saveRelay({ maxChars: numberFrom(value, relay.maxChars) })}
            />
            <Input
              label={tr("Digest length per turn")}
              placeholder="200"
              value={String(relay.digestChars ?? 200)}
              onChange={(value) => saveRelay({ digestChars: numberFrom(value, relay.digestChars) })}
            />
          </>
        ) : null}

        <Separator />
        <Heading level={3}>{tr("Response cache")}</Heading>
        <Switch
          label={tr("Response cache")}
          checked={cache.enabled === true}
          onChange={(checked) => saveCache({ enabled: checked })}
        />
        <Text muted size="xs">{tr("Replay an identical successful response without calling upstream. The cache is scoped by client protocol, stream mode and resolved provider/model. Tools, images and requests above the temperature limit are skipped. Send ")}<Code>x-router-cache: off</Code>{tr(" to bypass it.")}</Text>

        {cache.enabled ? (
          <>
            <Select
              label={tr("Match mode")}
              value={cache.mode ?? 'exact'}
              options={[
                { value: 'exact', label: tr("Exact — canonical request hash") },
                { value: 'semantic', label: tr("Semantic — also use embeddings") }
              ]}
              onChange={(value) => saveCache({ mode: value as NonNullable<RouterConfig['responseCache']>['mode'] })}
            />
            <Input
              label={tr("Cache lifetime (seconds)")}
              placeholder="300"
              value={String(Math.round((cache.ttlMs ?? 300_000) / 1000))}
              onChange={(value) => saveCache({ ttlMs: Math.max(10, numberFrom(value, (cache.ttlMs ?? 300_000) / 1000)) * 1000 })}
            />
            {cache.mode === 'semantic' ? (
              <>
                <Select
                  label={tr("Embedding provider")}
                  value={cache.embeddingProvider ?? ''}
                  placeholder={tr("Choose an OpenAI-compatible provider")}
                  options={providerOptions}
                  onChange={(value) => saveCache({ embeddingProvider: value })}
                />
                <Input
                  label={tr("Embedding model")}
                  placeholder="text-embedding-3-small"
                  value={cache.embeddingModel ?? ''}
                  onChange={(value) => saveCache({ embeddingModel: value })}
                />
                <Input
                  label={tr("Similarity threshold (0–1)")}
                  placeholder="0.95"
                  value={String(cache.threshold ?? 0.95)}
                  onChange={(value) => saveCache({ threshold: numberFrom(value, cache.threshold) })}
                />
                <Text muted size="xs">{tr("Semantic mode calls the embedding model on a cache miss, then compares against stored prompts for the same target. Higher thresholds mean fewer, safer hits.")}</Text>
              </>
            ) : null}
            <Switch
              label={tr("Skip requests with tools")}
              checked={cache.skipTools !== false}
              onChange={(checked) => saveCache({ skipTools: checked })}
            />
            <Input
              label={tr("Only cache up to temperature")}
              placeholder="0"
              value={String(cache.maxTemperature ?? 0)}
              onChange={(value) => saveCache({ maxTemperature: numberFrom(value, cache.maxTemperature) })}
            />
            <Text muted size="xs">{tr("Requests above this temperature are treated as non-deterministic and are not cached. Default 0.")}</Text>
          </>
        ) : null}
      </Stack>
    </Card>
  )
}

function AgentRow({ route }: { route: AgentRoute }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Box grow>
        <Text size="sm" weight="medium" truncate>
          {route.name}
        </Text>
      </Box>
      {/* Orca's Switch requires a label; a zero-width space hides it. */}
      <Switch label={'\u200B'} checked={route.enabled} onChange={(checked) => void toggleAgent(route, checked)} />
    </Row>
  )
}

function Profiles() {
  const agents = read(agentList)
  const installed = agents.filter((agent) => agent.installed)
  const others = agents.filter((agent) => !agent.installed)
  const enabledCount = agents.filter((agent) => agent.enabled).length
  return (
    <Stack gap="md">
      <InfoBanner
        title={tr("What agents it works with")}
        open={read(profilesInfoOpen) ?? agents.length === 0}
        onOpenChange={(open) => set(profilesInfoOpen, open)}
      >
        <Text size="sm">{tr("This is the list of coding agents Orca can launch. While the gateway is running, each enabled agent is pointed at it at launch: env-based agents get the gateway address and auth, and OpenCode and Codex also get a generated list of your providers and models. Turn an agent off to leave it on its own settings.")}</Text>
      </InfoBanner>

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
            <Callout tone="neutral" title={tr("No agents detected")}>
              <Text size="sm">{tr("Orca did not find any coding agents on PATH. Install one, restart Orca, and it appears here.")}</Text>
            </Callout>
          )}

          {others.length ? (
            <Collapsible
              title={tr("Other Orca agents")}
              description={L(`${others.length} not detected on this machine`, `${others.length} 个未在本机检测到`)}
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
          {enabledCount}{tr(" of ")}{agents.length}{tr(" agents routed through the gateway.")}</Text>
      ) : null}
    </Stack>
  )
}

function ClientAccess() {
  return (
    <Stack gap="sm">
      <AddSection
        label={tr("Create client key")}
        open={read(clientKeyOpen)}
        onOpenChange={(open) => set(clientKeyOpen, open)}
      >
        <Stack gap="sm">
          <Input label={tr("Key name")} placeholder="Claude Code - laptop" value={read(clientKeyName)} onChange={(value) => set(clientKeyName, value)} />
          <Input
            label={tr("Expires at")}
            placeholder="2026-12-31T00:00:00Z"
            value={read(clientKeyExpires)}
            onChange={(value) => set(clientKeyExpires, value)}
          />
          <Input
            label={tr("Limits JSON")}
            placeholder='{"rpm":60,"tpm":200000,"ipd":500}'
            value={read(clientKeyLimits)}
            onChange={(value) => set(clientKeyLimits, value)}
          />
          <Text muted size="xs">{tr("Optional. Requests rpm/rph/rpd, tokens tpm/tph/tpd, images ipm/iph/ipd, or quotas maxRequests / maxTokens.")}</Text>
          <Button variant="solid" tone="accent" onPress={() => void createClientKey()}>{tr("Create key")}</Button>
        </Stack>
      </AddSection>

      {read(clientKeys).length === 0 ? (
        <Text muted size="sm">{tr("No client keys yet. These are bearer keys for tools outside Orca — scripts, other editors, shared machines. Orca-launched agents use the internal launch token and need none.")}</Text>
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
                      <Badge tone={key.enabled ? 'success' : 'neutral'}>{key.enabled ? 'active' : tr("disabled")}</Badge>
                    </Row>
                  </Box>
                  <IconButton size="xs" icon="delete" label={L(`Revoke key ${key.id}`, `吊销密钥 ${key.id}`)} onPress={() => set(confirmTarget, `clientKey:${key.id}`)} />
                </Row>
                {read(confirmTarget) === `clientKey:${key.id}` ? (
                  <ConfirmDelete
                    confirmLabel={tr("Revoke key")}
                    message={L(`Revoke ${key.name}? Tools using it lose access immediately.`, `吊销 ${key.name}？使用它的工具会立即失去访问权限。`)}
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
                  {key.expiresAt ? L(`Expires ${key.expiresAt}`, `${key.expiresAt} 过期`) : tr("No expiry")}
                  {key.limits && Object.keys(key.limits).length ? L(` · Limits ${JSON.stringify(key.limits)}`, ` · 限额 ${JSON.stringify(key.limits)}`) : ''}
                </Text>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}

      {read(createdKey) ? (
        <Callout tone="accent" title={tr("Copy this key now")}>
          <Stack gap="xs">
            <Code block>{read(createdKey)}</Code>
            <Text muted size="xs">{tr("Stored only as an Orca secret. Revoke it here if it leaks.")}</Text>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

function Logs() {
  const entries = read(logs)
  const shown = visibleLogs()
  const summary = logSummary(entries)
  return (
    <Stack gap="md">
      <InfoBanner
        title={tr("How to search the request log")}
        open={read(logsInfoOpen) ?? false}
        onOpenChange={(open) => set(logsInfoOpen, open)}
      >
        <Stack gap="xs">
          <Text size="sm">{tr("Each line is one request: the model sent, the provider/model that served it, the key used, status, latency and any failover. Search that text directly, or narrow it with ")}<Code>field=value</Code>{tr(" or")}{' '}
            <Code>field:value</Code>.
          </Text>
          <Stack gap="xs">
            <Code>provider=openai</Code>
            <Text muted size="xs">{tr("Requests sent to that provider.")}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>route=fast status=4xx</Code>
            <Text muted size="xs">{tr("Two terms with no operator mean AND.")}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>provider=openai OR status=429</Code>
            <Text muted size="xs">{tr("Either condition. Also AND, NOT, &&, || and !.")}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>(provider=openai OR key=key-1) AND status=4xx</Code>
            <Text muted size="xs">{tr("Group with parentheses. ")}<Code>NOT error=</Code>{tr(" finds requests without an error.")}</Text>
          </Stack>
          <Stack gap="xs">
            <Code>latency&gt;2000 tokens&gt;10000</Code>
            <Text muted size="xs">{tr("Numeric fields take >, >=, < and <=.")}</Text>
          </Stack>
          <Text muted size="xs">{tr("Fields: provider, route, agent, model, request, target, key, status, error, code, policy, protocol, stream, latency, tokens, input, output, cost, bytes, attempts, cache. Quote values with spaces, e.g.")}{' '}
            <Code>error="all keys exhausted"</Code>.
          </Text>
        </Stack>
      </InfoBanner>

      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="sm" align="center">
            <Heading level={2}>{tr("Request log")}</Heading>
            {summary ? <Text muted size="xs" truncate>{summary}</Text> : null}
          </Row>
          <Row gap="xs" align="center">
            <IconButton size="xs" variant="ghost" icon="download" label={tr("Export request log")} tooltip={tr("Export CSV")} disabled={!entries.length} onPress={exportLogsCsv} />
            <IconButton size="xs" variant="ghost" icon="delete" label={tr("Clear request log")} tooltip={tr("Clear")} disabled={!entries.length} onPress={() => void clearLogs()} />
          </Row>
        </Row>
        <Row gap="xs" wrap align="center">
          <Button
            size="xs"
            variant={read(logErrorsOnly) ? 'solid' : 'outline'}
            tone={read(logErrorsOnly) ? 'accent' : 'neutral'}
            onPress={() => set(logErrorsOnly, !read(logErrorsOnly))}
          >{tr("Errors only")}</Button>
          <Button
            size="xs"
            variant={read(logLive) ? 'solid' : 'outline'}
            tone={read(logLive) ? 'accent' : 'neutral'}
            onPress={() => toggleLogLive(!read(logLive))}
          >{tr("Live")}</Button>
          <Button
            size="xs"
            variant={read(config)?.persistLogs ? 'solid' : 'outline'}
            tone={read(config)?.persistLogs ? 'accent' : 'neutral'}
            onPress={() => void saveConfig((next) => { next.persistLogs = next.persistLogs !== true })}
          >{tr("Save logs")}</Button>
        </Row>
      </Stack>

      {entries.length ? (
        <Input
          label={tr("Search request log")}
          labelHidden
          type="search"
          placeholder={tr("Search logs .. provider=openrouter AND status=529")}
          value={read(logSearch)}
          onChange={(value) => set(logSearch, value)}
        />
      ) : null}

      {entries.length === 0 ? (
        <EmptyState
          title={tr("No requests yet")}
          description={tr("Every request the gateway handles shows up here with its route, selected model, status, latency and tokens. Launch an agent to see traffic.")}
          icon="activity"
        />
      ) : shown.length === 0 ? (
        <EmptyState
          title={tr("No matching requests")}
          description={tr("Fields: provider, route, agent, model, request, target, key, status, error, code, policy, protocol, stream, latency, tokens, input, output, cost, bytes, attempts, cache. Combine with AND / OR / NOT, parentheses and numeric comparisons.")}
          icon="search"
        >
          <Button variant="outline" onPress={() => {
            set(logSearch, '')
            set(logErrorsOnly, false)
          }}>{tr("Reset")}</Button>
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
  const local = read(detectedLocal)
  const hasBoth = Boolean(local?.ccr && local?.omniroute)
  const hasAny = Boolean(local?.ccr || local?.omniroute)
  const isDetecting = read(detectingLocal)

  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="sm" wrap>
        <Button variant="outline" icon="download" onPress={() => void exportConfig()}>{tr("Export config")}</Button>
        <Button variant="outline" icon="refresh" onPress={() => void checkLocalRouters()} disabled={isDetecting}>
          {isDetecting ? tr("Detecting…") : tr("Detect local routers")}
        </Button>
      </Row>

      <Row justify="between" align="center" wrap gap="sm">
        <Text size="sm">{tr("Merge with current config")}</Text>
        <Switch
          label={tr("Merge")}
          checked={read(importMerge)}
          onChange={(checked) => set(importMerge, checked)}
        />
      </Row>

      <Stack gap="sm">
        <Textarea
          label={tr("Config JSON")}
          placeholder={tr("Paste config JSON (Claude Code Router, OmniRoute, or native format)")}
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
          >{tr("Import JSON")}</Button>
          <Button variant="ghost" disabled={!read(importJsonText)} onPress={() => set(importJsonText, '')}>{tr("Clear")}</Button>
        </Row>

        <Separator />

        <Row gap="xs" align="end">
          <Box grow>
            <Input
              label={tr("Or import from file path")}
              placeholder={tr("Path to .sqlite or .json file")}
              value={read(importPathText)}
              onChange={(value) => set(importPathText, value)}
            />
          </Box>
          <Button
            variant="outline"
            disabled={!read(importPathText).trim()}
            onPress={() => void importPath()}
          >{tr("Load file")}</Button>
        </Row>
      </Stack>

      {hasAny && (
        <Card title={tr("Detected local routers")}>
          <Stack gap="sm">
            {hasBoth && (
              <Button variant="solid" tone="accent" onPress={() => void importLocal('both')}>{tr("Import both (CCR + OmniRoute)")}</Button>
            )}

            {local?.ccr && (
              <Row justify="between" align="center" wrap gap="xs">
                <Stack gap="xs">
                  <Text weight="medium">Claude Code Router</Text>
                  <Text size="xs" muted>
                    {local.ccr.providers ?? 0}{tr(" providers · ")}{local.ccr.keys ?? 0}{tr(" keys · ")}{local.ccr.profiles ?? 0}{tr(" profiles")}</Text>
                </Stack>
                <Button variant={hasBoth ? 'outline' : 'solid'} tone="accent" size="sm" onPress={() => void importLocal('ccr')}>{tr("Import CCR")}</Button>
              </Row>
            )}

            {local?.omniroute && (
              <Row justify="between" align="center" wrap gap="xs">
                <Stack gap="xs">
                  <Text weight="medium">OmniRoute</Text>
                  <Text size="xs" muted>
                    {local.omniroute.connections ?? 0}{tr(" connections · ")}{local.omniroute.aliases ?? 0}{tr(" aliases")}</Text>
                </Stack>
                <Button variant={hasBoth ? 'outline' : 'solid'} tone="accent" size="sm" onPress={() => void importLocal('omni')}>{tr("Import OmniRoute")}</Button>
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
  { transport: 'deepseek-web' as const, name: 'DeepSeek Web', detail: 'chat.' + L('deepseek.com · V4 Flash / Expert · thinking & search', 'deepseek.com · V4 Flash / Expert · 思考与搜索'), website: 'https://chat.' + 'deepseek.com/', logo: 'assets/deepseek-web.png' },
  { transport: 'qwen-web' as const, name: 'Qwen Web', detail: L('chat.qwen.ai · Qwen3.7 Max / Plus · thinking', 'chat.qwen.ai · Qwen3.7 Max / Plus · 思考'), website: 'https://chat.qwen.ai/', logo: 'assets/qwen-web.png' }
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
  set(error, '')
  set(message, '')
  try {
    await fn()
    await refresh()
    await refreshWebchat()
  } catch (cause) {
    set(error, (cause as Error).message)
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
      set(message, L('Login timed out. Sign in in the browser and press Capture credentials, or use Paste auth JSON.', '登录超时。请在浏览器中登录后点“捕获凭据”，或使用“粘贴认证 JSON”。'))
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
        set(message, L(`Credentials captured (${result.summary?.token ?? 'OK'}). Finish in the browser, then press Done.`, `已捕获凭据（${result.summary?.token ?? 'OK'}）。在浏览器中完成操作后点“完成”。`))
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
      set(message, L('Chrome is ready — sign in and send a short message. The provider is added once the credentials are verified.', 'Chrome 已就绪：请登录并发送一条简短消息。凭据验证通过后会自动添加服务商。'))
      void webchatAutoCapture(transport)
    } catch (cause) {
      // No browser means no login session to attach to, so show the paste form
      // right away instead of pointing at a control that was never rendered.
      set(webchatPasteFor, transport)
      set(message, L(`The browser could not start: ${(cause as Error).message}. Paste your auth JSON below.`, `浏览器无法启动：${trErr((cause as Error).message)}。请在下方粘贴认证 JSON。`))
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
    set(message, L('Chrome is ready — sign in and send a short message; credentials are captured automatically.', 'Chrome 已就绪：请登录并发送一条简短消息，凭据会自动捕获。'))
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
    set(message, L(`Credentials saved (${result.summary.token}, ${result.summary.cookie}).`, `凭据已保存（${result.summary.token}、${result.summary.cookie}）。`))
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
    set(message, L('Web login cancelled.', '已取消网页登录。'))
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
    set(message, L('Done — browser closed. Credentials are saved.', '完成，浏览器已关闭，凭据已保存。'))
    await refreshWebchat()
  })
}

async function webchatPaste(transport: 'deepseek-web' | 'qwen-web') {
  const json = read(webchatPasteText).trim()
  if (!json) { set(error, L('Paste the credentials JSON first.', '请先粘贴凭据 JSON。')); return }
  await withWebchatBusy(transport, 'paste', async () => {
    stopWebchatPoll(transport)
    const result = await plugin.request('router.webchat.auth.paste', { provider: transport, json })
    set(webchatPasteFor, '')
    set(webchatPasteText, '')
    set(message, L(`Credentials saved (${result.summary.token}).`, `凭据已保存（${result.summary.token}）。`))
  })
}

function WebChatService({ service }: { service: typeof WEBCHAT_SERVICES[number] }) {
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
            {status?.configured ? tr("Connected") : tr("Not signed in")}
          </Badge>
        ) : null}
        {provider && status?.configured && status.headersCaptured === false ? (
          <Text size="xs" muted>{tr("Anti-bot headers were not captured — reconnect and send a test message in the browser.")}</Text>
        ) : null}
        {!provider && !login ? (
          <Button
            size="xs"
            variant="solid"
            tone="accent"
            disabled={Boolean(busy)}
            onPress={() => void webchatSetup(transport)}
          >
            {isBusy('setup') ? tr("Opening…") : tr("Add as a provider")}
          </Button>
        ) : null}

        {(provider || login || read(webchatPasteFor) === transport) ? (
          <>
            {login ? (
              <Callout tone={login.captured ? 'success' : 'accent'} title={login.captured ? tr("Connected") : tr("Login in progress")}>
                <Stack gap="xs">
                  <Text size="sm">
                    {login.captured
                      ? tr("Credentials captured. The Chrome window stays open — finish logging in or send your test message, then press Done to close it.")
                      : L(`Chrome ${login.mode === 'attach' ? 'attached' : 'opened'} on port ${login.port}. Log in to ${service.website} and send one short message (for example “ok”) — credentials are captured automatically.`, `Chrome 已${login.mode === 'attach' ? '连接' : '打开'}，端口 ${login.port}。请登录 ${service.website} 并发送一条简短消息（例如“ok”），凭据会自动捕获。`)}
                  </Text>
                  <Row gap="xs" wrap>
                    {login.captured ? (
                      <Button size="xs" variant="solid" tone="accent" disabled={Boolean(busy)} onPress={() => void webchatDone(transport)}>
                        {isBusy('done') ? tr("Closing…") : tr("Done")}
                      </Button>
                    ) : (
                      <>
                        <Button size="xs" variant="solid" tone="accent" disabled={Boolean(busy)} onPress={() => void webchatCapture(transport)}>
                          {isBusy('capture') ? tr("Capturing…") : tr("Capture credentials")}
                        </Button>
                        <Button size="xs" variant="ghost" disabled={Boolean(busy)} onPress={() => void webchatCancel(transport)}>{tr("Cancel login")}</Button>
                      </>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={Boolean(busy)}
                      onPress={() => set(webchatPasteFor, read(webchatPasteFor) === transport ? '' : transport)}
                    >
                      {read(webchatPasteFor) === transport ? tr("Hide paste form") : tr("Paste auth JSON")}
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
              >{tr("Reconnect")}</Button>
            ) : connected && reconnecting ? (
              <Callout tone="accent" title={tr("Reconnect account")}>
                <Stack gap="xs">
                  <Text size="sm">{tr("Choose how to reconnect ")}{service.name}{tr(". The current credentials stay saved until new ones are verified.")}</Text>
                  <Row gap="xs" wrap>
                    <Button size="xs" variant="solid" tone="accent" disabled={Boolean(busy)} onPress={() => {
                      set(webchatReconnectFor, '')
                      void webchatStart(transport)
                    }}>{tr("Web login")}</Button>
                    <Button size="xs" variant="outline" disabled={Boolean(busy)} onPress={() => {
                      set(webchatReconnectFor, '')
                      set(webchatPasteFor, transport)
                    }}>{tr("Paste auth JSON")}</Button>
                    <Button size="xs" variant="ghost" onPress={() => set(webchatReconnectFor, '')}>{tr("Cancel")}</Button>
                  </Row>
                </Stack>
              </Callout>
            ) : (
              <Row gap="xs" wrap>
                <Button size="xs" variant="outline" disabled={Boolean(busy)} onPress={() => void webchatStart(transport)}>
                  {isBusy('login') ? tr("Opening Chrome…") : tr("Web login")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={Boolean(busy)}
                  onPress={() => set(webchatPasteFor, read(webchatPasteFor) === transport ? '' : transport)}
                >
                  {read(webchatPasteFor) === transport ? tr("Hide paste form") : tr("Paste auth JSON")}
                </Button>
              </Row>
            )}

            {read(webchatPasteFor) === transport ? (
              <Stack gap="xs">
                <Textarea
                  label={tr("Credentials JSON")}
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
                    {isBusy('paste') ? tr("Saving…") : tr("Save credentials")}
                  </Button>
                  <Button size="xs" variant="ghost" onPress={() => set(webchatPasteFor, '')}>{tr("Cancel")}</Button>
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
  const connected = WEBCHAT_SERVICES.filter((service) => read(webchatStatus)[service.transport]?.configured).length
  return (
    <Stack gap="sm">
      <Callout tone="neutral" title={tr("Free web subscriptions, routed natively")}>
        <Text size="sm">{tr("Add a web account once and every agent can use it through the gateway like any other provider. The router keeps the remote chat per conversation and recovers from empty replies, context overflow and stale sessions. Login opens a private Chrome window in Orca; credentials go straight to Orca's secret vault.")}</Text>
      </Callout>
      <Text size="xs" muted>{connected}{tr(" of ")}{WEBCHAT_SERVICES.length}{tr(" connected")}</Text>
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
  return (
    <Stack gap="md">
      <StatusBanner />
      <Navigation />
      <Section />
    </Stack>
  )
}
