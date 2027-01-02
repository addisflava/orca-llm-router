// Panel i18n: keyed catalogs per locale with English as the fallback.
//
// The panel follows Orca's UI language (`env.locale`, a BCP-47 tag). There is
// no in-panel language switch: the language belongs to the host setting.
// Translations are evaluated at render time (call sites call `t(locale, ...)`
// inside render functions), never at module top level, so a panel that is
// re-mounted after a host language change draws the new language.
//
// Catalogs are self-describing: each catalog file exports `locale` (the
// Locale id), `localeTags` (the BCP-47 tags it claims) and the `Catalog`
// itself. The registry below wires them; adding a language is one new
// catalog file plus a registration here — call sites never change.

import { env } from 'orca'
import { en, locale as enId, localeTags as enTags, type Catalog } from './en'
import { zhCN, locale as zhId, localeTags as zhTags } from './zh-CN'

export type Locale = 'en' | 'zh-CN'
export type MessageKey = keyof Catalog
export type Params = Record<string, string | number>

type CatalogEntry = {
  locale: Locale
  tags: readonly string[]
  catalog: Catalog
}

// Locale → catalog. Register a catalog here; its own `localeTags` decide
// which BCP-47 tags normalizeLocale maps to it. An unclaimed tag falls
// back to English.
const REGISTRY: CatalogEntry[] = [
  { locale: enId as Locale, tags: enTags, catalog: en },
  { locale: zhId as Locale, tags: zhTags, catalog: zhCN }
]

const catalogs = new Map<Locale, Catalog>(REGISTRY.map((entry) => [entry.locale, entry.catalog]))

export function normalizeLocale(input?: string): Locale {
  const tag = (input ?? '').trim().toLowerCase().replace(/_/g, '-')
  if (!tag) return 'en'
  for (const { locale, tags } of REGISTRY) {
    for (const pattern of tags) {
      const lower = pattern.toLowerCase()
      if (lower.endsWith('*')) {
        if (tag === lower.slice(0, -1).replace(/-$/, '') || tag.startsWith(lower.slice(0, -1))) return locale
      } else if (tag === lower) {
        return locale
      }
    }
  }
  // No catalog claims this tag: English until one does.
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

// Exact worker-generated literals (verified against worker/*.mjs). Anything
// not listed here — provider bodies, wrapped messages, runtime text — passes
// through unchanged.
const WORKER_MESSAGES = new Map<string, MessageKey>([
  // provider / key handlers (user-facing form errors; the config-shape
  // validation messages stay English because they name JSON fields)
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

export function t(locale: Locale, key: MessageKey, params?: Params): string {
  const catalog = catalogs.get(locale) ?? en
  // A key with both `key` and `key_other` entries is a plural pair: resolve
  // the branch with Intl.PluralRules against `count`. A standalone key (no
  // `_other` sibling) is a plain message even when it takes a `count` param.
  const hasPlural = `${String(key)}_other` in catalog
  if (hasPlural) {
    const base = String(key)
    const count = Number(params?.count ?? 0)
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
    return interpolate(message, params)
  }
  const message = catalog[key] ?? en[key] ?? key
  return interpolate(String(message), params)
}
