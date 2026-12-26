# Observability Contract

Contract for `worker/diagnostics.mjs` and `worker/request-context.mjs`.

Logs must be able to name a failure's layer after the fact. A stalled fetch logs `fetch:stalled` once per request (with pending count and active handles), then a `fetch:probe` line whose `dns/tcp/sameHost/neutral` results separate resolver, network, one-origin pool, and global fetch failures; `fetch:pending` repeats while anything is in flight. Per-request lines carry `req=`/`model=` from `worker/request-context.mjs`.

`request failed` lines for 5xx, 429 and the legacy 420 add the provider's own error `code`/`type`/`status`/`reason` read from the body (OpenAI `insufficient_quota`, Anthropic `enforced_spend_limit_reached`, DashScope `Throttling.AllocationQuota`, Gemini `RESOURCE_EXHAUSTED` + `RATE_LIMIT_EXCEEDED`), the allowlisted `x-ratelimit-*` / `anthropic-ratelimit-*` headers, and a capped, token-redacted excerpt of the body; they are throttled. A record for an upstream error status is emitted only after its body has been read, so the durable line can name why the provider refused. It never records paths, queries or request headers.

All of it goes to `orca plugin logs` (stdout/stderr), not only the panel's in-memory log.
