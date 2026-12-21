# The registry's records are in SQLite: D1 in production, a file elsewhere

**Accepted** (2026-12-21). The registry keeps its records in Cloudflare D1 in production and in a `node:sqlite` file everywhere else: compose, local development, tests, self-hosting. One schema, one set of queries and one migrations folder (`apps/api-registry/drizzle`) serve both. `apps/api-registry` never mentions D1; what is specific to Cloudflare lives in `apps/api-registry-cloudflare`. Postgres support ended with the move.

Until then the records were in a managed Postgres that ran all day, reached through Hyperdrive. D1 has no idle compute cost. The records moved on 2026-12-21 (#195, #196) under a write freeze of 9 minutes, with reads served throughout: 11 packages, 8 account codes, 9 components and 3 notes, copied with their ids, their times cut to the millisecond.

## What the design rests on

D1's limits, from Cloudflare's documentation in December 2026:

- A row, string or blob holds at most 2,000,000 bytes; a statement, 100 KB of SQL and 100 bound parameters.
- There is no interactive transaction. `batch()` runs its statements in order in one transaction and commits all or none; a statement that matches no row is a success.
- Foreign keys are always enforced, and can't be turned off for a migration.
- Time Travel restores to any minute of the last 30 days. Read replication stays off: the registry reads what it just wrote.

## Decisions

- **The database is Drizzle's SQLite database plus `batch`** (`Database` in `apps/api-registry/src/db`): "runs the statements in order: all of them take effect, or none". `createApp({ db })` takes it as it takes `maspStore`. The `node:sqlite` one runs a batch as `BEGIN IMMEDIATE … COMMIT` with nothing awaited in between; the D1 one uses D1's own. The casts the shared type needs stay inside those two factories.
- **No storage interface above the queries.** Any store that offers Drizzle's SQLite queries and an atomic batch can plug in. Another SQL dialect can't, and that is accepted.
- **A verification is recorded in one batch**: insert the package, and for an account its code, on conflict do nothing; insert the component or note, finding its parents by subquery, with the takeover clause of [ADR 0012](0012-another-source-takes-over-a-playground-record.md), returning its id; delete this package if nothing references it. No id back is the `409`. A read before the batch answers that `409` early, so a refused record stores no artifact; the batch decides.
- **A package whose row wouldn't fit is refused** before anything is stored: `413`, `project too large to record`, past 1,900,000 bytes of serialised values. The limit is the registry's, whatever the store.
- **The playground cleanup deletes rows, not `.masp` files.** Postgres advisory locks, held during the artifact write, kept a cleanup from deleting an artifact a concurrent verification needed; D1 can't hold one. Artifacts are keyed by commitment, so one left behind is harmless: it can still be downloaded, and a later verification writes it again. The cleanup is one batch of four deletes and answers without `masps`. A failed or refused verification can likewise leave an unused artifact, and two simultaneous first verifications of one package can keep either build's file.
- **Lookups read joined rows, not nested JSON**, in one statement: SQLite builds a nested relational result as a single value, and a few packages with their sources would pass 2 MB.
- **Times are whole milliseconds, ids are UUIDs as text**, both made in code. Cursors keep their microsecond format ([ADR 0017](0017-verified-records-are-listed-by-page.md)).
- **The deploy applies the migrations** with `wrangler d1 migrations apply --remote` and the deploy token, before `wrangler deploy`. A self-hosted registry applies them to its file as it starts.
- **`VERIFICATIONS_PAUSED` stays**: the pause built for the move answers `503` with `Retry-After` on the verification routes and the cleanup, for any later maintenance that must find the records unchanged.

## Consequences

- A table rebuild in a migration deletes the rows that reference the table, on D1 and on the file alike. `docs/claude/database-migrations.md` says how to check one.
- A batched join whose tables share a column name fails on D1, which answers batched rows by column name, and works on the file. A batched read needs a case that runs on both stores (`apps/api-registry/__tests__/cases`).
- The store-dependent tests run twice, on a SQLite file and on Wrangler's local D1, from the same cases, in CI. The registry suite runs in process and no longer needs a database service.
- R2 only grows: nothing deletes an artifact.
- A self-hosted registry that ran on Postgres starts on an empty file; nothing migrates its records.

## Considered and rejected

- **Postgres elsewhere.** Cloudflare hosts none; PlanetScale, sold through its dashboard, runs on AWS or GCP and still costs while idle.
- **SQLite in a container.** A container's disk is ephemeral.
- **A SQLite Durable Object.** It has real transactions, but no SQL access from outside, so migrations and imports would need code of ours.
- **Dual writes during the move.** A short freeze was enough for records this few.
