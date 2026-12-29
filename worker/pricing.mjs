// Pure cost estimation for routed requests. No Node built-ins, no network, no
// Orca imports. Prices come from the models.dev catalog kept at runtime, keyed
// by the provider id the catalog lists (preset ids are models.dev ids); an
// explicit provider.pricing entry always wins. Unpriced models return null — we
// never invent a cost.

const num = (value) => Number.isFinite(value) ? value : 0
const isRate = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0

// 'gpt-4o' stays as-is; 'anthropic/claude-sonnet-4-5-20250929' becomes
// 'claude-sonnet-4-5', matching the models.dev id.
export function normalizeModelId(model) {
  let id = String(model ?? '').trim().toLowerCase()
  if (!id) return ''
  const slash = id.lastIndexOf('/')
  if (slash >= 0) id = id.slice(slash + 1)
  id = id.replace(/@\d{8}$/, '').replace(/\[1m\]$/, '').replace(/-\d+:\d+$/, '')
  id = id.replace(/-\d{8}$/, '').replace(/-\d{4}$/, '')
  return id
}

/**
 * Build lookup indexes over price entries (see priceEntriesFromModelsDev).
 * Exact ids live in `byKey`; date-stripped ids in `byNorm`. A dated variant
 * (`deepseek-v4.1-flash-1017`) and its undated name normalize to the same key,
 * so the undated entry wins that key.
 */
export function createPriceCatalog(entries = []) {
  const byKey = new Map()
  const byNorm = new Map()
  const canonical = new Set()
  for (const entry of entries) {
    const id = String(entry.id ?? '').toLowerCase()
    const exact = `${entry.provider}/${id}`
    if (!byKey.has(exact)) byKey.set(exact, entry)
    const norm = normalizeModelId(entry.id)
    if (!norm) continue
    const key = `${entry.provider}/${norm}`
    const bare = id.slice(id.lastIndexOf('/') + 1)
    // An entry whose own id is the normalized id is the undated one.
    const isCanonical = bare === norm
    if (!byNorm.has(key) || (isCanonical && !canonical.has(key))) {
      byNorm.set(key, entry)
      if (isCanonical) canonical.add(key)
    }
  }
  return { byKey, byNorm }
}

const COST_FIELDS = { input: 'input', output: 'output', cacheRead: 'cache_read', cacheWrite: 'cache_write', reasoning: 'reasoning' }

function ratesFromModelsDev(cost) {
  const rates = {}
  for (const [field, source] of Object.entries(COST_FIELDS)) {
    if (isRate(cost[source])) rates[field] = cost[source]
  }
  return rates
}

/**
 * Normalize one models.dev model `cost` into the compact rate object the
 * runtime catalog stores. Returns null when input/output are not both priced.
 */
export function compactModelCost(cost) {
  if (!cost || typeof cost !== 'object') return null
  const rates = ratesFromModelsDev(cost)
  if (!isRate(rates.input) || !isRate(rates.output)) return null
  const compact = { ...rates }
  if (Array.isArray(cost.tiers)) {
    const tiers = []
    for (const tier of cost.tiers) {
      const size = tier?.tier?.size
      if (!isRate(size)) continue
      const tierRates = ratesFromModelsDev(tier)
      if (!isRate(tierRates.input) || !isRate(tierRates.output)) continue
      tiers.push({ size, ...tierRates })
    }
    if (tiers.length) compact.tiers = tiers.sort((a, b) => a.size - b.size)
  }
  // models.dev also states a flat price for prompts over 200k tokens
  // (`context_over_200k`); OpenCode turns it into a 200k tier and so do we.
  const over = cost.context_over_200k
  if (over && typeof over === 'object') {
    const overRates = ratesFromModelsDev(over)
    if (isRate(overRates.input) && isRate(overRates.output)) {
      const tiers = compact.tiers ?? []
      // A model may already list a 200k tier; one 200k tier is enough.
      if (!tiers.some((tier) => tier.size === 200_000)) {
        // Missing cache rates in the over-200k block count as 0 (as OpenCode
        // does), so a cached request stays priced instead of going unpriced.
        compact.tiers = [...tiers, { size: 200_000, cacheRead: 0, cacheWrite: 0, ...overRates }].sort((a, b) => a.size - b.size)
      }
    }
  }
  return compact
}

/**
 * Flatten the models.dev catalog's per-model `cost` blocks into the entry shape
 * createPriceCatalog indexes. `catalog` is the models.dev map
 * ({ [providerId]: { models: { [modelId]: { cost, ... } } } }) the worker keeps
 * — the same shape OpenCode caches — and the rates are normalized the way
 * `compactModelCost` does at sync time.
 */
function mergeModelsDevCost(base, override) {
  if (!override || typeof override !== 'object') return base
  const result = { ...(base && typeof base === 'object' ? base : {}) }
  for (const [key, value] of Object.entries(override)) {
    const current = result[key]
    if (
      value && typeof value === 'object' && !Array.isArray(value)
      && current && typeof current === 'object' && !Array.isArray(current)
    ) {
      result[key] = mergeModelsDevCost(current, value)
    } else {
      result[key] = value
    }
  }
  return result
}

export function priceEntriesFromModelsDev(catalog) {
  const entries = []
  for (const [provider, entry] of Object.entries(catalog ?? {})) {
    const models = entry?.models
    if (!models || typeof models !== 'object') continue
    for (const [id, model] of Object.entries(models)) {
      const baseCost = model?.cost
      const rates = compactModelCost(baseCost)
      if (rates) entries.push({ provider, id, ...rates })
      for (const [mode, options] of Object.entries(model?.experimental?.modes ?? {})) {
        if (!mode) continue
        const modeRates = compactModelCost(mergeModelsDevCost(baseCost, options?.cost))
        if (modeRates) entries.push({ provider, id: `${id}-${mode}`, ...modeRates })
      }
    }
  }
  return entries
}

/**
 * Find the price entry for a provider/model pair. Pure. The provider is the
 * models.dev provider id (the preset id); there is no cross-provider lookup.
 */
export function resolvePriceEntry(provider, model, catalog) {
  if (!catalog?.byKey) return null
  const providerId = String(provider ?? '').trim().toLowerCase()
  if (!providerId) return null
  const id = String(model ?? '').trim().toLowerCase()
  const norm = normalizeModelId(model)
  if (!id && !norm) return null
  const exact = catalog.byKey.get(`${providerId}/${id}`)
  if (exact) return exact
  if (!norm) return null
  return catalog.byNorm?.get(`${providerId}/${norm}`) ?? null
}

function ratesFor(entry, promptTokens) {
  let rates = entry
  for (const tier of entry.tiers ?? []) {
    // OpenCode picks a tier only when the context is strictly above its size.
    if (tier.size < promptTokens && (!rates.size || tier.size > rates.size)) rates = tier
  }
  return rates
}

/** Cost one request from a resolved catalog entry. Returns null if unpriced. */
export function entryCostUsd(entry, tokens = {}) {
  if (!entry) return null
  const input = num(tokens.input)
  const output = num(tokens.output)
  const cacheRead = num(tokens.cacheRead)
  const cacheWrite = num(tokens.cacheWrite)
  const write1h = Math.min(cacheWrite, num(tokens.cacheWrite1h))
  const write5m = cacheWrite - write1h
  const reasoning = num(tokens.reasoning)
  const rates = ratesFor(entry, input + cacheRead + cacheWrite)
  let usd = 0
  const add = (count, rate) => {
    if (!count) return true
    if (!isRate(rate)) return false
    usd += (count * rate) / 1e6
    return true
  }
  if (!add(input, rates.input) || !add(output, rates.output) || !add(cacheRead, rates.cacheRead)) return null
  // Anthropic bills 5-minute and 1-hour writes apart: 5m uses the listed write
  // rate, 1h costs 2x the (tier's) base input rate. Every other provider has
  // one write rate and counts both kinds together.
  if (entry.provider === 'anthropic' && write1h > 0) {
    const oneHour = isRate(rates.input) ? rates.input * 2 : null
    if (!add(write5m, rates.cacheWrite) || !add(write1h, oneHour)) return null
  } else if (!add(write5m + write1h, rates.cacheWrite)) {
    return null
  }
  if (reasoning > 0 && !add(reasoning, rates.reasoning ?? rates.output)) return null
  return usd
}

/** Cost a request against the catalog. Returns null when the model is unknown. */
export function estimateCostUsd({ provider, model, ...tokens }, catalog) {
  const entry = resolvePriceEntry(provider, model, catalog)
  return entry ? entryCostUsd(entry, tokens) : null
}

const OVERRIDE_RATES = {
  input: 'inputUsdPerMillionTokens',
  output: 'outputUsdPerMillionTokens',
  cacheRead: 'cacheReadUsdPerMillionTokens',
  cacheWrite: 'cacheWriteUsdPerMillionTokens',
  cacheWrite1h: 'cacheWrite1hUsdPerMillionTokens',
  reasoning: 'reasoningUsdPerMillionTokens'
}

function costFromOverride(pricing, tokens) {
  if (!pricing || typeof pricing !== 'object') return null
  // A rate the operator did not configure is treated as zero, matching the
  // previous input/output-only behaviour instead of hiding a formerly priced
  // request behind a missing cache rate.
  const entry = { provider: 'custom' }
  for (const field of Object.keys(OVERRIDE_RATES)) entry[field] = 0
  let found = false
  for (const [field, key] of Object.entries(OVERRIDE_RATES)) {
    if (!isRate(pricing[key])) continue
    entry[field] = pricing[key]
    found = true
  }
  if (!found) return null
  return entryCostUsd(entry, tokens)
}

/**
 * Cost rates from a model entry's `cost` field, which uses the models.dev /
 * OpenCode shape: `{ input, output, cache_read?, cache_write?, reasoning? }` in
 * USD per million tokens. Missing cache/reasoning rates count as zero (a
 * request without cache tokens is still priced) and input/output are required.
 */
export function modelCostEntry(cost) {
  if (!cost || typeof cost !== 'object') return null
  if (!isRate(cost.input) || !isRate(cost.output)) return null
  const entry = { provider: 'custom', input: cost.input, output: cost.output, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
  for (const [field, key] of [['cacheRead', 'cache_read'], ['cacheWrite', 'cache_write'], ['reasoning', 'reasoning']]) {
    if (isRate(cost[key])) entry[field] = cost[key]
  }
  return entry
}

/**
 * Quote one request. `pricing` is the provider's own pricing object and wins
 * over everything; `cost` is the model entry's models.dev-shaped cost and wins
 * over the catalog. Returns
 * { usd, source: 'override' | 'model' | 'catalog' | null }.
 */
export function quoteCost({ pricing, cost, provider, model, tokens = {} }, catalog) {
  // An explicit operator override keeps its historical input/output-only
  // behaviour, so we do not change what those users are charged.
  const override = costFromOverride(pricing, tokens)
  if (override !== null) return { usd: override, source: 'override' }
  // OpenAI, Responses and Gemini report prompt_tokens with cached tokens
  // included; Anthropic's input_tokens is already post-breakpoint. Normalize
  // to uncached input before catalog pricing, but keep the log counters intact.
  const effective = tokens.inputIncludesCache
    ? { ...tokens, input: Math.max(0, num(tokens.input) - num(tokens.cacheRead) - num(tokens.cacheWrite)) }
    : tokens
  const modelEntry = modelCostEntry(cost)
  if (modelEntry) return { usd: entryCostUsd(modelEntry, effective), source: 'model' }
  const usd = estimateCostUsd({ provider, model, ...effective }, catalog)
  return usd === null ? { usd: null, source: null } : { usd, source: 'catalog' }
}
