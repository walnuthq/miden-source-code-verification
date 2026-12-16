import { EmptyFilter } from "drizzle-orm/relations";
import type { ImportedResource } from "miden-source-code-verification-utils/api-compile";
import type {
  Package,
  StandardResource,
  VerifiedAccount,
  VerifiedAccountById,
  VerifiedAccountComponent,
  VerifiedNote,
  VerifiedNoteById,
  VerifiedNotePage,
  VerifiedNoteSummary,
} from "miden-source-code-verification-utils/api-registry";
import { HttpError } from "miden-source-code-verification-utils/http-errors";
import { hasValidId } from "miden-source-code-verification-utils/resource-id";

import db from "../db/index.ts";
import type {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../db/schema.ts";
import { type ApiCompile, ApiCompileError } from "./api-compile.ts";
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

// The verified account keyed on `code`, with each component and its package.
const readVerifiedAccount = async (networkId: string, code: string): Promise<VerifiedAccount> => {
  const row = await db.query.verifiedAccountCodeTable.findFirst({
    where: { networkId, code },
    with: { verifiedAccountComponents: { with: { package: true } } },
  });
  if (!row) {
    throw notFound("account");
  }
  return toVerifiedAccount(row);
};

// The verified note keyed on `script`, with its package.
const readVerifiedNote = async (networkId: string, script: string): Promise<VerifiedNote> => {
  const row = await db.query.verifiedNoteScriptTable.findFirst({
    where: { networkId, script },
    with: { package: true },
  });
  if (!row) {
    throw notFound("note");
  }
  return toVerifiedNote(row);
};

// Where a page of a list ended: the creation time and id of its last record.
// The time is to the microsecond, as Postgres stores it. A `Date` holds
// milliseconds, so a cursor made from one would skip the records created
// earlier in the same millisecond.
type Cursor = { createdAt: string; id: string };

const CURSOR_PATTERN =
  /^([1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})\d{3}_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const encodeCursor = ({ createdAt, id }: Cursor) =>
  Buffer.from(`${createdAt}_${id}`).toString("base64url");

/**
 * Reads back the `nextCursor` of a page. Returns `undefined` when the value
 * isn't one, or names a time that doesn't exist, which Postgres would refuse.
 */
export const parseCursor = (value: string): Cursor | undefined => {
  const decoded = Buffer.from(value, "base64url").toString();
  const milliseconds = CURSOR_PATTERN.exec(decoded)?.[1];
  if (milliseconds === undefined) {
    return undefined;
  }
  const time = new Date(`${milliseconds}Z`);
  if (Number.isNaN(time.getTime()) || time.toISOString() !== `${milliseconds}Z`) {
    return undefined;
  }
  const [createdAt = "", id = ""] = decoded.split("_");
  return { createdAt, id };
};

// The columns a list reads of a note and its package, and no more: a package's
// sources and manifest are heavy.
type NoteSummaryRow = Pick<NoteRow, "networkId" | "script" | "source" | "createdAt"> & {
  package: Pick<PackageRow, "name" | "type" | "commitment">;
};

const toVerifiedNoteSummary = (row: NoteSummaryRow): VerifiedNoteSummary => ({
  networkId: row.networkId,
  script: row.script,
  source: row.source,
  createdAt: row.createdAt.toISOString(),
  package: {
    name: row.package.name,
    type: row.package.type,
    commitment: row.package.commitment,
  },
});

/**
 * A page of at most `limit` verified notes of `networkId`, the most recently
 * verified first, from where `cursor` ended, or from the start without one.
 * The Miden Playground's records are left out: cleanup deletes them after a
 * day.
 */
export const listVerifiedNotes = async ({
  networkId,
  limit,
  cursor,
}: {
  networkId: string;
  limit: number;
  cursor?: Cursor;
}): Promise<VerifiedNotePage> => {
  const rows = await db.query.verifiedNoteScriptTable.findMany({
    columns: { id: true, networkId: true, script: true, source: true, createdAt: true },
    extras: {
      cursorCreatedAt: (table, { sql }) =>
        sql<string>`to_char(${table.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
    },
    with: { package: { columns: { name: true, type: true, commitment: true } } },
    where: {
      networkId,
      source: { ne: PLAYGROUND_SOURCE },
      // Compared as a row, so that an index on both columns finds the page.
      RAW: cursor
        ? (table, { sql }) =>
            sql`(${table.createdAt}, ${table.id}) < (${cursor.createdAt}::timestamp, ${cursor.id}::uuid)`
        : EmptyFilter,
    },
    orderBy: { createdAt: "desc", id: "desc" },
    // One more than the page, to know whether another follows.
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toVerifiedNoteSummary),
    nextCursor:
      last && rows.length > limit
        ? encodeCursor({ createdAt: last.cursorCreatedAt, id: last.id })
        : null,
  };
};

/**
 * The verified record keyed on `root` for `networkId`: the verified account of
 * an account code root, or the verified note of a note script root. Throws a
 * 404 `HttpError` when there is none.
 */
export function findVerifiedRecordByRoot(input: {
  networkId: string;
  kind: "account";
  root: string;
}): Promise<VerifiedAccount>;
export function findVerifiedRecordByRoot(input: {
  networkId: string;
  kind: "note";
  root: string;
}): Promise<VerifiedNote>;
export function findVerifiedRecordByRoot({
  networkId,
  kind,
  root,
}: {
  networkId: string;
  kind: Kind;
  root: string;
}) {
  return kind === "account"
    ? readVerifiedAccount(networkId, root)
    : readVerifiedNote(networkId, root);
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
  networkId: string;
  resource: Extract<Resource, { kind: "account" }>;
  apiCompile: ApiCompile;
}): Promise<VerifiedAccountById>;
export function findVerifiedRecord(input: {
  networkId: string;
  resource: Extract<Resource, { kind: "note" }>;
  apiCompile: ApiCompile;
}): Promise<VerifiedNoteById>;
export async function findVerifiedRecord({
  networkId,
  resource,
  apiCompile,
}: {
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
        findVerifiedRecordByRoot({ networkId, kind: "account", root: code }),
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
        findVerifiedRecordByRoot({ networkId, kind: "note", root: imported.code }),
      )),
      noteId: resource.noteId,
    };
  }
  // The import answered the other kind for an id of this one: its root is one
  // no record of this kind carries.
  throw notFound(resource.kind);
}
