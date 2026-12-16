# Verified records are keyed by network and root, and the registry never builds

**Accepted.** These are the founding decisions, taken when verification was extracted from the Miden Playground's API. `MIGRATION.md` maps that API's reads to this one's.

- **A verified record is keyed on the network and the root**: an account's code root or a note's script root, not the account or note id the legacy API used. Every account with that code, and every note with that script, is verified by the one record. A lookup by id asks api-compile for the resource's root first; a lookup by root is one database query and works when api-compile is down.
- **The registry never builds or verifies on its own.** It forwards the project to api-compile and records the answer ([0002](0002-verify-answers-the-root.md), [0003](0003-the-registry-forwards-api-compile-status.md)). api-compile is stateless and has no database, so the toolchain stays away from the data.
- **Only verified records are answered.** The legacy API answered an account's standard components for any account. Here a lookup answers a record or a `404` ([0008](0008-standard-code-is-never-verified.md)).
- **A network is a path segment the registry doesn't check.** The helper tools decide which networks exist ([0014](0014-mainnet-is-served-without-fixtures.md)).

## What the founding PRD proposed and was not built

- **Records per account id and note id**, with the source as two text columns. Replaced by the root key and a `files` map per package.
- **`422` for a failed build and a server-sent event stream of compiler output.** Replaced by [0001](0001-a-failed-build-is-a-200.md) and the `diagnostics` list.
- **A `200` with the existing record when a verification is sent twice.** It answers `409` ([0012](0012-another-source-takes-over-a-playground-record.md) has the one exception).
- **Rate limiting per IP and optional API keys on the write routes.** The rate limit came later, and API keys are deferred ([0016](0016-rate-limiting-and-api-keys.md)).
- **A fresh container per request.** Rejected on its cold start ([0006](0006-build-isolation.md)).
