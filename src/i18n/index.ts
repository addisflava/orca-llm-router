// Panel i18n: keyed catalogs per locale with English as the fallback.
//
// The panel follows Orca's UI language (`env.locale`, a BCP-47 tag). There is
// no in-panel language switch: the language belongs to the host setting.
// Translations are evaluated at render time (call sites call `t(locale, ...)`
// inside render functions), never at module top level, so a panel that is
// re-mounted after a host language change draws the new language.

import { env } from 'orca'
import { en, type Catalog, type Message } from './en'
import { zhCN } from './zh-CN'

export type Locale = 'en' | 'zh-CN'
export type MessageKey = keyof Catalog
export type Params = Record<string, string | number>

// Locale → catalog. A new language is one new catalog file plus one entry
// here (and one entry in the completeness test's locale list); call sites
// never change.
const catalogs: Record<Locale, Catalog> = {
  en,
  'zh-CN': zhCN
}

// Locales without a translation fall back to English, including explicit
// Traditional Chinese variants: they must not silently draw the Simplified
// Chinese catalog (`zh` itself maps to zh-CN as the closest match).
const ZH_SIMPLIFIED = new Set(['zh', 'zh-cn', 'zh-hans', 'zh-sg'])
const ZH_TRADITIONAL = new Set(['zh-hant', 'zh-tw', 'zh-hk', 'zh-mo'])

export function normalizeLocale(input?: string): Locale {
  const tag = (input ?? '').trim().toLowerCase().replace(/_/g, '-')
  if (!tag) return 'en'
  if (tag === 'en' || tag.startsWith('en-')) return 'en'
  if (ZH_SIMPLIFIED.has(tag)) return 'zh-CN'
  if (ZH_TRADITIONAL.has(tag)) return 'en'
  if (tag === 'zh') return 'zh-CN'
  if (tag.startsWith('zh-')) return 'en'
  // Other languages: English until a catalog for them exists.
  return 'en'
}

export function currentLocale(): Locale {
  try {
    return normalizeLocale(env.locale)
  } catch {
    return 'en'
  }
}

function interpolate(template: string, params?: Params): string {
  if (!params) return template
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => {
    const value = params[name]
    return value === undefined ? match : String(value)
  })
}

// Known fixed worker-side messages, matched exactly (never by prefix or
// substring). Provider/runtime messages that are not in this map are shown
// verbatim so nothing is hidden. Only worker-generated literals belong here.
// Exact worker-generated literals (verified against worker/*.mjs). Anything
// not listed here — provider bodies, wrapped messages, runtime text — passes
// through unchanged.
const WORKER_MESSAGES = new Map<string, MessageKey>([
  // router.config.save validation
  ['providers must be an array', 'worker.config.providersMustBeArray'],
  ['each provider needs a name', 'worker.config.providerNeedsName'],
  ['routes must be an array', 'worker.config.routesMustBeArray'],
  ['policies must be an array', 'worker.config.policiesMustBeArray'],
  ['clientKeys must be an array', 'worker.config.clientKeysMustBeArray'],
  ['agentProfiles must be an array', 'worker.config.agentProfilesMustBeArray'],
  ['aliases must be an object', 'worker.config.aliasesMustBeObject'],
  // provider / key handlers
  ['a base URL is required to fetch models', 'worker.models.baseUrlRequired'],
  ['a key needs a secret name', 'worker.keys.needsSecretName'],
  ['empty key value', 'worker.keys.emptyValue'],
  ['key has no secret name', 'worker.keys.noSecretName'],
  ['usage fetch not configured', 'worker.usage.notConfigured']
])

export function translateWorkerMessage(message: string, locale: Locale): string {
  const key = WORKER_MESSAGES.get(message)
  return key ? t(locale, key) : message
}

// Plurals go through Intl.PluralRules per locale; Chinese catalogs usually
// only need `other`. A missing branch falls back to `other`, then to English.
function selectBranch(
  value: Message,
  locale: Locale,
  params?: Params
): string {
  if (typeof value === 'string') return value
  const count = Number(params?.count ?? 0)
  const category = new Intl.PluralRules(locale).select(count)
  const branches = value as { one?: string; other: string }
  return branches[category as keyof typeof branches] ?? branches.other
}

export function t(locale: Locale, key: MessageKey, params?: Params): string {
  const catalog = catalogs[locale] ?? en
  const paramsWithCount = params
  // A key with both `key` and `key_other` entries is a plural pair: resolve
  // the branch with Intl.PluralRules against `count`. A standalone key (no
  // `_other` sibling) is a plain message even when it takes a `count` param.
  const hasPlural = `${String(key)}_other` in catalog
  if (hasPlural) {
    const base = String(key)
    const count = Number(paramsWithCount?.count ?? 0)
    const category = new Intl.PluralRules(locale).select(count)
    const branchKey = `${base}_${category}` as MessageKey
    const otherKey = `${base}_other` as MessageKey
    const message =
      (catalog as Record<string, string>)[branchKey] ??
      (catalog as Record<string, string>)[base] ??
      (catalog as Record<string, string>)[otherKey] ??
      (en as Record<string, string>)[branchKey] ??
      (en as Record<string, string>)[base] ??
      (en as Record<string, string>)[otherKey] ??
      base
    return interpolate(message, paramsWithCount)
  }
  const message = catalog[key] ?? en[key] ?? key
  return interpolate(selectBranch(message as Message, locale, params), params)
}
