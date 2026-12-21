import { and, asc, count, countDistinct, eq, getColumns, ne, sql } from "drizzle-orm";
import { EmptyFilter } from "drizzle-orm/relations";
import { unionAll } from "drizzle-orm/sqlite-core";
import type { ImportedResource } from "miden-source-code-verification-utils/api-compile";
import type {
  Package,
  PackageSummary,
  PackageUse,
  StandardResource,
  VerifiedAccount,
  VerifiedAccountById,
  VerifiedAccountComponent,
  VerifiedAccountPage,
  VerifiedNote,
  VerifiedNoteById,
  VerifiedNotePage,
} from "miden-source-code-verification-utils/api-registry";
import { HttpError } from "miden-source-code-verification-utils/http-errors";
import { hasValidId } from "miden-source-code-verification-utils/resource-id";

import type { Database } from "../db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../db/schema.ts";
import { type ApiCompile, ApiCompileError } from "./api-compile.ts";
import { isAfter, type PageRequest, toPage } from "./page.ts";
import { PLAYGROUND_SOURCE } from "./playground.ts";
import type { Resource } from "./verify-resource.ts";

// The kind of a resource, which picks the table its verified record is in.
type Kind = Resource["kind"];

const notFound = (kind: Kind, details?: StandardResource) =>
  new HttpError(
    404,
    kind === "account" ? "verified account not found" : "verified note not found",
    {
      details,
    },
  );

// What the import says of a resource that is standard code, which is never
// verified: an account whose every procedure belongs to a standard component,
// with the components' names, or a standard note, with its name. Undefined for
// any other resource.
const standardResource = (imported: ImportedResource): StandardResource | undefined => {
  if (imported.type === "note") {
    return imported.standardNote === null ? undefined : { standardNote: imported.standardNote };
  }
  const claimed = new Set(
    imported.standardAccountComponents.flatMap(({ procedures }) => procedures),
  );
  const standardOnly =
    imported.procedures.length > 0 &&
    imported.procedures.every((procedure) => claimed.has(procedure));
  return standardOnly
    ? { standardAccountComponents: imported.standardAccountComponents.map(({ name }) => name) }
    : undefined;
};

// The record keyed on `root`, or, when there is none, the 404 that says
// whether the resource is standard code.
const recordOrStandardNotFound = <T>(
  kind: Kind,
  imported: ImportedResource,
  record: Promise<T>,
): Promise<T> =>
  record.catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) {
      throw notFound(kind, standardResource(imported));
    }
    throw error;
  });

// The rows a lookup reads, with the relations it loads.
type PackageRow = typeof packagesTable.$inferSelect;
type ComponentRow = typeof verifiedAccountComponentTable.$inferSelect & {
  package: PackageRow;
};
type AccountRow = typeof verifiedAccountCodeTable.$inferSelect & {
  verifiedAccountComponents: ComponentRow[];
};
type NoteRow = typeof verifiedNoteScriptTable.$inferSelect & {
  package: PackageRow;
};

// What the registry answers for each row, field by field: the wire format is
// named in `miden-source-code-verification-utils/api-registry`, so a column
// added to a table reaches the wire only when it is added here too. Timestamps
// are written as `JSON.stringify` writes a `Date`.
const toPackage = (row: PackageRow): Package => ({
  id: row.id,
  name: row.name,
  type: row.type,
  files: row.files,
  commitment: row.commitment,
  manifest: row.manifest,
  entrypoint: row.entrypoint,
  builtWith: row.builtWith,
  readOnly: row.readOnly,
  parameters: row.parameters,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const toVerifiedAccountComponent = (row: ComponentRow): VerifiedAccountComponent => ({
  id: row.id,
  verifiedAccountId: row.verifiedAccountId,
  packageId: row.packageId,
  packageCommitment: row.packageCommitment,
  source: row.source,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  package: toPackage(row.package),
});

const toVerifiedAccount = (row: AccountRow): VerifiedAccount => ({
  id: row.id,
  networkId: row.networkId,
  code: row.code,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  verifiedAccountComponents: row.verifiedAccountComponents.map(toVerifiedAccountComponent),
});

const toVerifiedNote = (row: NoteRow): VerifiedNote => ({
  id: row.id,
  networkId: row.networkId,
  script: row.script,
  source: row.source,
  packageId: row.packageId,
  packageCommitment: row.packageCommitment,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  package: toPackage(row.package),
});

// The verified account keyed on `code`, with each component and its package,
// in the order they were verified. The components are read as rows joined to
// their packages, not as one nested relational query: SQLite builds a nested
// result as a single JSON value, and a few packages with their sources would
// pass the 2 MB a store may allow a value.
const readVerifiedAccount = async (
  db: Database,
  networkId: string,
  code: string,
): Promise<VerifiedAccount> => {
  // One statement, so the account and its components are of the same moment:
  // between two reads, a cleanup would answer an account with no component.
  // Not a batch: a store may answer a batched join's columns by name, and
  // those tables share some (docs/claude/database-migrations.md).
  const rows = await db
    .select({
      account: getColumns(verifiedAccountCodeTable),
      component: getColumns(verifiedAccountComponentTable),
      package: getColumns(packagesTable),
    })
    .from(verifiedAccountCodeTable)
    .leftJoin(
      verifiedAccountComponentTable,
      eq(verifiedAccountComponentTable.verifiedAccountId, verifiedAccountCodeTable.id),
    )
    .leftJoin(packagesTable, eq(packagesTable.id, verifiedAccountComponentTable.packageId))
    .where(
      and(
        eq(verifiedAccountCodeTable.networkId, networkId),
        eq(verifiedAccountCodeTable.code, code),
      ),
    )
    .orderBy(asc(verifiedAccountComponentTable.createdAt), asc(verifiedAccountComponentTable.id));
  const [first] = rows;
  if (!first) {
    throw notFound("account");
  }
  return toVerifiedAccount({
    ...first.account,
    verifiedAccountComponents: rows.flatMap((row) =>
      row.component && row.package ? [{ ...row.component, package: row.package }] : [],
    ),
  });
};

// The verified note keyed on `script`, with its package: joined as a row too,
// since one package can come near that limit by itself.
const readVerifiedNote = async (
  db: Database,
  networkId: string,
  script: string,
): Promise<VerifiedNote> => {
  const [row] = await db
    .select({ note: getColumns(verifiedNoteScriptTable), package: getColumns(packagesTable) })
    .from(verifiedNoteScriptTable)
    .innerJoin(packagesTable, eq(packagesTable.id, verifiedNoteScriptTable.packageId))
    .where(
      and(
        eq(verifiedNoteScriptTable.networkId, networkId),
        eq(verifiedNoteScriptTable.script, script),
      ),
    );
  if (!row) {
    throw notFound("note");
  }
  return toVerifiedNote({ ...row.note, package: row.package });
};

// The columns a list reads of a package, and no more: its sources and manifest
// are heavy.
const PACKAGE_SUMMARY_COLUMNS = { name: true, type: true, commitment: true } as const;

const toPackageSummary = ({
  name,
  type,
  commitment,
}: Pick<PackageRow, keyof typeof PACKAGE_SUMMARY_COLUMNS>): PackageSummary => ({
  name,
  type,
  commitment,
});

// A record of any source but the Miden Playground, whose records are never
// listed: cleanup deletes them after a day.
const LISTED_SOURCE = { ne: PLAYGROUND_SOURCE } as const;

// What a list's `package` narrows it to: nothing without one, and `undefined`
// for a package the registry doesn't have, which no record uses.
const packageFilter = async (
  db: Database,
  commitment: string | undefined,
): Promise<{ packageId?: string } | undefined> => {
  if (commitment === undefined) {
    return {};
  }
  const row = await db.query.packagesTable.findFirst({
    columns: { id: true },
    where: { commitment },
  });
  return row && { packageId: row.id };
};

/** A page of the verified notes of `networkId`, newest first. */
export const listVerifiedNotes = async (
  db: Database,
  networkId: string,
  { limit, cursor, packageCommitment }: PageRequest,
): Promise<VerifiedNotePage> => {
  const usesPackage = await packageFilter(db, packageCommitment);
  if (!usesPackage) {
    return { items: [], nextCursor: null };
  }
  const rows = await db.query.verifiedNoteScriptTable.findMany({
    columns: { id: true, networkId: true, script: true, source: true, createdAt: true },
    with: { package: { columns: PACKAGE_SUMMARY_COLUMNS } },
    where: {
      networkId,
      source: LISTED_SOURCE,
      ...usesPackage,
      RAW: cursor ? isAfter(cursor) : EmptyFilter,
    },
    orderBy: { createdAt: "desc", id: "desc" },
    limit: limit + 1,
  });
  return toPage(rows, limit, (row) => ({
    networkId: row.networkId,
    script: row.script,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    package: toPackageSummary(row.package),
  }));
};

// How many components a listed account shows. An account can gain one for
// every new package name, so their number has no bound.
const MAX_LISTED_COMPONENTS = 16;

/**
 * A page of the verified accounts of `networkId`, newest first: those with a
 * component that isn't the Playground's, and that uses the package when one is
 * given. Each is listed with its other components too.
 */
export const listVerifiedAccounts = async (
  db: Database,
  networkId: string,
  { limit, cursor, packageCommitment }: PageRequest,
): Promise<VerifiedAccountPage> => {
  const usesPackage = await packageFilter(db, packageCommitment);
  if (!usesPackage) {
    return { items: [], nextCursor: null };
  }
  const rows = await db.query.verifiedAccountCodeTable.findMany({
    columns: { id: true, networkId: true, code: true, createdAt: true },
    extras: {
      componentCount: (table) =>
        db.$count(
          verifiedAccountComponentTable,
          and(
            eq(verifiedAccountComponentTable.verifiedAccountId, table.id),
            ne(verifiedAccountComponentTable.source, PLAYGROUND_SOURCE),
          ),
        ),
    },
    with: {
      verifiedAccountComponents: {
        columns: { source: true, createdAt: true },
        with: { package: { columns: PACKAGE_SUMMARY_COLUMNS } },
        where: { source: LISTED_SOURCE },
        orderBy: { createdAt: "asc", id: "asc" },
        limit: MAX_LISTED_COMPONENTS,
      },
    },
    where: {
      networkId,
      verifiedAccountComponents: { source: LISTED_SOURCE, ...usesPackage },
      RAW: cursor ? isAfter(cursor) : EmptyFilter,
    },
    orderBy: { createdAt: "desc", id: "desc" },
    limit: limit + 1,
  });
  return toPage(rows, limit, (row) => ({
    networkId: row.networkId,
    code: row.code,
    createdAt: row.createdAt.toISOString(),
    componentCount: row.componentCount,
    components: row.verifiedAccountComponents.map((component) => ({
      source: component.source,
      createdAt: component.createdAt.toISOString(),
      package: toPackageSummary(component.package),
    })),
  }));
};

// How many verified records the lists answer for a package on each network, in
// the order of the network's identifier. A network with none is left out.
const countPackageUses = async (db: Database, packageId: string): Promise<PackageUse["usedBy"]> => {
  const uses = unionAll(
    db
      .select({
        networkId: verifiedAccountCodeTable.networkId,
        accountId: sql<string | null>`${verifiedAccountCodeTable.id}`.as("account_id"),
        noteId: sql<string | null>`null`.as("note_id"),
      })
      .from(verifiedAccountComponentTable)
      .innerJoin(
        verifiedAccountCodeTable,
        eq(verifiedAccountCodeTable.id, verifiedAccountComponentTable.verifiedAccountId),
      )
      .where(
        and(
          eq(verifiedAccountComponentTable.packageId, packageId),
          ne(verifiedAccountComponentTable.source, PLAYGROUND_SOURCE),
        ),
      ),
    db
      .select({
        networkId: verifiedNoteScriptTable.networkId,
        accountId: sql<string | null>`null`.as("account_id"),
        noteId: sql<string | null>`${verifiedNoteScriptTable.id}`.as("note_id"),
      })
      .from(verifiedNoteScriptTable)
      .where(
        and(
          eq(verifiedNoteScriptTable.packageId, packageId),
          ne(verifiedNoteScriptTable.source, PLAYGROUND_SOURCE),
        ),
      ),
  ).as("uses");
  return db
    .select({
      networkId: uses.networkId,
      // An account is one record, however many of its components use the
      // package. The unique index on components is on the commitment they
      // repeat, not on `package_id`, so it doesn't rule out several.
      verifiedAccounts: countDistinct(uses.accountId),
      verifiedNotes: count(uses.noteId),
    })
    .from(uses)
    .groupBy(uses.networkId)
    .orderBy(uses.networkId);
};

/**
 * The package with this commitment, without its sources or anything heavy read
 * of its build, and how many verified records use it on each network, the
 * Miden Playground's left out. `undefined` when the registry doesn't have it.
 */
export const getPackageUse = async (
  db: Database,
  commitment: string,
): Promise<PackageUse | undefined> => {
  const row = await db.query.packagesTable.findFirst({
    columns: {
      ...PACKAGE_SUMMARY_COLUMNS,
      id: true,
      entrypoint: true,
      builtWith: true,
      createdAt: true,
    },
    where: { commitment },
  });
  if (!row) {
    return undefined;
  }
  return {
    ...toPackageSummary(row),
    entrypoint: row.entrypoint,
    builtWith: row.builtWith,
    createdAt: row.createdAt.toISOString(),
    usedBy: await countPackageUses(db, row.id),
  };
};

/**
 * The verified record keyed on `root` for `networkId`: the verified account of
 * an account code root, or the verified note of a note script root. Throws a
 * 404 `HttpError` when there is none.
 */
export function findVerifiedRecordByRoot(input: {
  db: Database;
  networkId: string;
  kind: "account";
  root: string;
}): Promise<VerifiedAccount>;
export function findVerifiedRecordByRoot(input: {
  db: Database;
  networkId: string;
  kind: "note";
  root: string;
}): Promise<VerifiedNote>;
export function findVerifiedRecordByRoot({
  db,
  networkId,
  kind,
  root,
}: {
  db: Database;
  networkId: string;
  kind: Kind;
  root: string;
}) {
  return kind === "account"
    ? readVerifiedAccount(db, networkId, root)
    : readVerifiedNote(db, networkId, root);
}

/**
 * The verified record of the resource with `resource`'s id on `networkId`,
 * found through api-compile's import of its on-chain code, with the id echoed
 * back and, for an account, the standard components and procedure roots the
 * import found in its code. Throws a 404 `HttpError` when the id isn't one of
 * `resource`'s kind, without an import, when api-compile finds no such resource
 * on the network, or when its root has no record: the registry has nothing for
 * the id either way. A root with no record that is standard code, which is
 * never verified, gets a 404 that says so (`StandardResource`). Any other
 * failure of the import passes through, as it says nothing about the registry.
 */
export function findVerifiedRecord(input: {
  db: Database;
  networkId: string;
  resource: Extract<Resource, { kind: "account" }>;
  apiCompile: ApiCompile;
}): Promise<VerifiedAccountById>;
export function findVerifiedRecord(input: {
  db: Database;
  networkId: string;
  resource: Extract<Resource, { kind: "note" }>;
  apiCompile: ApiCompile;
}): Promise<VerifiedNoteById>;
export async function findVerifiedRecord({
  db,
  networkId,
  resource,
  apiCompile,
}: {
  db: Database;
  networkId: string;
  resource: Resource;
  apiCompile: ApiCompile;
}): Promise<VerifiedAccountById | VerifiedNoteById> {
  // Whatever is in the URL would otherwise reach api-compile, where finding
  // out it is no id of this kind costs a `miden-import` run, and a call to
  // the node for the other kind's id. The id goes on as it was sent: an
  // address keeps its network for api-compile to check.
  if (!hasValidId(resource)) {
    throw notFound(resource.kind);
  }
  const resourceId = resource.kind === "account" ? resource.accountId : resource.noteId;
  const imported = await apiCompile
    .importResource({ networkId, resourceId })
    .catch((error: unknown) => {
      // Only a resource api-compile could not find on chain (an unknown or
      // invalid id) is a miss.
      if (error instanceof ApiCompileError && error.status === 404) {
        throw notFound(resource.kind);
      }
      throw error;
    });
  if (resource.kind === "account" && imported.type === "account") {
    const { code, standardAccountComponents, procedures } = imported;
    return {
      ...(await recordOrStandardNotFound(
        "account",
        imported,
        findVerifiedRecordByRoot({ db, networkId, kind: "account", root: code }),
      )),
      accountId: resource.accountId,
      standardAccountComponents,
      procedures,
    };
  }
  if (resource.kind === "note" && imported.type === "note") {
    return {
      ...(await recordOrStandardNotFound(
        "note",
        imported,
        findVerifiedRecordByRoot({ db, networkId, kind: "note", root: imported.code }),
      )),
      noteId: resource.noteId,
    };
  }
  // The import answered the other kind for an id of this one: its root is one
  // no record of this kind carries.
  throw notFound(resource.kind);
}
