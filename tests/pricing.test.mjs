// Pure pricing tests: no network, no secrets, no live gateway.
import test from 'node:test'
import assert from 'node:assert/strict'
import { compactModelCost, createPriceCatalog, entryCostUsd, estimateCostUsd, modelCostEntry, normalizeModelId, priceEntriesFromModelsDev, quoteCost, resolvePriceEntry } from '../worker/pricing.mjs'

const FIXTURE = [
  { id: 'gpt-4o', provider: 'openai', input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 2.5 },
  { id: 'claude-sonnet-4-5', provider: 'anthropic', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { id: 'claude-sonnet-4-5', provider: 'opencode', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { id: 'deepseek-chat', provider: 'deepseek', input: 0.29, output: 1.16, cacheRead: 0.29, reasoning: 1.16 },
  {
    id: 'tiered', provider: 'openai', input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1,
    tiers: [
      { size: 1000, input: 2, output: 4, cacheRead: 0.2, cacheWrite: 2 },
      { size: 10000, input: 3, output: 6, cacheRead: 0.3, cacheWrite: 3 }
    ]
  },
  { id: 'free-model', provider: 'openai', input: 0, output: 0 }
]

const catalog = createPriceCatalog(FIXTURE)
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`)

test('model ids normalize dates, prefixes and version suffixes', () => {
  assert.equal(normalizeModelId('anthropic/claude-sonnet-4-5-20250929'), 'claude-sonnet-4-5')
  assert.equal(normalizeModelId('openai/gpt-4o'), 'gpt-4o')
  assert.equal(normalizeModelId('deepseek-v4-pro-0813'), 'deepseek-v4-pro')
  assert.equal(normalizeModelId('claude-opus-5@20260101'), 'claude-opus-5')
  assert.equal(normalizeModelId(''), '')
})

test('resolve prices a provider from its own catalog entry only', () => {
  assert.equal(resolvePriceEntry('openai', 'openai/gpt-4o', catalog).provider, 'openai')
  assert.equal(resolvePriceEntry('opencode', 'claude-sonnet-4-5-20250929', catalog).provider, 'opencode')
  assert.equal(resolvePriceEntry('openai', 'not-a-model', catalog), null)
  // No publisher or any-match fallback: a provider without its own entry is
  // unpriced, and a custom provider (no preset id) is never priced at all.
  assert.equal(resolvePriceEntry('openrouter', 'anthropic/claude-sonnet-4-5', catalog), null)
  assert.equal(resolvePriceEntry('unknown-gateway', 'claude-sonnet-4-5', catalog), null)
  assert.equal(resolvePriceEntry(null, 'gpt-4o', catalog), null)
})

test('a preset id is the models.dev provider id', () => {
  const runtime = createPriceCatalog([
    { id: 'gemini-2.5-flash', provider: 'google', input: 1, output: 2 },
    { id: 'glm-5.2', provider: 'zhipuai-coding-plan', input: 0, output: 0 },
    { id: 'kimi-k2.7-code', provider: 'moonshotai-cn', input: 1, output: 2 },
    { id: 'qwen-plus', provider: 'alibaba-cn', input: 1, output: 2 },
    { id: 'Qwen/Qwen3-32B', provider: 'siliconflow-cn', input: 0.149, output: 0.598 }
  ])
  assert.equal(resolvePriceEntry('google', 'gemini-2.5-flash', runtime).provider, 'google')
  assert.equal(resolvePriceEntry('zhipuai-coding-plan', 'glm-5.2', runtime).provider, 'zhipuai-coding-plan')
  assert.equal(resolvePriceEntry('moonshotai-cn', 'kimi-k2.7-code', runtime).provider, 'moonshotai-cn')
  assert.equal(resolvePriceEntry('alibaba-cn', 'qwen-plus', runtime).provider, 'alibaba-cn')
  assert.equal(resolvePriceEntry('siliconflow-cn', 'Qwen/Qwen3-32B', runtime).provider, 'siliconflow-cn')
})

test('basic input and output pricing', () => {
  close(entryCostUsd(FIXTURE[0], { input: 1_000_000, output: 1_000_000 }), 12.5)
  close(estimateCostUsd({ provider: 'openai', model: 'gpt-4o', input: 1000, output: 100 }, catalog), 0.0035)
})

test('cache reads and single-rate cache writes', () => {
  const usd = entryCostUsd(FIXTURE[0], { input: 1000, cacheRead: 1000, cacheWrite: 2000 })
  close(usd, (1000 * 2.5 + 1000 * 1.25 + 2000 * 2.5) / 1e6)
})

test('anthropic 1-hour writes cost twice the tier input rate', () => {
  const usd = entryCostUsd(FIXTURE[1], { cacheWrite: 100, cacheWrite1h: 40 })
  close(usd, (60 * 3.75 + 40 * 6) / 1e6)
  // Without a 1h split everything uses the listed 5m write rate.
  close(entryCostUsd(FIXTURE[1], { cacheWrite: 100 }), (100 * 3.75) / 1e6)
})

test('long-context tiers count cache tokens toward the prompt length', () => {
  const entry = FIXTURE[4]
  close(entryCostUsd(entry, { input: 1500, output: 10 }), (1500 * 2 + 10 * 4) / 1e6)
  close(entryCostUsd(entry, { input: 900, cacheRead: 200, output: 10 }), (900 * 2 + 200 * 0.2 + 10 * 4) / 1e6)
  close(entryCostUsd(entry, { input: 20_000, output: 10 }), (20_000 * 3 + 10 * 6) / 1e6)
})

test('reasoning tokens use their own rate when listed', () => {
  const usd = entryCostUsd(FIXTURE[3], { output: 100, reasoning: 900 })
  close(usd, (100 * 1.16 + 900 * 1.16) / 1e6)
})

test('missing rates make a request unpriced, free models still cost zero', () => {
  assert.equal(entryCostUsd({ id: 'x', provider: 'openai', input: 1 }, { output: 10 }), null)
  assert.equal(entryCostUsd(FIXTURE[5], { input: 1000, output: 1000 }), 0)
  assert.equal(estimateCostUsd({ provider: 'openai', model: 'nope', input: 10 }, catalog), null)
})

test('OpenAI-style prompt_tokens that include cache tokens are not double counted', () => {
  const quote = quoteCost({
    provider: 'openai', model: 'gpt-4o',
    tokens: { input: 1000, output: 100, cacheRead: 500, inputIncludesCache: true }
  }, catalog)
  // 500 uncached input + 500 cached reads, not 1000 input + 500 reads.
  close(quote.usd, (500 * 2.5 + 100 * 10 + 500 * 1.25) / 1e6)
  const anthropic = quoteCost({
    provider: 'anthropic', model: 'claude-sonnet-4-5',
    tokens: { input: 500, output: 100, cacheRead: 500 }
  }, catalog)
  close(anthropic.usd, (500 * 3 + 100 * 15 + 500 * 0.3) / 1e6)
})

test('operator pricing wins and keeps the old input/output-only behaviour', () => {
  const quote = quoteCost({
    pricing: { inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2 },
    provider: 'openai', model: 'gpt-4o',
    tokens: { input: 1000, output: 100, cacheRead: 5000 }
  }, catalog)
  assert.equal(quote.source, 'override')
  close(quote.usd, (1000 + 200) / 1e6)

  const fallback = quoteCost({ provider: 'openai', model: 'gpt-4o', tokens: { input: 1000 } }, catalog)
  assert.equal(fallback.source, 'catalog')
  close(fallback.usd, 0.0025)

  const unpriced = quoteCost({ provider: 'openai', model: 'nope', tokens: { input: 1000 } }, catalog)
  assert.deepEqual(unpriced, { usd: null, source: null })
})

test('a model entry cost prices like the catalog, and provider.pricing still wins', () => {
  const quote = quoteCost({
    cost: { input: 1, output: 2, cache_read: 0.5, cache_write: 1 },
    provider: null, model: 'custom-model',
    tokens: { input: 1000, output: 100, cacheRead: 500, inputIncludesCache: true }
  }, null)
  assert.equal(quote.source, 'model')
  close(quote.usd, (500 * 1 + 100 * 2 + 500 * 0.5) / 1e6)

  const override = quoteCost({
    pricing: { inputUsdPerMillionTokens: 5, outputUsdPerMillionTokens: 6 },
    cost: { input: 1, output: 2 },
    provider: null, model: 'custom-model', tokens: { input: 1000, output: 100 }
  }, null)
  assert.equal(override.source, 'override')

  // input/output are both required; missing cache rates count as zero.
  assert.deepEqual(quoteCost({ cost: { input: 1 }, provider: null, model: 'x', tokens: { input: 10 } }, null), { usd: null, source: null })
  assert.deepEqual(modelCostEntry({ input: 1, output: 2 }), { provider: 'custom', input: 1, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 })
})

test('runtime models.dev costs flatten into price entries with tiers', () => {
  const providers = {
    openai: {
      models: {
        gpt4: {
          cost: {
            input: 1, output: 2, cache_read: 0.5, cache_write: 1,
            tiers: [{ tier: { type: 'context', size: 1000 }, input: 3, output: 4, cache_read: 1, cache_write: 2 }]
          }
        }
      }
    },
    anthropic: { models: { claude: { cost: { input: 5, output: 25 } } } }
  }
  const entries = priceEntriesFromModelsDev(providers)
  assert.deepEqual(entries.map((entry) => `${entry.provider}/${entry.id}`), ['openai/gpt4', 'anthropic/claude'])
  const runtime = createPriceCatalog(entries)
  close(estimateCostUsd({ provider: 'openai', model: 'gpt4', input: 1001, output: 10 }, runtime), (1001 * 3 + 10 * 4) / 1e6)
  assert.equal(estimateCostUsd({ provider: 'openai', model: 'missing', input: 10 }, runtime), null)
  // No catalog yet (before the first models.dev fetch): unpriced, never invented.
  assert.deepEqual(quoteCost({ provider: 'openai', model: 'gpt4', tokens: { input: 10 } }, null), { usd: null, source: null })
})

test('experimental mode models get merged cost entries', () => {
  const providers = {
    openai: {
      models: {
        base: {
          cost: { input: 1, output: 2, cache_read: 0.1 },
          experimental: {
            modes: {
              fast: { cost: { input: 5, output: 10 } },
              pro: { provider: { body: { reasoning: { mode: 'pro' } } } }
            }
          }
        }
      }
    }
  }
  const entries = priceEntriesFromModelsDev(providers)
  assert.deepEqual(entries.map((entry) => `${entry.provider}/${entry.id}`), ['openai/base', 'openai/base-fast', 'openai/base-pro'])
  const runtime = createPriceCatalog(entries)
  close(estimateCostUsd({ provider: 'openai', model: 'base-fast', input: 1_000_000, output: 1_000_000 }, runtime), 15)
  // A mode without its own cost inherits the base model's rate.
  close(estimateCostUsd({ provider: 'openai', model: 'base-pro', input: 1_000_000, output: 1_000_000 }, runtime), 3)
})

test('compactModelCost normalizes models.dev costs and skips unpriced models', () => {
  assert.deepEqual(compactModelCost({
    input: 1, output: 2, cache_read: 0.5, cache_write: 1, reasoning: 2,
    tiers: [{ input: 3, output: 4, cache_read: 1, cache_write: 2, tier: { size: 1000 } }]
  }), {
    input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1, reasoning: 2,
    tiers: [{ size: 1000, input: 3, output: 4, cacheRead: 1, cacheWrite: 2 }]
  })
  // context_over_200k is the catalog's long-context rate: a tier at 200k.
  assert.deepEqual(compactModelCost({
    input: 1, output: 2, context_over_200k: { input: 3, output: 4, cache_read: 1 }
  }), {
    input: 1, output: 2, tiers: [{ size: 200_000, input: 3, output: 4, cacheRead: 1, cacheWrite: 0 }]
  })
  assert.equal(compactModelCost({ input: 1 }), null, 'input without output is not a usable cost')
  assert.equal(compactModelCost(undefined), null)
})

test('an undated model id wins the normalized key over its dated variants', () => {
  const runtime = createPriceCatalog([
    { id: 'deepseek/deepseek-v4.1-flash-1017', provider: 'openrouter', input: 0.02, output: 0.1 },
    { id: 'deepseek/deepseek-v4.1-flash', provider: 'openrouter', input: 0.13, output: 0.59 }
  ])
  assert.equal(resolvePriceEntry('openrouter', 'deepseek-v4.1-flash', runtime).id, 'deepseek/deepseek-v4.1-flash')
  assert.equal(resolvePriceEntry('openrouter', 'deepseek/deepseek-v4.1-flash-1017', runtime).id, 'deepseek/deepseek-v4.1-flash-1017')
})

test('a tier applies only once the context is above its size', () => {
  const entry = { provider: 'openai', id: 'm', input: 1, output: 2, tiers: [{ size: 200_000, input: 10, output: 20 }] }
  close(entryCostUsd(entry, { input: 200_000, output: 0 }), (200_000 * 1) / 1e6)
  close(entryCostUsd(entry, { input: 200_001, output: 0 }), (200_001 * 10) / 1e6)
})

test('context_over_200k defaults missing cache rates to zero and does not duplicate a 200k tier', () => {
  const withTier = compactModelCost({
    input: 1, output: 2, cache_read: 0.1, cache_write: 0.2,
    tiers: [{ input: 2, output: 4, tier: { size: 200_000 } }],
    context_over_200k: { input: 2, output: 4 }
  })
  assert.equal(withTier.tiers.length, 1, 'the existing 200k tier is kept once')
  const withOver = compactModelCost({ input: 1, output: 2, cache_read: 0.1, cache_write: 0.2, context_over_200k: { input: 2, output: 4 } })
  assert.deepEqual(withOver.tiers, [{ size: 200_000, input: 2, output: 4, cacheRead: 0, cacheWrite: 0 }])
  const runtime = createPriceCatalog([{ provider: 'x', id: 'm', ...withOver }])
  const quote = quoteCost({ provider: 'x', model: 'm', tokens: { input: 250_000, output: 10, cacheRead: 100 } }, runtime)
  assert.equal(quote.source, 'catalog', 'a cached request over 200k stays priced')
  close(quote.usd, (250_000 * 2 + 10 * 4) / 1e6)
})
