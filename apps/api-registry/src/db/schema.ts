import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import {
  type Manifest,
  type ProcedureParameters,
  type ReadOnlyProcedures,
  TARGET_TYPES,
} from "miden-source-code-verification-utils/manifest";

// SQLite has no column types for these, so each is spelled once here.

// A row's id: a lowercase UUID, made in code. As text it sorts as Postgres's
// `uuid` did, which the lists' cursors rely on.
const id = () =>
  text()
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

// A time, to the millisecond, set in code: SQLite's own clock has no
// millisecond that Drizzle reads back as a `Date`.
const time = (name: string) =>
  integer(name, { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date());

// A commitment or a root: 32 bytes of hex.
const NO_COMMITMENT = "0x0000000000000000000000000000000000000000000000000000000000000000";

export const packagesTable = sqliteTable(
  "packages",
  {
    id: id(),
    name: text().notNull().default(""),
    // The kind of a package: `miden-mast-package`'s `TargetType`, from the same
    // list that types a manifest dependency's `kind`.
    type: text({ enum: TARGET_TYPES }).notNull().default("account-component"),
    // The sources, keyed by project-relative path (the project as sent), and
    // the manifest, as api-compile answers them.
    // Typed after the `{}` defaults, which predate both being required: an
    // insert always supplies them.
    files: text({ mode: "json" }).notNull().default({}).$type<Record<string, string>>(),
    commitment: text().notNull().default(NO_COMMITMENT),
    manifest: text({ mode: "json" }).notNull().default({}).$type<Manifest>(),
    // The project directory within `files` the package was built from (`.` for
    // the root). Null on rows from before it was recorded.
    entrypoint: text(),
    // The toolchain of the build: api-compile's `builtWith` (the assembler's
    // crate versions). Null when unknown.
    builtWith: text("built_with"),
    // Whether each exported procedure is read-only, by export path, as
    // api-compile reads it from the package (`ReadOnlyProcedures`). Without a
    // default, like `networkId`, so an insert that forgets it fails to compile.
    readOnly: text("read_only", { mode: "json" }).$type<ReadOnlyProcedures>().notNull(),
    // Each exported procedure's parameter names and types, as api-compile
    // reads them from the MASM source (`ProcedureParameters`): `{}` when it
    // couldn't. Without a default, like `readOnly`, so an insert that forgets
    // it fails to compile.
    parameters: text({ mode: "json" }).$type<ProcedureParameters>().notNull(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    // One row per package, for its one artifact, keyed by commitment.
    // `verifyResource` inserts on conflict do nothing, so a package verified
    // again, at the same time or not, uses its row. It also backs every lookup
    // by commitment: `getPackage` and the artifact routes.
    uniqueIndex("packages_commitment_idx").on(table.commitment),
    check(
      "packages_type_check",
      sql.raw(`"type" in (${TARGET_TYPES.map((type) => `'${type}'`).join(", ")})`),
    ),
  ],
);

export const verifiedAccountCodeTable = sqliteTable(
  "verified_accounts_code",
  {
    id: id(),
    // A code root only means something within a network, so records are keyed on
    // the pair. Deliberately without a default, unlike the other scalars here: a
    // default would silently mis-key a record, and omitting it makes `networkId`
    // required in the insert type so a forgotten call site fails to compile.
    networkId: text("network_id").notNull(),
    code: text().notNull().default(NO_COMMITMENT),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    // The registry's real key. Unique so that two concurrent verifications of
    // the same code share one row: `verifyResource` inserts on conflict do
    // nothing and then reads the row that won.
    // A unique *index* rather than a bare constraint: it doubles as the index
    // for the `(networkId, code)` lookup both read routes perform.
    uniqueIndex("verified_accounts_code_network_id_code_idx").on(table.networkId, table.code),
    // The list of a network's verified accounts, which reads it backwards:
    // newest first, the id telling apart those of the same time.
    index("verified_accounts_code_network_id_created_at_id_idx").on(
      table.networkId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const verifiedAccountComponentTable = sqliteTable(
  "verified_account_components",
  {
    id: id(),
    verifiedAccountId: text("verified_account_id")
      .notNull()
      .references(() => verifiedAccountCodeTable.id, { onDelete: "cascade" }),
    packageId: text("package_id")
      .notNull()
      .references(() => packagesTable.id, { onDelete: "cascade" }),
    packageCommitment: text().notNull().default(NO_COMMITMENT),
    // The client that verified this component. Kept here rather than on the
    // account code, which later components are verified into, or on the
    // package, which is shared by every resource compiled to the same
    // commitment.
    source: text().notNull().default("unknown"),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    // One component per package in an account code. A conflict on it is the
    // "account component already verified" guard in `verifyResource`,
    // concurrent or not.
    uniqueIndex("verified_account_components_account_commitment_idx").on(
      table.verifiedAccountId,
      table.packageCommitment,
    ),
    // The accounts that use a package, and whether any does, for the
    // playground cleanup.
    index("verified_account_components_package_id_idx").on(table.packageId),
  ],
);

export const verifiedNoteScriptTable = sqliteTable(
  "verified_notes_script",
  {
    id: id(),
    // Keyed on (networkId, script) — see the note on `verifiedAccountCodeTable`.
    networkId: text("network_id").notNull(),
    script: text().notNull().default(NO_COMMITMENT),
    source: text().notNull().default("unknown"),
    packageId: text("package_id")
      .notNull()
      .references(() => packagesTable.id, { onDelete: "cascade" }),
    packageCommitment: text().notNull().default(NO_COMMITMENT),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    // See the note on `verifiedAccountCodeTable`. Here a conflict on it is the
    // "note already verified" guard in `verifyResource`, concurrent or not.
    uniqueIndex("verified_notes_script_network_id_script_idx").on(table.networkId, table.script),
    // The list of a network's verified notes: see `verifiedAccountCodeTable`.
    index("verified_notes_script_network_id_created_at_id_idx").on(
      table.networkId,
      table.createdAt,
      table.id,
    ),
    // See `verifiedAccountComponentTable`.
    index("verified_notes_script_package_id_idx").on(table.packageId),
  ],
);
