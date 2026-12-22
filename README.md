# Miden Source Code Verification

![The web-verifier UI — the "Verify Accounts & Notes" form for submitting a resource ID and source directory](assets/web-verifier.png)

Miden Source Code Verification is a set of self-hostable services for verifying that on-chain Miden accounts and notes correspond to specific Miden Assembly (MASM) source projects.

## Architecture overview

A small set of services that can be deployed independently or together:

1. **Compilation & Verification API** (`apps/api-compile`) — stateless, Node with four Rust helper tools in a container. Assembles a MASM project into a package and checks it against an on-chain account/note.
2. **Verified Accounts & Notes Registry API** (`apps/api-registry`) — stateful, Node.js + SQLite. Delegates compilation to (1) and persists verified results: in a SQLite file when self-hosted, in Cloudflare D1 (SQLite too) in production.
3. **Accounts & Notes Verifier UI** (`apps/web-verifier`) — a static Vite/React webapp where a user submits a resource ID plus a source directory to verify; talks to (2). From the selected directory it uploads every `miden-project.toml` and `*.masm` file, skipping `target/` and hidden folders, and refuses a Rust project (a `Cargo.toml` with no `miden-project.toml`). Verifications it submits are recorded with the source `web-verifier`.
4. **Verified Accounts & Notes Viewer UI** (`apps/web-viewer`) — a server-rendered React Router (Vite) webapp for browsing verified results, talking to (2). Its home page lists the accounts and notes recently verified on the selected network (the Miden Playground's left out), a page at a time, under a form that opens a resource by its ID. Each verified account or note gets a page (`/{networkId}/verified-accounts/{accountId}`, `/{networkId}/verified-notes/{noteId}`) with its verification status and, for every verified package, its details (commitment, procedures, dependencies, when and from which client it was verified) and a browsable, downloadable copy of its source code. A listed record is known by its root, so it links to a page by root (`/{networkId}/verified-accounts/code/{code}`, `/{networkId}/verified-notes/script/{script}`), which shows the same packages; an account's can't tell how much of the code they cover. Each package has a page too (`/packages/{commitment}`), with its details, its `.masp` download and how many verified accounts and notes use it on each network.

The registry never compiles or verifies on its own; it always delegates to the Compilation API and persists the result. This keeps the tools that parse untrusted projects apart from the database tier.

Verified results are keyed by the network plus the resource's on-chain **code** — an account's code root or a note's script root — rather than by a specific account/note ID. So once any resource with a given code has been verified on a network, every other account or note on that network sharing that same code resolves as verified too, without needing to re-submit its source. A code root is only meaningful within the network it was read from, so records never cross networks: the same code verified on `mtst` and on `mdev` is two records.

That `(networkId, code)` pair is the registry's real key, so it's addressable directly: `GET /v1/{networkId}/verified-accounts/code/{code}` and `GET /v1/{networkId}/verified-notes/script/{script}` return a record with a single database query and no on-chain lookup. The id-keyed reads (`GET /v1/{networkId}/verified-accounts/{accountId}`, `GET /v1/{networkId}/verified-notes/{noteId}`) are convenience resolvers on top: they ask the Compilation API for the resource's code first, then serve the same record with the queried id echoed back. Callers that already know the code should use the code-keyed endpoints — one less API call per read.

`GET /v1/{networkId}/verified-accounts` and `GET /v1/{networkId}/verified-notes` list a network's verified records, newest first, as `{ items, nextCursor }`:

- `limit` is the page's size, from 1 to 100, 20 by default. `cursor` is the previous page's `nextCursor`, which is `null` on the last page. `package` is a package commitment, to list only the records that use that package. An invalid one answers `400`.
- An item has the record's root, date and source, and its packages' names, types and commitments, without their sources. An account shows its first 16 components, each with its own source, and a `componentCount`.
- The Miden Playground's records are never listed ([ADR 0017](docs/adr/0017-verified-records-are-listed-by-page.md)).
- A page may be cached for a minute, and the lists have a [rate limit](#rate-limiting), separate from the one on verifications.

`GET /v1/packages/{commitment}` answers what a package is, without its sources, and how many verified accounts and notes use it on each network (`usedBy`). It has no network, since a package is the same on all of them. The records themselves come from the lists, with `package`. The Playground's records aren't counted, so `usedBy` is empty for a package that only they use. The answer may be cached for a minute, and shares the lists' rate limit.

The networks served are Testnet (`mtst`, the default), Devnet (`mdev`) and Mainnet (`mm`), each with its own client store in `miden-import` and `miden-verifier`. `mlcl` reaches a node on localhost and works only when api-compile runs on the host. Mainnet is currently Miden's invite-only **Partner Mainnet**, which will be reset before public mainnet. After the reset, `mm` code and script roots, and the MASPs, stay valid, but the account and note IDs verified there no longer exist on-chain, so lookups by ID fail. Reading Mainnet needs no invite code. Only account creation is gated, so most accounts verified there are network accounts.

### Compiling: queue, timeouts and diagnostics

- **Projects are MASM projects.** A project is a `miden-project.toml` with a `[package]` at its entrypoint, and its modules, which `miden-assemble` assembles into one dev package (with debug info) in some 20 ms. The debug info names each source by its path in the project (`counter-contract/counter_contract.masm`, the key of its file in `files`), not where the server wrote it, so the same project always gives the same bytes. A project with a `Cargo.toml` at its entrypoint is a Rust project, which is no longer built: `POST /compile` and `POST /verify` answer `400` with ``Rust projects are no longer verified. Miden projects are written in MASM: upload a `miden-project.toml` project. If you use the `miden verify` CLI, upgrade to 0.8.0 or later.``, and the registry answers the same: `miden-verify` 0.7.0 and earlier upload Rust projects and print it as is. `masm`, `warmLockfile` and `debug` in a request are ignored. `apps/api-compile/examples` holds the counter, with a note and a transaction script that call it through a path dependency and a component that reads it through a foreign call, and the Miden Bank from the playground: the bank component, the transaction script that initializes it, and its deposit and withdrawal-request notes. `apps/api-compile/miden-standards` is a verbatim copy of the standard components and notes.
- **A few builds at once.** A build runs none of the project's code ([ADR 0007](docs/adr/0007-masm-builds-run-no-project-code.md)), so builds share nothing on disk: 4 run at once and 16 more wait (`ASSEMBLE_CONCURRENCY`, `ASSEMBLE_QUEUE_SIZE`); past that, `POST /compile` and `POST /verify` answer `503` with `Retry-After: 30`. A request whose client disconnects leaves the queue, or has its tools stopped. Imports have a queue of their own: 4 run at once and 16 more wait (`IMPORT_CONCURRENCY`, `IMPORT_QUEUE_SIZE`); past that `GET /{networkId}/import/{resourceId}` answers the same `503`. The helper tools run as the `api` user, which owns the client stores (`/cache/stores`); the image has no setuid binaries and caps processes at 4096 per user.
- **Every step is time-limited.** Each tool gets 30 s, and one request gets 45 s for all of its tools together (`ASSEMBLE_DEADLINE_MS`), answered with a `504` past that: assembling takes milliseconds, so most of it is for the verifier, which reads the resource from its network. On Cloudflare, the Worker in front of the container also gives up with a `504` after 90 s for `GET /`, 120 s for imports and 120 s for compiles, each of which allows for a cold start. The registry itself gives up on an import after 120 s and on a verification after 150 s, with a `504`.
- **The files come back as sent.** A successful `POST /compile` or `POST /verify` returns `files`, the project as sent, which the registry stores with each new package.
- **A failed build is an answer.** `POST /compile` answers `200` either way: `built: true` with the package, or `built: false` with only the assembler's report, since the diagnostics are what a compile client is after. The report comes twice: `diagnostics`, a list of `{ severity, message, file?, line?, column?, length?, label?, help? }` with paths relative to the project root, on both outcomes; and `stderr`, the report as the assembler renders it. `stdout` is empty. Every answer has `builtWith`, the versions the assembler was built with. `POST /verify` answers a project that doesn't build with a `400` and the rendered report as `error`, and no `diagnostics`: without a package, it has nothing to check.
- **The root comes back with a verification.** `POST /verify` returns `root`, the account code root or note script root the verifier read on chain, so the registry records a verification from that one read instead of importing the resource again.
- **A verified project holds its code.** MASM can invoke a procedure by its MAST root alone. `POST /verify` answers `400`, naming the roots, when the package matches the resource but invokes a procedure whose code is neither in the project (its own or a path dependency's) nor in the core, protocol, kernel and standards packages `miden-assemble` links ([ADR 0015](docs/adr/0015-a-verified-project-holds-its-code.md)). Adding the project that defines the procedure as a path dependency resolves it. `POST /compile` builds such a project as before.
- **Timings in the answer.** `POST /compile` answers with a `Server-Timing` header: how long, in ms, the build spent on `assemble`, `tools` (reading the package) and `cleanup`. The rest of the request time is the queue, the network and a container waking up.
- **Nothing is left behind.** Each request's copy of the project and its package are deleted before it is answered. On `SIGTERM`, api-compile stops taking requests, finishes the ones in flight, then exits.
- **Outages are reported as outages.** When api-compile is unreachable, busy or too slow, the registry answers `502`, `503` (keeping `Retry-After`) or `504`, instead of a `500`, or a `404` on the id-keyed reads. It answers a `503` of its own while its verifications are [paused](#pausing-verifications). The web-verifier retries a `503` up to 3 times, showing a countdown, and the web-viewer shows a `502`–`504` as a temporary error rather than as "not verified".
- **Verifications are limited per client.** The registry's two `POST` routes can answer `429` with `Retry-After`, before they read the body, once one client address has requested too many verifications ([ADR 0016](docs/adr/0016-rate-limiting-and-api-keys.md)). The two lists and the package lookup share a separate limit ([ADR 0017](docs/adr/0017-verified-records-are-listed-by-page.md)). Other reads and api-compile are not limited. The web-verifier shows the `429` and doesn't resend the request. See [Rate limiting](#rate-limiting) for the settings.
- **"Not found" means not found.** `miden-import` and `miden-verifier` exit with `2` when the request can never succeed (the resource isn't on-chain or is private, the ID is invalid, the networks don't match, the package can't be read) and with `1` for anything a retry may fix (a node or RPC error, a store error). api-compile's `GET /:networkId/import/:resourceId` answers `404` only for exit `2`, and `502` for any other failure, including the tool timeout and a run that exited `0` without printing its result. `POST /verify` answers `400` and `502` for the same two cases. A transient failure therefore reaches registry clients as a `502`, not as a missing record.

### Debug info

A MASM package carries its debug info, which names a call trace's frames by their source location: its dev and release assemblies have the same procedure roots and commitment, so the one package it verifies with is the one to debug with. The registry serves no separate debug build.

### Read-only procedures

`miden-package-metadata` also tells whether each procedure a package exports is read-only, by walking its MAST (see `read_only.rs`): `true` when nothing it can reach changes state, `false` when something can, `null` when it can't be told (a dynamic call, a direct syscall, or a procedure from another package). `POST /compile` and `POST /verify` return it as `readOnly`, keyed by export path. The registry stores it with each package when it is verified, and doesn't recompute it when `read_only.rs` changes. The web-viewer badges each read-only procedure, or one it can't tell, in the package's procedures.

It also tells whether each exported procedure can make a foreign procedure invocation (see `foreign_calls.rs`): `true` when `miden::protocol::tx::execute_foreign_procedure` is reachable, `false` when it isn't and everything reachable could be followed, `null` when it wasn't found but something couldn't be followed (a dynamic call, a procedure from another package, or an export whose root isn't in the package's forest). Which foreign account or procedure is called isn't recoverable. `POST /compile` and `POST /verify` return it as `callsForeign`, keyed by export path, for every package kind; the registry doesn't store it. The Playground uses it to refuse simulating a procedure that makes a foreign call.

It also names each exported procedure's parameters (see `source_parameters.rs`), which a manifest's signature types but doesn't name. The tool reads them from the project's MASM source, as the assembler parses it: `[{ "name": "amount", "type": "felt" }, …]`, as the source spells them. `POST /compile` and `POST /verify` return them as `parameters`, keyed by export path, for every package kind. An export is listed only when its procedure has as many named parameters as its signature, so the two pair by index; a source that can't be read leaves the key out. The registry stores them with each package, and the web-viewer writes each procedure's signature from them.

### Storage schemas

A MASM package has no storage schema and no note storage schema, so api-compile returns neither and the registry stores none.

### Account procedures

For a note or a transaction script, `miden-package-metadata` also lists the account procedures it calls, by walking its MAST from its entry procedure (see `account_procedures.rs`): the digests of the procedures it reaches with a `call` that isn't a `syscall`, which the code of an account it runs against must have. `null` when that can't be told, mostly because a dynamic call is reachable. `POST /compile` and `POST /verify` return it as `accountProcedures`, absent for other kinds of package. The Playground uses it to offer only the accounts a script can run against. The registry doesn't store it.

### Miden toolchain

api-compile targets the Miden **0.19** protocol: `miden-assemble` is built on `miden-assembly` 0.36 and `miden-protocol` 0.19, and the other helper tools on `miden-client 0.19.2` and the same VM crates. Verification compares the procedure roots a project assembles to with the on-chain code, and another assembler version can produce different roots, so code deployed with another toolchain may not verify.

To move to a new toolchain, bump the Miden pins in `[workspace.dependencies]` of `apps/api-compile/crates/Cargo.toml` (every helper crate takes them from there), then re-check `packages/utils/src/manifest.ts`, which documents the JSON `miden-package-metadata` prints, and the examples, which must still assemble. Bump `miden-protocol`, `miden-standards` and `miden-core-lib` with the VM: `miden-package-metadata`'s `read_only.rs` classifies each `miden::protocol` procedure as read-only or state-changing by name, and its tests fail until a procedure the new protocol adds is classified.

## Repository layout

This is a [pnpm](https://pnpm.io) workspace monorepo (`pnpm-workspace.yaml`). Each service is a package under `apps/`:

| Path                  | Service                                                                                              | Port   | Stack                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------- |
| `apps/api-compile`    | Compilation & Verification API                                                                       | `8080` | Node + Rust helper tools in a container                                    |
| `apps/api-registry`   | Registry API                                                                                         | `8081` | Express + Drizzle/SQLite                                                   |
| `apps/web-verifier`   | Verifier UI                                                                                          | `5173` | Vite + React SPA (served by nginx in Docker)                               |
| `apps/web-viewer`     | Viewer UI                                                                                            | `5174` | React Router (Vite) with server rendering (`react-router-serve` in Docker) |
| `apps/api-docs`       | OpenAPI / Swagger UI docs                                                                            | `8082` | Generated from `api-registry` annotations                                  |
| `apps/status-page`    | Public service status page                                                                           | `4173` | Vite + React SPA; probed at build time                                     |
| `apps/*-cloudflare`   | Cloudflare Workers deploy wrappers                                                                   | —      | Opt-in; wrap the matching service                                          |
| `packages/ui`         | Shared design system (shadcn `base-lyra`)                                                            | —      | Used by `web-verifier`, `web-viewer` and `status-page`                     |
| `packages/utils`      | Shared utilities (opening a project, networks, Resource ID parsing, compiled package manifest types) | —      | Used by the API services, `web-verifier` and `web-viewer`                  |
| `packages/test-utils` | Shared test helpers                                                                                  | —      | Used by the API test suites                                                |

Every package is named `miden-source-code-verification-<dir>` (e.g. `miden-source-code-verification-web-verifier`) — that's the value `pnpm --filter` expects.

## Getting started

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) with Compose v2 (`docker compose`, BuildKit enabled by default).
- For host-side development (optional): [Node.js](https://nodejs.org) 26 and [pnpm](https://pnpm.io). Node 26 doesn't bundle corepack, so install it first: `npm install -g corepack@0.36.0 && corepack enable`.

### Run the full stack

From the repository root:

```bash
docker compose up --build
```

This builds and starts everything in the right order:

1. **api-compile** (`http://localhost:8080`) — compilation & verification API.
2. **api-registry** (`http://localhost:8081`) — the registry API, started only after `api-compile` is healthy. Its database is a SQLite file on a volume, which it creates and migrates as it starts.
3. **web-verifier** (`http://localhost:5173`) — the verifier UI, started only after `api-registry` is healthy.
4. **web-viewer** (`http://localhost:5174`) — the viewer UI for browsing verified accounts and notes, started only after `api-registry` is healthy.

No `.env` files are required — the compose file ships sensible dev defaults.

> **First build is slow.** `api-compile`'s image compiles its Rust helper tools, so the initial build can take tens of minutes. Subsequent builds are cached and fast.

Once it's up, **open http://localhost:5173** to use the verifier and **http://localhost:5174** to browse verified accounts and notes, and/or hit the APIs directly:

```bash
curl http://localhost:8080/   # api-compile
curl http://localhost:8081/   # api-registry
```

The verifier UI calls the registry at `http://localhost:8081` by default; you can point it elsewhere at runtime via the in-app **Settings** dialog.

### Stop

```bash
docker compose down       # stop the stack
docker compose down -v    # also wipe the database and the stored packages
```

### Develop a service outside Docker (optional)

Run the parts you're _not_ editing in Docker, and the one you _are_ editing on the host. Install once at the root:

```bash
pnpm install
```

**Verifier UI (`web-verifier`).** Start the backend in Docker, then the Vite dev server on the host:

```bash
docker compose up -d api-registry   # also starts api-compile
pnpm --filter miden-source-code-verification-web-verifier dev   # http://localhost:5173
```

**Viewer UI (`web-viewer`).** The React Router dev server renders pages on the server with hot reload. Pages are rendered from the registry, which the server reads from `API_REGISTRY_URL` (default `http://localhost:8081`, the compose stack's registry):

```bash
docker compose up -d api-registry   # also starts api-compile
pnpm --filter miden-source-code-verification-web-viewer dev   # http://localhost:5174
```

**Registry API (`api-registry`).** It needs api-compile reachable, so start that first:

```bash
cp apps/api-registry/.env.example apps/api-registry/.env   # then edit as needed
docker compose up -d api-compile
pnpm --filter miden-source-code-verification-api-registry dev
```

(The defaults in `.env.example` expect api-compile on `localhost:8080`, matching the compose stack above. The records go to the SQLite file `DATABASE_PATH` names, `.data/registry.sqlite` by default, which the registry creates and migrates as it starts.)

### Useful commands

Run from the repository root — each fans out across every workspace package:

```bash
pnpm test         # run all test suites (Vitest)
pnpm lint         # oxlint + oxfmt check
pnpm format       # apply oxlint fixes and oxfmt
pnpm typecheck    # type-check every package, tests included
pnpm build        # build every package
pnpm check        # what the Check workflow runs: lint, typecheck, and only the suites that need no server
```

> `pnpm test` also runs the `api-compile` and `api-registry` suites. The first calls the service on `localhost:8080`; the second runs the registry in process on a temporary SQLite file, and calls that same api-compile. Both read fixtures on Miden Testnet: start the stack first (`docker compose up -d --build`). `pnpm check` needs nothing running.

## API documentation

Interactive OpenAPI (Swagger UI) docs for the **Registry API** are published live at:

**https://walnuthq.github.io/miden-source-code-verification/**

The docs are generated from the `api-registry` route annotations by the `api-docs` app and deployed to GitHub Pages. To preview them locally:

```bash
pnpm --filter miden-source-code-verification-api-docs dev   # serves the docs at http://localhost:8082
```

## Status page

Liveness of the four deployed services, and the `/` payloads of the two APIs, are published at:

**https://walnuthq.github.io/miden-source-code-verification/status/**

Checks run every 30 minutes from GitHub Actions and the page is a snapshot of the
last run — see `apps/status-page`. Both it and the API docs are published to
GitHub Pages by the single `Deploy Pages` workflow.

## Deployment

The services run anywhere Docker does — see the `Dockerfile` in each `apps/*` service (including `apps/web-verifier`, which builds to a small nginx image).

A merge to `main` deploys the changed services through the `deploy-*.yml` workflows; `pnpm watch-deploy <pr-number | sha>` follows a merge's runs and the api-compile container rollout to the end without touching production.

A [Cloudflare Workers](https://workers.cloudflare.com) deployment path is also provided via dedicated, opt-in packages:

```bash
pnpm --filter miden-source-code-verification-api-compile-cloudflare cf:deploy
pnpm --filter miden-source-code-verification-api-registry-cloudflare cf:deploy
pnpm --filter miden-source-code-verification-web-verifier-cloudflare cf:deploy
pnpm --filter miden-source-code-verification-web-viewer-cloudflare cf:deploy
```

These wrap the vendor-neutral services; deleting them removes Cloudflare with no impact on the core apps. api-compile runs as a single Cloudflare Container (`maxInstances: 1`, instance type `basic`: 1/4 vCPU, 1 GiB of memory, 4 GB of disk), set in `apps/api-compile-cloudflare/cloudflare.config.ts`. On push to `main`, a dedicated workflow per service deploys it automatically — and only when that service is affected:

- `.github/workflows/deploy-api-compile-cloudflare.yml`
- `.github/workflows/deploy-api-registry-cloudflare.yml`
- `.github/workflows/deploy-web-verifier-cloudflare.yml`
- `.github/workflows/deploy-web-viewer-cloudflare.yml`

Each runs only when its own `apps/<service>/**` or `apps/<service>-cloudflare/**` paths change (or a shared `pnpm-lock.yaml` / `pnpm-workspace.yaml`), so an unrelated change never redeploys every service. Each can also be triggered manually via `workflow_dispatch`, and all require the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets.

Each is configured in its `cloudflare.config.ts` and deployed with Cloudflare's `cf` CLI, which builds it with Wrangler (`wrangler.config.ts` holds the build settings).

The api-compile workflow caches the container image's layers in the GitHub Actions cache, so a deploy that leaves the helper tools' crates untouched skips their compiles. `cf`'s own `docker build` takes no cache flags, so the workflow first builds the image on a Buildx builder from that cache, then points `cf` at the same builder (`BUILDX_BUILDER`). The first run after the cache is empty or evicted (unused for 7 days, or over the 10 GB repository cap) builds from scratch.

### Database migrations

The registry has one set of Drizzle migrations (`apps/api-registry/drizzle`), in SQLite's dialect. A self-hosted registry applies the pending ones to its SQLite file each time it starts. In production the records are in the D1 database `miden-source-code-verification-registry`, bound to the Worker as `DB`: the api-registry workflow applies the pending migrations to it (`cf d1 migrations apply`, with the Cloudflare token, which needs the D1 Edit permission), then deploys the Worker. A migration that fails stops the deploy.

Until the deploy finishes, and for longer if it fails, the Worker still running is the previous version, on the new schema. So each migration must keep working with the code already deployed. Adding a table, or a column that is nullable or has a default, is safe. Renaming or dropping something takes two releases: first ship code that no longer uses it, then the migration that removes it. For many other changes SQLite has to rebuild the table, which on D1 deletes the rows of the tables that reference it: see `docs/claude/database-migrations.md` before shipping one.

Generate migrations with `pnpm --filter miden-source-code-verification-api-registry db:generate` and commit them with the schema change. Don't change the production database by hand: it bypasses the migrations table the workflow relies on. D1 can go back to any minute of its last 30 days (`cf d1 time-travel restore`).

### Rate limiting

The registry limits how many verifications one client address may request, and, counted separately, how many pages of the lists and packages it may read; an IPv6 address counts as its /64. The other reads have no limit. A self-hosted registry has neither limit until `VERIFY_RATE_LIMIT` or `READ_RATE_LIMIT` is set:

| Variable                           | Default | Meaning                                                                |
| ---------------------------------- | ------- | ---------------------------------------------------------------------- |
| `VERIFY_RATE_LIMIT`                | `0`     | Verifications per window and client address; `0` is no limit           |
| `VERIFY_RATE_LIMIT_WINDOW_SECONDS` | `60`    | The window                                                             |
| `READ_RATE_LIMIT`                  | `0`     | Pages and packages read per window and client address; `0` is no limit |
| `READ_RATE_LIMIT_WINDOW_SECONDS`   | `60`    | The window                                                             |
| `TRUST_PROXY_HOPS`                 | `0`     | How many reverse proxies stand in front of the registry                |

Behind a reverse proxy, set `TRUST_PROXY_HOPS` with the limits: at `0` every client has the proxy's address, so all of them share one budget. Set higher than the real number, it lets a client forge its address. The count is in memory, so several registry processes each keep their own.

On Cloudflare the limits are 30 verifications and 60 pages or packages per 60 seconds, set by the same variables in `apps/api-registry-cloudflare/cloudflare.config.ts`, and a Durable Object per address and limit keeps the count. `TRUST_PROXY_HOPS` stays unset there. A Worker that calls the registry for its users passes each one's address as `x-real-ip`, which Cloudflare honours only within the same zone; otherwise its users share one budget with every other Worker. The web-viewer does so for the lists and the package lookup, with the address it finds in the request header that `VISITOR_ADDRESS_HEADER` names: `cf-connecting-ip` on Cloudflare, unset elsewhere. Elsewhere the registry ignores `x-real-ip`, so with a `READ_RATE_LIMIT` all of a self-hosted web-viewer's visitors share one budget.

### Pausing verifications

For a maintenance that must find the records unchanged, such as moving the database, set `VERIFICATIONS_PAUSED` to anything. The two verification routes and `POST /admin/playground/cleanup` then answer `503`, `{ "error": "verifications are paused, retry later" }` and `Retry-After: 60`, before the rate limit, the admin check and the body, and every read goes on. Unset or empty, nothing is paused; any other value pauses, `0` and `false` included.

The registry reads it when it starts. With compose, pass it on from the shell and start the service again:

```bash
VERIFICATIONS_PAUSED=1 docker compose up -d api-registry   # pause
docker compose up -d api-registry                           # resume
```

On Cloudflare it is a secret, not a variable of `cloudflare.config.ts`, so setting or deleting it takes effect at once, with no deploy, and a deploy in between keeps it. From `apps/api-registry-cloudflare`:

```bash
pnpm exec wrangler secret put VERIFICATIONS_PAUSED --name miden-source-code-verification-api-registry      # pause: type any value
pnpm exec wrangler secret delete VERIFICATIONS_PAUSED --name miden-source-code-verification-api-registry   # resume
```

A verification or a cleanup already under way when the pause starts still changes the records, so wait 10 minutes before relying on them. The web-verifier resends a `503` up to 3 times, a minute apart here, then shows it as a busy verifier.

### Cleaning up playground verifications

The Miden playground verifies throwaway deploys with `source: "miden-playground"`. `POST /admin/playground/cleanup` deletes those older than 24 hours (by when the component or note was verified). It needs `Authorization: Bearer $ADMIN_TOKEN` and answers 404 when the registry has no `ADMIN_TOKEN`; on Cloudflare, set it with `wrangler secret put ADMIN_TOKEN --name miden-source-code-verification-api-registry`:

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" \
  https://miden-source-code-verification-api-registry.walnut.dev/admin/playground/cleanup
```

It deletes their verified account components and notes, then the account codes left with no component and every package nothing references any more, including one left when another source verified a playground note with a different package. A package or account code that another source also verified stays. A playground record that another source verifies again becomes that source's, so it stays too. The four deletions are one transaction: all of them happen, or none. It answers with the counts: `{ verifiedAccountComponents, verifiedAccounts, verifiedNotes, packages }`.

A deleted package's `.masp` file stays in the store, and can still be downloaded by its commitment; a later verification of the same package writes it again.

### Rust packages

The registry held packages that `cargo-miden` built until 2026-11-27, when they were deleted with the verified accounts and notes built from them, on every network ([ADR 0009](docs/adr/0009-projects-are-masm-projects.md)). No record or stored file of a Rust package is left.

### Front-end URLs on Cloudflare

The two front-ends have localhost defaults. Their production URLs are set in the repository, so a deploy needs no configuration in the Cloudflare dashboard:

| App            | Variable                    | Default                             | Kind       | Production value set in                                    |
| -------------- | --------------------------- | ----------------------------------- | ---------- | ---------------------------------------------------------- |
| `web-verifier` | `VITE_API_REGISTRY_URL`     | `http://localhost:8081`             | build time | `cf:deploy` in `apps/web-verifier-cloudflare/package.json` |
| `web-verifier` | `VITE_WEB_VIEWER_URL`       | `http://localhost:5174`             | build time | `cf:deploy` in `apps/web-verifier-cloudflare/package.json` |
| `web-viewer`   | `VITE_API_REGISTRY_URL`     | `http://localhost:8081`             | build time | `cf:deploy` in `apps/web-viewer-cloudflare/package.json`   |
| `web-viewer`   | `VITE_WEB_VERIFIER_URL`     | `http://localhost:5173`             | build time | `cf:deploy` in `apps/web-viewer-cloudflare/package.json`   |
| `web-viewer`   | `VITE_EXPLORER_TESTNET_URL` | `https://testnet.midenscan.com`     | build time | `cf:deploy` in `apps/web-viewer-cloudflare/package.json`   |
| `web-viewer`   | `VITE_EXPLORER_DEVNET_URL`  | `https://devnet.midenscan.com`      | build time | `cf:deploy` in `apps/web-viewer-cloudflare/package.json`   |
| `web-viewer`   | `VITE_EXPLORER_MAINNET_URL` | `https://explorer.mainnet.miden.io` | build time | `cf:deploy` in `apps/web-viewer-cloudflare/package.json`   |
| `web-viewer`   | `API_REGISTRY_URL`          | `http://localhost:8081`             | runtime    | `env` in `apps/web-viewer-cloudflare/cloudflare.config.ts` |
| `web-viewer`   | `VISITOR_ADDRESS_HEADER`    | None                                | runtime    | `env` in `apps/web-viewer-cloudflare/cloudflare.config.ts` |

To point a deploy elsewhere, edit these files, not the dashboard:

- **Build-time (`VITE_*`) variables** are baked into the bundles when `cf:deploy` builds the app in GitHub Actions. Cloudflare only receives the built files, so a Worker variable set in the dashboard never reaches them.
- **Runtime variables** come from `env` in `cloudflare.config.ts`. `cf deploy` overwrites any variable set in the dashboard with those values. For `cf dev`, override them in the package's `.dev.vars`.

The `VITE_*` variables are also `--build-arg`s of the `web-verifier` and `web-viewer` Docker images.

## License

MIT
