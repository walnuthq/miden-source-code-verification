# The registry's database moves to Cloudflare D1

**Status:** decided 2026-12-21, not started.

The registry stores its records in a managed Postgres that runs all day, reached through Hyperdrive. It moves to D1, Cloudflare's serverless SQLite, which has no idle compute cost. Outside Cloudflare the registry uses a SQLite file. `apps/api-registry` never mentions D1; everything specific to Cloudflare lives in `apps/api-registry-cloudflare`.

The HTTP API doesn't change, except where [Behaviour that changes](#behaviour-that-changes) says so.

## Decisions

Settled with the user. Don't reopen them; if one turns out not to work, stop and say so.

1. **D1 in production.** Cloudflare hosts no Postgres. PlanetScale, sold through its dashboard, runs on AWS or GCP. A container's disk is ephemeral. A SQLite Durable Object has real transactions, but no SQL access from outside, so migrations and imports would need code of ours.
2. **A SQLite file everywhere else**, through `node:sqlite`: compose, local development, tests, self-hosting. One schema, one set of queries and one migrations folder serve both. Postgres support ends.
3. **No storage interface above the queries.** Any store that offers Drizzle's SQLite queries and an atomic batch can plug in. Other SQL dialects can't, and that is accepted: no `RegistryStore` port, no second dialect.
4. **The playground cleanup deletes rows, not `.masp` files.** Today advisory locks, held during the R2 write, keep a cleanup from deleting an artifact a concurrent verification needs. D1 can't hold one. Artifacts are keyed by commitment, so one left behind is harmless.
5. **A short write freeze for the cutover**, with reads served throughout. No dual write.
6. **One Cloudflare API token.** The deploy workflow's `CLOUDFLARE_API_TOKEN` already has D1, Containers and Workers edit on the account. It also applies the migrations.

## Facts about D1 the design rests on

From Cloudflare's documentation, December 2026:

- A row, string or blob holds at most 2,000,000 bytes; a database, 10 GB.
- A statement is at most 100 KB of SQL and 100 bound parameters. Large values must be bound, never inlined.
- There are no interactive transactions: `BEGIN` is refused. `batch()` runs its statements in order in one transaction and commits all or none. A statement that matches no row is a success and rolls nothing back.
- Foreign keys are always enforced. `PRAGMA foreign_keys = off` has no effect; only `defer_foreign_keys` does, and it doesn't stop `ON DELETE CASCADE`.
- Read replication is opt-in. Leave it off: the registry reads what it just wrote.
- Time Travel restores to any minute of the last 30 days.

## Design

### The database interface

`apps/api-registry/src/db` exports a `Database`: Drizzle's SQLite query API with the registry's relations, plus

```ts
/** Runs the statements in order: all of them take effect, or none. */
batch(statements): Promise<results>
```

- `createApp({ db })` takes it, as it takes `maspStore`, and handlers read it from the app. This replaces `requestDbFactory`, `dbScope`, the `AsyncLocalStorage` and the proxy default export. `verifyResource`, the lookups and the cleanup receive it as an argument.
- Without `db`, `createApp` opens the file at `DATABASE_PATH`. The `node:sqlite` implementation turns on WAL and foreign keys, and runs `batch` as `BEGIN IMMEDIATE … COMMIT` without yielding, with a rollback on any error.
- The Node server applies pending migrations at startup, before it listens.
- `node:sqlite` is synchronous in Drizzle and D1 is not. Settle the shared type first: if one `Database` type can't cover both without casts at call sites, keep the cast inside the two factories.

### Schema

`sqlite-core`, with the same four tables, column names, unique indexes, plain indexes and cascading foreign keys.

- **Ids:** `text`, a lowercase UUID from `crypto.randomUUID()`. Text order equals Postgres's `uuid` order.
- **JSON columns:** `text` in JSON mode, with their current types. `readOnly` and `parameters` stay required, with no default.
- **`type`:** `text` with the `TARGET_TYPES` enum, and a `CHECK`.
- **Times:** `integer` in `timestamp_ms` mode, defaulted in code.
- **Required without a default stays so:** `networkId`, for the reason its comment gives.

Delete the Postgres migrations and generate one initial SQLite migration. Keep `drizzle-kit`'s layout, `drizzle/<name>/migration.sql`.

### Recording a verification

In `verifyResource`, after api-compile answers `verified: true`:

1. **Refuse a package whose row wouldn't fit**, before storing anything: `413`, `project too large to record`. Measure the UTF-8 bytes of the row's serialised values against a limit of 1,900,000. The limit is the registry's, whatever the store.
2. **Read** whether the package exists, and whether the record would be refused. A refused record answers its `409` here and stores no artifact. This is a shortcut: the batch decides.
3. **Store the artifact**, under the current timeout. With no package row, always write, since a file left by a cleanup may come from another build of the same commitment. With a row, write only if the store has no file.
4. **Run one batch:**
   1. insert the package, on conflict do nothing;
   2. for an account, insert the account code, on conflict do nothing;
   3. insert the component or note, finding the package and account ids by their keys in subqueries, with today's conflict clause (do nothing, or take over a playground record), returning its id;
   4. delete this commitment's package if nothing references it.
5. **No id from step 4.3 is a `409`.** Step 4.4 is what makes a refused record leave no package.

A failed batch isn't followed by deleting the artifact. `package-lock.ts` goes.

Accepted, and to be said in a comment: a failed or refused verification can leave an unused artifact, and two simultaneous first verifications of one package can keep either build's file.

### The playground cleanup

One batch, in this order: delete the old playground components; delete the old playground notes; delete the account codes with no component; delete the packages nothing references. Use subqueries, never a list of ids, because of the 100 parameters. The counts come from the returned rows. The answer loses `masps`.

Deleting every account code with no component is wider than today, which only looks at those the cleanup emptied. It is sound: a verification creates the code and its component in one batch.

### Reads

- **The account lookup** must not load components with their packages as one nested relational query: SQLite builds the nested JSON as a single value, and a few packages with sources would pass 2 MB. Read the account, then its components joined to their packages as rows. Do the same for the note lookup, whose single package can come near the limit. The lists select only small columns and may stay relational.
- **`countPackageUses`** loses its `::uuid` casts.
- **Cursors** keep their format, microseconds included, so the ones already handed out still parse. The registry now writes `000` as the last three digits and ignores them when it reads. The row comparison `(created_at, id) < (?, ?)` works in SQLite and must keep using the index: check with `EXPLAIN QUERY PLAN`.

### Errors

`hideQueryErrors` keeps its promise for both stores: no SQL, parameter, path or driver message reaches a client. `DatabaseConnectionError` goes if nothing throws it any more.

### Cloudflare

`apps/api-registry-cloudflare`:

- a D1 implementation of `Database`, on `drizzle-orm/d1` and its `batch`, resolved from `env` as the R2 store is;
- a `d1_databases` binding `DB`, with `migrations_dir` `../api-registry/drizzle` and `migrations_pattern` `../api-registry/drizzle/*/migration.sql`;
- no Hyperdrive binding, no connection per request; regenerate `worker-configuration.d.ts`.

The deploy workflow's migration step becomes `wrangler d1 migrations apply <name> --remote` in that package, with the Cloudflare secrets, still before the deploy.

### Compose, scripts, dependencies

- Compose loses `postgres`, `api-registry-migrate` and the Postgres volume; `api-registry` gets a volume for its database file. The Dockerfile loses its `migrate` target and gains the migrations and the data directory, owned by `node`.
- `pg` and `@types/pg` leave `apps/api-registry`. `.env.example` has `DATABASE_PATH`.
- `find-standard-records` and `find-unresolved-records` read production, so they move to `apps/api-registry-cloudflare/scripts` and read D1. Both stay read-only. Ask the user before deleting either instead.

## Behaviour that changes

- `413` `project too large to record`, from the two verification routes. Document it in the OpenAPI comments beside the body-size `413`.
- `503` with `Retry-After` while verifications are paused.
- The cleanup's answer has no `masps`.
- The `.masp` of a package the cleanup deleted can still be downloaded by its commitment.
- `createdAt` and `updatedAt` are unchanged on the wire: they were already written in milliseconds.

## Tests

- **Registry suites run in-process** on a temporary SQLite file per test file, instead of against the compose registry with a `TRUNCATE`. Real verifications still call api-compile on `localhost:8080`. Files that need neither it nor Testnet join `vitest.pure.config.ts`, and so CI: the lists, the cleanup, and `verifyResource` with the fake api-compile.
- **The D1 implementation** is tested in `apps/api-registry-cloudflare` on Wrangler's local D1, with no network, in CI. The behaviour that depends on the store runs there too, from the same cases as on `node:sqlite`: batch rollback, both `409`s, takeover, two verifications at once, the cleanup during a verification, paging, a package near the size limit, and an account whose packages total over 2 MB.
- **Keep every existing case** whose behaviour stands. The ones about locks and artifact deletion change with decision 4: rewrite or delete them, and list them in the PR.

## Delivery

### Before any code: does the data fit?

The user runs this on production, or gives access for it. It is read-only.

```sql
select count(*) as packages,
       pg_size_pretty(pg_database_size(current_database())) as database,
       max(octet_length(files::text) + octet_length(manifest::text)
         + octet_length(read_only::text) + octet_length(parameters::text)) as largest_row
from packages;
select count(*) from verified_accounts_code;
select count(*) from verified_account_components;
select count(*) from verified_notes_script;
```

Stop and tell the user if the largest row is over 1,500,000 bytes.

### PR 1: pausing verifications, on Postgres

When `VERIFICATIONS_PAUSED` is set, the two verification routes and `POST /admin/playground/cleanup` answer `503`, `{ "error": "verifications are paused, retry later" }` and `Retry-After: 60`. The check comes after `cors`, and before the rate limit and the body. On Cloudflare it is a Wrangler secret, so setting or deleting it takes effect without a deploy and survives one. Compose passes it on from the shell. The web-verifier already resends on a `503`; the user checks what the Playground does.

### PR 2: the move

Everything under [Design](#design), plus `scripts/copy-from-postgres.ts` in `apps/api-registry-cloudflare`, with `pg` as a dev dependency there for as long as the script exists. The script:

- reads Postgres in one read-only transaction, and writes D1 with bound values, parents before children. A SQL dump would break the 100 KB statement limit. Try Wrangler's remote bindings with the user's own login first, then D1's REST API;
- refuses a target that isn't empty;
- keeps ids, and truncates times to the millisecond;
- has a `--check` mode that compares counts and a hash of every row, with JSON keys sorted, and exits non-zero on any difference.

Rehearse on a scratch D1 with production's data: migrate, copy, check, then run the Worker on it and compare its reads with production's. Record how long the copy takes: that is the length of the freeze. The user approves creating and deleting any D1 database.

**Merging PR 2 deploys it**, onto whatever the D1 database holds. Don't merge it, and mark it so, before step 4 below.

### Cutover, each step approved by the user

1. Create the production D1 in Western Europe, where api-compile runs, unless Postgres is elsewhere. Put its id in PR 2.
2. Set `VERIFICATIONS_PAUSED`. Wait 10 minutes for verifications under way.
3. Apply the migrations from the PR 2 branch, copy, then `--check`.
4. Merge PR 2 and wait for the deploy.
5. Compare reads: a verified account and a note by root, both lists with a second page, a package's uses, a `.masp`.
6. Delete `VERIFICATIONS_PAUSED`. Confirm with one `POST` of the counter fixture, which should answer `409` and change nothing.

**Rollback:** until step 6, redeploy the previous Worker version; Postgres misses nothing. After it, records verified since must be copied back first. Keep Postgres and Hyperdrive for two weeks.

### PR 3: after two weeks

Remove the copy script and its `pg`. The user takes a last dump, then deletes the Postgres instance, the Hyperdrive resource and the `REGISTRY_DATABASE_URL` secret. This spec becomes an ADR and is deleted.

## Documentation

With PR 2:

- **README:** the architecture, compose, local setup, migration and cleanup sections.
- **`docs/claude/database-migrations.md`:** the new commands, and a warning. For many changes `drizzle-kit` rebuilds a SQLite table: create, copy, drop, rename. On D1 the drop cascades to the child tables, since foreign keys can't be turned off. Never ship a rebuild of `packages` or `verified_accounts_code` without testing it on local D1 with child rows.
- **`docs/claude/registry-backfill.md`:** SQLite can't make a column `NOT NULL` without such a rebuild, so its last step changes. Prefer keeping the column nullable and requiring it in code.
- **`docs/claude/testing.md`, `local-development.md`, `deploys.md`:** what runs where.
- **[ADR 0017](../docs/adr/0017-verified-records-are-listed-by-page.md):** cursors are to the millisecond.

## Done when

- `pnpm check` and the api-registry suites pass, and no file outside the copy script, historical ADRs and this spec mentions Postgres or Hyperdrive as current.
- `apps/api-registry` contains no reference to D1 or Cloudflare bindings.
- `docker compose up -d --build` starts from nothing, and keeps its records across a restart.
- Production serves from D1, the check found no difference, and the Postgres instance is gone.
