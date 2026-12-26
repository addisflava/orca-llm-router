# Orca community directory: listing and review notes

These are observed behaviors from tag tests against `stablyai/orca-community-plugins`, not documented policy. The public docs do not explain the `under-review` categories, so verify against `status.json` and the plugin page whenever this matters.

- The directory reads the newest `vX.Y.Z` tag. `version` in `orca-plugin.json` must be plain semver — a leading `v` (e.g. `"v1.3.13"`) is rejected with `version: must be semver` and removes the entry from the catalog until a valid newer tag is published.
- A release with no code delta from the listed release (version/manifest/badge-only changes) can auto-list.
- The directory has `under-review` flags. `code` has been observed for raw HTTP CONNECT / SOCKS5 code (`worker/proxy.mjs`) and for long runs of escaped non-ASCII bytes in a minified bundle. `update` has been observed for certain literal network hosts. These flags mean **a person reviews the release**; they are not a rejection. Do not split literals, remove working code, or otherwise shape a release around the scanner — a hold is resolved by asking the maintainer what was flagged.
- Directory status lives in `status.json`; the installable release and `contentHash` are pinned in `orca-catalog.json` and `releases.lock.json`. The website can serve a stale cached page after the catalog updates.

**For future agents:** if you learn something materially different from these notes (changed directory behavior, a maintainer explanation, or a release that contradicts them), update this file with the tag/version, date, exact `status.json` detail, and evidence. Do not rely on chat history; keep this file current.
