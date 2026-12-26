# Opt-in Request Optimization

Contract for `worker/transforms.mjs` and `worker/cache.mjs`.

Compression, context relay, and the response cache are supported, but only as explicit opt-ins. All three default to `false` and a config without the new blocks must forward byte-identical payloads.

- Compression and relay are pure functions in `worker/transforms.mjs`; cache keys, similarity, and storage are in `worker/cache.mjs`. The sidecar clones the body before transforming it.
- Compression modes: `lite` (ANSI + whitespace), `standard` (+ cap old plain-text tool output), `aggressive` (+ shorten old turns). Never edit fenced code, inline code, URLs, whole JSON payloads, tool-call arguments, images, the system prompt by default, or the most recent `keepRecentMessages` turns.
- Context relay is deterministic. It applies only when the chain moves to another target by default (`trigger: "failover"`), or on request size (`"both"`), or always (`"always"`). It never calls a model. Keep the system prompt and recent turns intact.
- The response cache is scoped by client protocol, stream mode, and resolved provider/model. Exact mode keys a canonical body hash (ignoring only `stream`); semantic mode compares embeddings only within the same scope, and only when generation settings such as temperature, max tokens, stop sequences, response format, and tools also match. Skip tools, images, and requests above `maxTemperature` by default.
- Cache storage is process-local and TTL-bounded. Replaying an exact hit must not call the chat key scheduler or upstream; semantic lookups may call only the configured embedding provider. Log hits with `cache: "hit"` (or `"semantic-hit"`), count avoided cost in `stats.cacheSavedCost`, and do not invent provider cost.
- Per-request overrides: `x-router-compression: off` disables compression; `x-router-cache: off` bypasses the cache. Emit `x-router-compression`, `x-router-context-relay`, and `x-router-cache` response headers when active.
- Semantic embeddings use one operator-selected OpenAI-compatible provider/model through the normal key pool. Any embedding failure must silently degrade to exact matching, never fail the request.
