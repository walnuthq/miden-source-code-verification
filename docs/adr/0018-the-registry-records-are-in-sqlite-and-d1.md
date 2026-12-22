# The registry's records are in SQLite: D1 in production, a file elsewhere

**Accepted** (2026-12-21, #196). The registry keeps its records in Cloudflare D1 in production and in a `node:sqlite` file everywhere else: compose, local development, tests, self-hosting. One schema, one set of queries and one migrations folder (`apps/api-registry/drizzle`) serve both. `apps/api-registry` depends on nothing of D1 or of Cloudflare's bindings; what is specific to Cloudflare lives in `apps/api-registry-cloudflare`. Postgres support ended with the move.

Until then the records were in a managed Postgres that ran all day, reached through Hyperdrive. D1 has no idle compute cost. The production database is in Western Europe, where api-compile runs. The records moved on 2026-12-21 (#195, #196) under a write freeze of 9 minutes, with reads served throughout; ids were kept and times cut to the millisecond.

## What the design rests on

D1's limits, from Cloudflare's documentation in December 2026:

- A row, string or blob holds at most 2,000,000 bytes; a database, 10 GB; a statement, 100 KB of SQL and 100 bound parameters. Large values are bound, never inlined.
- There is no interactive transaction. `batch()` runs its statements in order in one transaction and commits all or none; a statement that matches no row is a success.
- Foreign keys are always enforced. `PRAGMA foreign_keys = off` has no effect; `defer_foreign_keys` does, but doesn't stop `ON DELETE CASCADE`.
- Time Travel restores to any minute of the last 30 days. Read replication stays off: the registry reads what it just wrote.

## Decisions

- **The database is Drizzle's SQLite database plus `batch`** (`Database` in `apps/api-registry/src/db`): "runs the statements in order: all of them take effect, or none". `createApp({ db })` takes it as it takes `maspStore`. The `node:sqlite` one runs a batch as `BEGIN IMMEDIATE … COMMIT` with nothing awaited in between; the D1 one uses D1's own. The casts the shared type needs stay inside those two factories.
- **No storage interface above the queries.** Any store that offers Drizzle's SQLite queries and an atomic batch can plug in. Another SQL dialect can't, and that is accepted.
- **A verification is recorded in one batch**: insert the package, and for an account its code, on conflict do nothing; insert the component or note, finding its parents by subquery, with the takeover clause of [ADR 0012](0012-another-source-takes-over-a-playground-record.md), returning its id; delete this package if nothing references it. No id back is the `409`. A read before the batch answers that `409` early, so a refused record stores no artifact; the batch decides. The artifact is stored before the batch: always when the package has no row, since a file a cleanup left may come from another build of the same commitment, and only if the store has none when it has a row.
- **A package whose row wouldn't fit is refused** before anything is stored: `413`, `project too large to record`, past 1,900,000 bytes of serialised values. The limit is the registry's, whatever the store.
- **The playground cleanup deletes rows, not `.masp` files.** Postgres advisory locks, held during the artifact write, kept a cleanup from deleting an artifact a concurrent verification needed; D1 can't hold one. Artifacts are keyed by commitment, so one left behind is harmless: it can still be downloaded, and a later verification writes it again. The cleanup is one batch of four deletes, by subquery and never by a list of ids because of the 100 parameters, and answers without `masps`. It deletes every account code with no component, not only those it emptied: a verification creates a code and its component in one batch, so none is ever waiting for one. A failed or refused verification can likewise leave an unused artifact, and two simultaneous first verifications of one package can keep either build's file.
- **The lookups by id and by root read joined rows, not nested JSON**: SQLite builds a nested relational result as a single value, and a few packages with their sources would pass 2 MB. An account and its components come from one statement, so a cleanup can't fall between two reads and answer an account with no component.
- **Times are whole milliseconds, ids are lowercase UUIDs as text**, both made in code. As text the ids sort as Postgres's `uuid` did, and the times are unchanged on the wire, which was already to the millisecond. Cursors keep their microsecond format ([ADR 0017](0017-verified-records-are-listed-by-page.md)).
- **No SQL, parameter or driver message reaches a client**, on either store: `hideQueryErrors` hides a failed query and a failed batch (`DatabaseBatchError`) alike.
- **The deploy applies the migrations** with `cf d1 migrations apply`, before `cf deploy` (Wrangler until the Workers moved to `cf`, 2026-12-22). One Cloudflare API token does both: the deploy workflow's, which needs D1 Edit. A self-hosted registry applies them to its file as it starts.
- **`VERIFICATIONS_PAUSED` stays**: the pause built for the move answers `503` with `Retry-After` on the verification routes and the cleanup, for any later maintenance that must find the records unchanged (README, "Pausing verifications").

## Consequences

- A table rebuild in a migration deletes the rows that reference the table, on D1 and on the file alike. `docs/claude/database-migrations.md` says how to check one.
- A batched join whose tables share a column name fails on D1, which answers batched rows by column name, and works on the file. A batched read needs a case that runs on both stores (`apps/api-registry/__tests__/cases`).
- The store-dependent tests run twice, on a SQLite file and on Wrangler's local D1, from the same cases, in CI. The registry suite runs in process and no longer needs a database service.
- R2 only grows: nothing deletes an artifact.
- There is no way back to Postgres: the copy script is gone (it is in #196's history) and the Postgres instance, its Hyperdrive config and the `REGISTRY_DATABASE_URL` secret go once a last dump is taken. To undo a bad write, D1's Time Travel is the tool.
- A self-hosted registry that ran on Postgres starts on an empty file; nothing migrates its records.

## Considered Options

- **Postgres elsewhere.** Cloudflare hosts none; PlanetScale, sold through its dashboard, runs on AWS or GCP.
- **SQLite in a container.** A container's disk is ephemeral.
- **A SQLite Durable Object.** It has real transactions, but no SQL access from outside, so migrations and imports would need code of ours.
- **Dual writes during the move.** A short write freeze, with reads served throughout, was chosen instead.
