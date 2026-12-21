import cors from "cors";
import express, { type Express } from "express";
import { errorHandler, notFound } from "miden-source-code-verification-utils/http-errors";

import { type Database, dbScope } from "./db/context.ts";
import { type ApiCompile, createHttpApiCompile } from "./lib/api-compile.ts";
import {
  ALLOWED_ORIGINS,
  API_COMPILE_URL,
  MASP_STORAGE_DIR,
  PORT,
  TRUST_PROXY_HOPS,
  VERIFICATIONS_PAUSED,
} from "./lib/constants.ts";
import { refuseWhilePaused } from "./lib/pause.ts";
import { hideQueryErrors } from "./lib/query-errors.ts";
import {
  createMemoryRateLimiter,
  limitReads,
  limitVerifications,
  type RateLimiter,
  readLimit,
  verificationLimit,
} from "./lib/rate-limit.ts";
import adminRouter from "./routes/admin.ts";
import packagesRouterV1 from "./routes/v1/packages.ts";
import verifiedAccountsRouterV1 from "./routes/v1/verified-accounts.ts";
import verifiedNotesRouterV1 from "./routes/v1/verified-notes.ts";
import { createFsMaspStore, type MaspStore } from "./storage/masp-store.ts";

/**
 * @openapi
 * components:
 *   schemas:
 *     PackageType:
 *       type: string
 *       description: >
 *         The kind of a package (Miden `TargetType`, by its canonical name): the
 *         kind a verified resource was compiled to, and the kind of each
 *         dependency in a manifest. An authentication component is an
 *         `account-component`.
 *       enum: [library, executable, kernel, account-component, note, transaction-script]
 *     ValueType:
 *       description: >
 *         A Miden type, serialized as `miden-package-metadata` prints it: a string for a
 *         primitive (e.g. `Felt`, `I32`), or an object keyed on the compound
 *         kind (e.g. `{ "Struct": { name, repr, size, fields } }`) whose fields
 *         nest further types.
 *       oneOf:
 *         - type: string
 *         - type: object
 *     ProcedureSignature:
 *       type: [object, "null"]
 *       description: >
 *         Type signature of an exported procedure, null when its source
 *         declares none (`pub proc receive`). It doesn't tell an account
 *         procedure: the export's `attributes` do.
 *       properties:
 *         abi:
 *           description: >
 *             Calling convention of the procedure (Miden `CallConv`): its
 *             discriminant for a built-in convention, `0` = fast, `1` = C,
 *             `2` = wasm, `3` = component-model, or `{ "Extern": name }` for one
 *             a language frontend defines.
 *           oneOf:
 *             - type: integer
 *               enum: [0, 1, 2, 3]
 *             - type: object
 *               required: [Extern]
 *               properties:
 *                 Extern:
 *                   type: string
 *         params:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/ValueType'
 *         results:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/ValueType'
 *     ProcedureExport:
 *       type: object
 *       description: >
 *         An item exported by the package manifest, keyed on its kind: one of
 *         `Procedure`, `Constant` or `Type`. The packages verified so far only
 *         export procedures.
 *       properties:
 *         Procedure:
 *           type: object
 *           properties:
 *             path:
 *               type: string
 *               description: Fully-qualified path of the exported procedure.
 *             node:
 *               type: [integer, "null"]
 *               description: >
 *                 Id of the procedure's root node in the package's MAST, which
 *                 tells apart procedures that compile to the same digest.
 *             source_node:
 *               type: [integer, "null"]
 *               description: Id of the procedure's node in the package's debug info.
 *             digest:
 *               type: string
 *               description: MAST root of the procedure (32-byte hex).
 *             signature:
 *               $ref: '#/components/schemas/ProcedureSignature'
 *             attributes:
 *               type: object
 *               properties:
 *                 attrs:
 *                   type: array
 *                   description: >
 *                     The procedure's attributes, each keyed on its form:
 *                     `{ "Marker": "account_procedure" }`, or a `List` or
 *                     `KeyValue` for a parameterized one. An account has the
 *                     procedures marked `account_procedure` or `auth_script`;
 *                     `note_script` and `transaction_script` mark a script's
 *                     entry procedure.
 *                   items:
 *                     type: object
 *         Constant:
 *           type: object
 *           description: An exported constant.
 *         Type:
 *           type: object
 *           description: An exported type declaration.
 *     PackageDependency:
 *       type: object
 *       description: A package the manifest depends on.
 *       properties:
 *         name:
 *           type: string
 *         kind:
 *           $ref: '#/components/schemas/PackageType'
 *         version:
 *           type: string
 *         digest:
 *           type: string
 *           description: >
 *             Commitment of the dependency package as resolved at build time
 *             (32-byte hex) — the same value as that package's `commitment`.
 *     Manifest:
 *       type: object
 *       description: The compiled package manifest — its exports and dependencies.
 *       properties:
 *         exports:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/ProcedureExport'
 *         dependencies:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/PackageDependency'
 *     Package:
 *       type: object
 *       description: >
 *         A compiled Miden project recorded in the registry: a MASM project,
 *         with a `miden-project.toml` at its entrypoint.
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         name:
 *           type: string
 *           description: >
 *             Package name: the `[package] name` of its `miden-project.toml`.
 *         type:
 *           $ref: '#/components/schemas/PackageType'
 *         files:
 *           type: object
 *           description: >
 *             Map of project-relative file paths to their UTF-8 source contents
 *             (the exact inputs that were compiled), as sent.
 *           additionalProperties:
 *             type: string
 *         commitment:
 *           type: string
 *           description: >
 *             Commitment to the package — its code, name, version, kind,
 *             manifest and account component metadata (32-byte hex).
 *             Reproducible: rebuilding the same sources gives the same value.
 *         manifest:
 *           $ref: '#/components/schemas/Manifest'
 *         entrypoint:
 *           type: [string, "null"]
 *           description: >
 *             The project directory within `files` the package was built from
 *             (`.` for the root). Set on every package since the Rust packages
 *             were deleted; null only on a row from before it was stored.
 *         builtWith:
 *           type: [string, "null"]
 *           description: >
 *             The versions the assembler that built the package was built
 *             with, when known (`miden-assembly 0.36.6, miden-protocol
 *             0.19.0`).
 *         readOnly:
 *           type: object
 *           description: >
 *             Whether each procedure the package exports is read-only, keyed
 *             by its export path (as in the manifest's exports): `true` when
 *             nothing it can reach changes state, `false` when something can,
 *             `null` when it can't be told (a dynamic call, a direct syscall,
 *             or a procedure from another package).
 *           additionalProperties:
 *             type: [boolean, "null"]
 *         parameters:
 *           type: object
 *           description: >
 *             Each exported procedure's parameters, in order, keyed by its
 *             export path: the names and types its MASM source declares
 *             (`amount: felt`). `{}` when the source couldn't be read.
 *           additionalProperties:
 *             type: array
 *             items:
 *               type: object
 *               required: [name, type]
 *               properties:
 *                 name:
 *                   type: string
 *                 type:
 *                   type: string
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *     VerifiedAccountComponent:
 *       type: object
 *       description: >
 *         Join row linking a verified account code root to one of the component
 *         packages that make up its code, along with the package itself.
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         verifiedAccountId:
 *           type: string
 *           format: uuid
 *         packageId:
 *           type: string
 *           format: uuid
 *         packageCommitment:
 *           type: string
 *           description: Commitment of the component package (32-byte hex).
 *         source:
 *           type: string
 *           description: >
 *             Identifier of the client that verified this component (e.g.
 *             `miden-verify`, `web-verifier`). Defaults to `unknown`.
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *         package:
 *           $ref: '#/components/schemas/Package'
 *     VerifiedAccount:
 *       type: object
 *       description: >
 *         The verified account keyed on a network and an account code root,
 *         with every verified account component whose packages together make
 *         up the account's code: what
 *         `GET /v1/{networkId}/verified-accounts/code/{code}` answers.
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         networkId:
 *           type: string
 *           description: The network the record is keyed on.
 *         code:
 *           type: string
 *           description: The account code root the record is keyed on (32-byte hex).
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *         verifiedAccountComponents:
 *           type: array
 *           description: >
 *             The verified account components whose packages together make
 *             up the account's code.
 *           items:
 *             $ref: '#/components/schemas/VerifiedAccountComponent'
 *     StandardAccountComponent:
 *       type: object
 *       description: >
 *         A standard component (e.g. `BasicWallet`, `AuthSingleSig`) detected
 *         in an account's code, with the procedure roots it accounts for.
 *       properties:
 *         name:
 *           type: string
 *         procedures:
 *           type: array
 *           items:
 *             type: string
 *     StandardResource:
 *       type: object
 *       description: >
 *         What the 404 of a lookup by id adds to its `error` when the resource
 *         is standard code, which is never verified: an account whose every
 *         procedure belongs to a standard component, with the components'
 *         names, or a standard note, with its name. At most one of the two.
 *       properties:
 *         standardAccountComponents:
 *           type: array
 *           description: >
 *             The standard components (e.g. `BasicWallet`, `AuthSingleSig`)
 *             an account made of standard components alone is made of.
 *           items:
 *             type: string
 *         standardNote:
 *           type: string
 *           description: The standard note (e.g. `P2ID`) the note is.
 *     VerifiedAccountById:
 *       description: >
 *         The same record, found through an account's on-chain code: what
 *         `GET /v1/{networkId}/verified-accounts/{accountId}` answers, with
 *         the queried id echoed back and what the on-chain lookup read of the
 *         code. Only the id-keyed endpoint returns those, as they come from
 *         the on-chain lookup.
 *       allOf:
 *         - $ref: '#/components/schemas/VerifiedAccount'
 *         - type: object
 *           properties:
 *             accountId:
 *               type: string
 *               description: The queried on-chain account identifier, echoed back.
 *             standardAccountComponents:
 *               type: array
 *               description: The standard components detected in the account's code.
 *               items:
 *                 $ref: '#/components/schemas/StandardAccountComponent'
 *             procedures:
 *               type: array
 *               description: Every procedure root (32-byte hex) in the account's code.
 *               items:
 *                 type: string
 *     VerifiedNote:
 *       type: object
 *       description: >
 *         The verified note keyed on a network and a note script root, with
 *         the compiled package it was verified against: what
 *         `GET /v1/{networkId}/verified-notes/script/{script}` answers.
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         networkId:
 *           type: string
 *           description: The network the record is keyed on.
 *         script:
 *           type: string
 *           description: The note script root the record is keyed on (32-byte hex).
 *         source:
 *           type: string
 *           description: >
 *             Identifier of the client that originated the verification
 *             request. Defaults to `unknown`.
 *         packageId:
 *           type: string
 *           format: uuid
 *           description: Identifier of the package the note was verified against.
 *         packageCommitment:
 *           type: string
 *           description: Commitment of that package (32-byte hex).
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *         package:
 *           $ref: '#/components/schemas/Package'
 *     VerifiedNoteById:
 *       description: >
 *         The same record, found through a note's on-chain script: what
 *         `GET /v1/{networkId}/verified-notes/{noteId}` answers, with the
 *         queried id echoed back.
 *       allOf:
 *         - $ref: '#/components/schemas/VerifiedNote'
 *         - type: object
 *           properties:
 *             noteId:
 *               type: string
 *               description: The queried on-chain note identifier, echoed back.
 *     PackageSummary:
 *       type: object
 *       description: >
 *         A package as the lists and the package lookup name it, without its
 *         sources or its manifest.
 *       properties:
 *         name:
 *           type: string
 *           description: >
 *             Package name. Whoever wrote the project chose it: show it as text.
 *         type:
 *           $ref: '#/components/schemas/PackageType'
 *         commitment:
 *           type: string
 *           description: Commitment of the package (32-byte hex).
 *     VerifiedNoteSummary:
 *       type: object
 *       description: One verified note of a list.
 *       properties:
 *         networkId:
 *           type: string
 *         script:
 *           type: string
 *           description: The note script root (32-byte hex).
 *         source:
 *           type: string
 *           description: >
 *             The client the verification says it comes from. Nothing
 *             authenticates it: show it as text.
 *         createdAt:
 *           type: string
 *           format: date-time
 *         package:
 *           $ref: '#/components/schemas/PackageSummary'
 *     VerifiedAccountSummary:
 *       type: object
 *       description: >
 *         One verified account of a list. The components the Miden Playground
 *         verified are neither listed nor counted.
 *       properties:
 *         networkId:
 *           type: string
 *         code:
 *           type: string
 *           description: The account code root (32-byte hex).
 *         createdAt:
 *           type: string
 *           format: date-time
 *           description: >
 *             When the account's first component was verified, the Playground's
 *             included. A later component doesn't change it.
 *         componentCount:
 *           type: integer
 *           description: How many verified components the account's code has.
 *         components:
 *           type: array
 *           maxItems: 16
 *           description: >
 *             The first 16 of those components, the earliest verified first.
 *           items:
 *             type: object
 *             properties:
 *               source:
 *                 type: string
 *                 description: >
 *                   The client the verification says it comes from. Nothing
 *                   authenticates it: show it as text.
 *               createdAt:
 *                 type: string
 *                 format: date-time
 *                 description: When the component was verified.
 *               package:
 *                 $ref: '#/components/schemas/PackageSummary'
 *     VerifiedNotePage:
 *       type: object
 *       properties:
 *         items:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/VerifiedNoteSummary'
 *         nextCursor:
 *           $ref: '#/components/schemas/NextCursor'
 *     VerifiedAccountPage:
 *       type: object
 *       properties:
 *         items:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/VerifiedAccountSummary'
 *         nextCursor:
 *           $ref: '#/components/schemas/NextCursor'
 *     PackageUse:
 *       description: >
 *         A package, and how many verified records use it on each network.
 *       allOf:
 *         - $ref: '#/components/schemas/PackageSummary'
 *         - type: object
 *           properties:
 *             entrypoint:
 *               type: [string, "null"]
 *               description: >
 *                 The project directory the package was built from (`.` for the
 *                 root). Null only on a package from before it was stored.
 *             builtWith:
 *               type: [string, "null"]
 *               description: >
 *                 The versions the assembler that built the package was built
 *                 with, when known.
 *             createdAt:
 *               type: string
 *               format: date-time
 *               description: When the registry recorded the package.
 *             usedBy:
 *               type: array
 *               description: >
 *                 The networks with a verified record that uses the package, in
 *                 the order of `networkId`. The records the Miden Playground
 *                 verified are not counted, so it is empty for a package that
 *                 only they use.
 *               items:
 *                 type: object
 *                 properties:
 *                   networkId:
 *                     type: string
 *                   verifiedAccounts:
 *                     type: integer
 *                     description: >
 *                       How many verified accounts have a component that uses
 *                       the package.
 *                   verifiedNotes:
 *                     type: integer
 *                     description: How many verified notes use the package.
 *     NextCursor:
 *       type: [string, "null"]
 *       description: The `cursor` of the next page, null on the last one.
 *     VerificationResponse:
 *       type: object
 *       description: >
 *         Whether the project's package is the resource's on chain. A refused
 *         request (a project that doesn't build, a resource not on the
 *         network, a root already verified by it) is an error status, not
 *         `false`.
 *       properties:
 *         verified:
 *           type: boolean
 *   responses:
 *     CompilerUnavailable:
 *       description: >
 *         The compilation service could not be reached, or could not read the
 *         resource on-chain (`502`), is busy (`503`) or did not answer in time
 *         (`504`). This is temporary: retry later, after the number of seconds
 *         in `Retry-After` when present.
 *       headers:
 *         Retry-After:
 *           description: Seconds to wait before retrying.
 *           schema:
 *             type: integer
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               error:
 *                 type: string
 *     Busy:
 *       description: >
 *         Either the compilation service is busy, or the registry's operator
 *         has paused verifications for a maintenance (`verifications are
 *         paused, retry later`): nothing was verified or recorded. Both are
 *         temporary: send the same request again after the number of seconds
 *         in `Retry-After`.
 *       headers:
 *         Retry-After:
 *           description: Seconds to wait before retrying.
 *           schema:
 *             type: integer
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               error:
 *                 type: string
 *     RateLimited:
 *       description: >
 *         The client requested too many verifications (`too many verifications,
 *         retry later`). Only the two `POST` routes have this limit. Retry after
 *         the number of seconds in `Retry-After`.
 *       headers:
 *         Retry-After:
 *           description: Seconds to wait before retrying.
 *           schema:
 *             type: integer
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               error:
 *                 type: string
 *     ReadRateLimited:
 *       description: >
 *         The client read the lists and the package lookup too many times (`too
 *         many requests, retry later`). Only they have this limit, which they
 *         share and verifications don't count against. Retry after the number
 *         of seconds in `Retry-After`.
 *       headers:
 *         Retry-After:
 *           description: Seconds to wait before retrying.
 *           schema:
 *             type: integer
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               error:
 *                 type: string
 *   parameters:
 *     PageLimit:
 *       in: query
 *       name: limit
 *       schema:
 *         type: integer
 *         minimum: 1
 *         maximum: 100
 *         default: 20
 *       description: The most records to return.
 *     PageCursor:
 *       in: query
 *       name: cursor
 *       schema:
 *         type: string
 *       description: >
 *         The `nextCursor` of the previous page, as it was answered. Without it,
 *         the list starts at the newest record.
 *     PagePackage:
 *       in: query
 *       name: package
 *       schema:
 *         type: string
 *         pattern: '^0x[0-9a-fA-F]{64}$'
 *       description: >
 *         A package commitment (32-byte hex), matched case-insensitively: only
 *         the records that use this package are listed.
 */

type CreateAppOptions = {
  /**
   * When provided, every request runs inside its own database connection built
   * by this factory and disposed when the response closes. Deployments that
   * cannot share a connection across requests (e.g. Cloudflare Workers) supply
   * this; the default Node server omits it and keeps the shared singleton.
   */
  requestDbFactory?: () => Database;
  /**
   * Where compiled packages (`.masp`) are stored. Defaults to a local directory
   * (`MASP_STORAGE_DIR`); deployments without a filesystem (e.g. Cloudflare
   * Workers) supply their own object storage.
   */
  maspStore?: MaspStore;
  /**
   * The api-compile the registry builds and verifies with. Defaults to the one
   * at `API_COMPILE_URL`; in-process tests pass a fake.
   */
  apiCompile?: ApiCompile;
  /**
   * Limits the verifications each client address may request. Defaults to a
   * count in memory, or to no limit when `VERIFY_RATE_LIMIT` is unset;
   * deployments whose instances don't share memory (e.g. Cloudflare Workers)
   * supply their own.
   */
  rateLimiter?: RateLimiter;
  /**
   * Limits the reads of `LIMITED_READS` in the same way, counted on their own.
   * Defaults to no limit when `READ_RATE_LIMIT` is unset.
   */
  readRateLimiter?: RateLimiter;
  /**
   * Whether the registry refuses to change its records: verifications and the
   * playground cleanup answer `503`. Defaults to whether `VERIFICATIONS_PAUSED`
   * is set.
   */
  verificationsPaused?: boolean;
};

// The two routes a verification is asked on.
const VERIFICATION_ROUTES = ["/v1/:networkId/verified-accounts", "/v1/:networkId/verified-notes"];

// Every route that changes the records, which a pause refuses: a verification
// adds some, and the playground cleanup deletes some.
const RECORD_CHANGING_ROUTES = [...VERIFICATION_ROUTES, "/admin/playground/cleanup"];

// The reads that are limited, against one budget: the lists, which make walking
// the registry cheap, and the package lookup, which counts records. A lookup by
// id or by root, or a `.masp`, is not.
const LIMITED_READS = [
  "/v1/:networkId/verified-accounts",
  "/v1/:networkId/verified-notes",
  "/v1/packages/:commitment",
];

export const createApp = ({
  requestDbFactory,
  maspStore,
  apiCompile,
  rateLimiter = verificationLimit && createMemoryRateLimiter(verificationLimit),
  readRateLimiter = readLimit && createMemoryRateLimiter(readLimit),
  verificationsPaused = VERIFICATIONS_PAUSED,
}: CreateAppOptions = {}): Express => {
  const app = express();
  app.set("trust proxy", TRUST_PROXY_HOPS);
  app.locals.maspStore = maspStore ?? createFsMaspStore(MASP_STORAGE_DIR);
  app.locals.apiCompile = apiCompile ?? createHttpApiCompile(API_COMPILE_URL);

  // Must run before the routers so the request-scoped db is set for the whole
  // handler chain. No-op unless a factory is supplied.
  if (requestDbFactory) {
    app.use((_req, res, next) => {
      const db = requestDbFactory();
      res.once("close", () => {
        void db.$client.end().catch(() => {});
      });
      dbScope.run(db, next);
    });
  }

  const allowedOrigins = ALLOWED_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  app.use(
    cors({
      origin: allowedOrigins.includes("*") ? true : allowedOrigins,
      // Lets browser clients read how long to wait after a 429 or a 503.
      exposedHeaders: ["Retry-After"],
    }),
  );

  // After `cors`, so a browser can read the refusal. Before the rate limit, so
  // a refused request costs the client none of its budget, and before the
  // admin check: the cleanup says it is paused to anyone.
  if (verificationsPaused) {
    app.post(RECORD_CHANGING_ROUTES, refuseWhilePaused);
  }

  // After `cors` too, and before the body of a refused request is parsed.
  if (rateLimiter) {
    app.post(VERIFICATION_ROUTES, limitVerifications(rateLimiter));
  }
  if (readRateLimiter) {
    app.get(LIMITED_READS, limitReads(readRateLimiter));
  }

  app.use(express.json({ limit: "1mb" }));

  app.get("/", (_req, res) => {
    res.json({
      timestamp: Date.now(),
      env: { PORT, ALLOWED_ORIGINS, API_COMPILE_URL },
    });
  });

  app.use("/v1", verifiedAccountsRouterV1);
  app.use("/v1", verifiedNotesRouterV1);
  app.use("/v1", packagesRouterV1);
  app.use(adminRouter);
  app.use(notFound);
  app.use(hideQueryErrors);
  app.use(errorHandler);

  return app;
};
