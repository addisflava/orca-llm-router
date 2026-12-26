# AGENTS.md

Instructions and context for agents working in the Orca LLM Router repository.

## Project

Orca LLM Router is a native Orca plugin that exposes one local OpenAI/Anthropic/Gemini-compatible endpoint and routes agent traffic across providers, credentials, protocols, and fallback chains. It is intentionally lightweight: the gateway uses Node built-ins (`node:http`, native `fetch`) with no external runtime dependencies.

Core goals:

- Let every agent in Orca use any configured provider or subscription.
- Keep credentials in Orca's encrypted secret store.
- Translate protocols and reasoning modes without changing agent code.
- Preserve upstream prompt caches and handle provider failures predictably.
- Stay Orca-native instead of wrapping or cloning another router.

## Repository Map

- `src/panel.tsx` — Orca panel UI: overview, providers, keys, routing, agents, logs, import/export (`docs/panel.md`).
- `src/panel.check.ts` — render scenarios used by `orca plugin check`.
- `src/protocol.ts` — panel/worker protocol and config types: `preset` / `custom` / `webchat` providers, routes, policies, scheduler.
- `worker/main.mjs` — plugin entry point, panel handlers, config persistence, sidecar lifecycle, hourly models.dev catalog sync (`router.modelsDevCatalog`), Orca agent launch hooks.
- `worker/sidecar.mjs` — HTTP gateway, protocol translation, routing, key pools, usage tracking, provider presets and custom templates, legacy config conversion (`docs/routing.md`).
- `worker/scheduler.mjs` — pure credential scheduler, circuit-breaker normalization, `Retry-After` parsing (`docs/routing.md`).
- `worker/pricing.mjs` — pure cost estimation from the runtime models.dev catalog; a model entry's `cost` (the models.dev/OpenCode shape) and `provider.pricing` win.
- `worker/transforms.mjs` — pure prompt compression and failover context relay (`docs/request-optimization.md`).
- `worker/cache.mjs` — canonical cache keys, cosine similarity, the in-memory response cache.
- `worker/proxy.mjs` — dependency-free HTTP CONNECT / SOCKS5 tunneling for VPN routes.
- `worker/diagnostics.mjs` — fetch call/settle/stall tracking, stall probe, active-handle snapshots, throttled 5xx log.
- `worker/request-context.mjs` — AsyncLocalStorage scope per gateway request (id, model, route).
- `worker/orca-agents.mjs` — Orca agent registry and launch integration.
- `worker/webchat/` — DeepSeek/Qwen web-chat transports: `auth.mjs` (Chrome via CDP), `deepseek.mjs` / `qwen.mjs` (protocols), `recovery.mjs`, `session.mjs`, `pow.mjs`, `sidecar.mjs` (synthetic OpenAI responses), `errors.mjs`.
- `tests/` — Node suites: `sidecar.test.mjs` (the main one), `webchat*.test.mjs`, `panel.test.tsx` (`orca/testing`), plus per-module suites.
- `tools/import-legacy-config.mjs` — standalone CCR/OmniRoute converter (both imports are native reimplementations, not runtime dependencies).

## Commands

```bash
# Sidecar and scheduler tests
npm test

# Full plugin tests, including panel rendering tests
orca plugin test .

# Manifest and component validation
npm run validate
orca plugin check .

# Type-check when a TypeScript compiler is available
tsc -p tsconfig.json --noEmit
```

`npm test` does not run the panel tests. Use `orca plugin test .` for UI coverage.

If this checkout is installed as the local plugin:

```bash
orca plugin update local.llm-router
orca plugin restart local.llm-router
```

## Engineering Rules

- Keep the gateway dependency-free. Use Node built-ins and native `fetch`.
- Prefer small native implementations over porting a framework or adding infrastructure.
- Never write provider secrets to config, logs, tests, fixtures, or screenshots. Config stores secret names; values come from Orca's secret store.
- The panel may read a secret only for an explicit user action such as copying or editing a key.
- Keep routing and scheduler logic deterministic and testable without a live HTTP server.
- Logs must be able to name a failure's layer after the fact; everything goes to `orca plugin logs` (stdout/stderr), not only the panel's in-memory log, and an upstream-error record is emitted only after its body has been read. Contract tests: `tests/diagnostics.test.mjs`.
- Preserve existing user config when changing defaults. Normalize missing fields instead of requiring migration.
- Add tests for behavior changes. Use pure functions or injected `fetch` mocks; tests must not require network access.
- Keep panel state compatible with Orca components. Do not introduce custom HTML controls when an Orca component exists.
- Behavior changes update the matching contract doc in the same commit. Details live in `docs/`; only cross-subsystem rules live here.

## Hard Invariants

Cross-subsystem rules an agent must not break even without opening a contract doc.

- A real upstream response passes through verbatim (status, body, `Retry-After`); the router generates a response only when no upstream call was made.
- No upstream call and no usable key: `429`, `type: "router_exhausted"`, `code: "all_keys_exhausted"` (+ `Retry-After` when the earliest mark expires).
- Routes are the **only** cross-provider failover unit; a `provider/model` request retries the same target and never fails over; an unknown chat model is `404 model_not_found`.
- A credential is marked unusable only when the provider says so, and only with an expiry (`auth`: until the key is edited or re-authenticated); an unrecognized 429, a 5xx or a timeout writes no mark and is forwarded verbatim.
- A route's VPN reference is fail-closed: never falls back to a direct connection.
- Compression, context relay and the response cache are opt-in; without them a payload is forwarded byte-identical.
- A preset's base URL and paths follow models.dev (`presetPath` drops the agent-facing version segment); a disabled provider is not routable anywhere.
- Health ranking is per route (`fastest` ranks, `ordered` does not); no global toggle.

## Deliberately Not Ported

Do not add these unless a task explicitly changes the scope:

- MCP/A2A gateway features.
- OmniRoute's full dashboard, PWA, or Electron shell.
- Bandit exploration, speculative hedging, or model-level health/capability fallback.
- SQLite/Redis quota infrastructure.
- Concurrency queues or per-model concurrency limits.
- Budget enforcement beyond visible usage/quota meters.
- Broad upstream rate-limit header intelligence. `Retry-After` and the paired `x-ratelimit-reset-*` / `anthropic-ratelimit-*-reset` counters are read (see `classifyKeyFailure`); budgets, cost accounting and other provider limits are not.

## Docs Index

Read the contract doc before changing the matching code; update it in the same commit when behavior changes.

| Before you touch | Read |
|---|---|
| `worker/sidecar.mjs`, `worker/scheduler.mjs` — routing, keys, failover, usage, migrations | `docs/routing.md` |
| `worker/transforms.mjs`, `worker/cache.mjs` — compression, relay, cache | `docs/request-optimization.md` |
| `src/panel.tsx` — panel behavior | `docs/panel.md` |
| releases, tags, Orca community directory review | `docs/orca-directory-notes.md` |
