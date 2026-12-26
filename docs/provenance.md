# Provenance: CCR and OmniRoute

Features adapted from Claude Code Router (CCR) and OmniRoute. Both are reimplemented
natively; neither is a runtime dependency.

## Features Ported From CCR

These are intentionally adapted into native Orca code; CCR is not a runtime dependency.

- One-click and standalone import from `~/.claude-code-router` JSON or SQLite databases.
- CCR providers, capability/endpoint mappings, API keys, extra credentials, model lists, descriptions, and pricing metadata.
- CCR account HTTP-JSON connectors, mapped to the native provider usage scraper shape.
- CCR routing rules converted into native conditions and rewrites, including explicit model overrides and fallback policies.
- Model aliases and first-match routing behavior.
- Agent profiles for Claude Code and Codex, including small/fast model selection, scope, environment, and provider references.
- Client API keys, expiry/limits metadata, timeout settings, and request-log body-capture policy.
- Credential-pool scheduling ideas: priority tiers, weighted per-request rotation, and model-chain fallback, implemented natively and extended with Orca-specific behavior.
- Migration compatibility that removes stale CCR provider references and repoints agent model ids to the native router.

## Features Ported From OmniRoute

These are reimplemented natively; OmniRoute infrastructure and its UI shell are not copied.

- One-click and standalone import from OmniRoute SQLite storage or JSON exports.
- Provider nodes and provider connections converted into native providers, endpoints, and credential pools.
- OmniRoute combos converted into a model alias plus a native route with a primary model and model-chain fallback.
- Custom models, model aliases, client API keys, connection priorities, active state, and rate-limit overrides.
- AES-256-GCM `enc:v1:...` credential decryption using `STORAGE_ENCRYPTION_KEY` or an explicit key.
- Explicit exhaustion handling: `429` (legacy `420`), `router_exhausted`, `all_keys_exhausted`, and `Retry-After`.
- Provider circuit breakers with half-open probes and `provider_circuit_open` responses.
- `Retry-After` passthrough, and a key mark with an expiry when the provider states one; no cross-request key cooldowns.
- Utilization-aware spillover so a key close to its limit is skipped while another key has headroom.
- Cache affinity across session headers, body identifiers, and stable prompt hashes to keep prompt caches warm.
- Cross-provider `provider-chain` failover.
- Per-key usage bars and configured provider quota scrapers, with cached provider usage reports.
- Selected provider presets and usage mappings, without copying OmniRoute's full provider catalog.
