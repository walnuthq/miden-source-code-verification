import { and, eq, notExists, type SQL, sql } from "drizzle-orm";
import type { VerifyResponse } from "miden-source-code-verification-utils/api-compile";
import { HttpError } from "miden-source-code-verification-utils/http-errors";
import type { Project } from "miden-source-code-verification-utils/project";

import type { Database } from "../db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../db/schema.ts";
import type { MaspStore } from "../storage/masp-store.ts";
import type { ApiCompile } from "./api-compile.ts";
import { MASP_PUT_TIMEOUT_MS } from "./constants.ts";
import { PLAYGROUND_SOURCE } from "./playground.ts";

// The on-chain resource a verification or a lookup is for, named by its id.
export type Resource = { kind: "account"; accountId: string } | { kind: "note"; noteId: string };

// The most a package's row may hold, in bytes: under the 2,000,000 that the
// smallest store the registry runs on allows a row. The limit is the
// registry's, so a package is recorded everywhere or nowhere.
const MAX_PACKAGE_ROW_BYTES = 1_900_000;

type PackageValues = typeof packagesTable.$inferInsert;

// What the row of a verified build's package holds.
const packageValues = ({ name, entrypoint }: Project, build: VerifyResponse): PackageValues => ({
  name,
  type: build.kind,
  // The project as sent.
  files: build.files,
  commitment: build.commitment,
  manifest: build.manifest,
  readOnly: build.readOnly,
  // `{}` when api-compile answers no names: its tool couldn't parse the
  // project's MASM source.
  parameters: build.parameters ?? {},
  entrypoint,
  // The versions the assembler was built with.
  builtWith: build.builtWith,
});

// The UTF-8 bytes of the values as the row stores them: text as it is, the
// rest as JSON.
const rowBytes = (values: PackageValues) =>
  Object.values(values).reduce<number>(
    (bytes, value) =>
      value === null || value === undefined
        ? bytes
        : bytes + Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value)),
    0,
  );

// The packages no verified account component or note references.
export const unreferencedPackage = (db: Database) =>
  and(
    notExists(
      db
        .select({ id: verifiedAccountComponentTable.id })
        .from(verifiedAccountComponentTable)
        .where(eq(verifiedAccountComponentTable.packageId, packagesTable.id)),
    ),
    notExists(
      db
        .select({ id: verifiedNoteScriptTable.id })
        .from(verifiedNoteScriptTable)
        .where(eq(verifiedNoteScriptTable.packageId, packagesTable.id)),
    ),
  );

// What records a verification, for each kind of resource: the source of the
// record its root already has, and the statements that insert it.
type Recording = {
  alreadyVerified: string;
  existingSource(): Promise<string | undefined>;
  /** The statement before the record's own, if any. */
  insertParent?: ReturnType<typeof insertAccountCode>;
  /** Built when the record is about to be inserted: it carries the time. */
  insertRecord(): ReturnType<typeof insertNote> | ReturnType<typeof insertAccountComponent>;
};

type RecordKey = {
  networkId: string;
  root: string;
  commitment: string;
  source: string;
};

// The id of the package with `commitment`, found when the statement runs: the
// batch that uses it may have inserted the row in an earlier statement.
const packageIdOf = (commitment: string): SQL<string> =>
  sql`(select ${packagesTable.id} from ${packagesTable} where ${packagesTable.commitment} = ${commitment})`;

const insertAccountCode = (db: Database, { networkId, root }: RecordKey) =>
  db
    .insert(verifiedAccountCodeTable)
    .values({ networkId, code: root })
    .onConflictDoNothing({
      target: [verifiedAccountCodeTable.networkId, verifiedAccountCodeTable.code],
    });

// Records the package as a component of the account code, under the verified
// account the code has by then. A conflict is the root verified before by this
// very package. A verification from any other source takes over a playground
// record (see "Source" in GLOSSARY.md); any other conflict changes nothing
// and returns no row: already verified.
const insertAccountComponent = (
  db: Database,
  { networkId, root, commitment, source }: RecordKey,
) => {
  const now = new Date();
  const insert = db.insert(verifiedAccountComponentTable).values({
    verifiedAccountId: sql`(select ${verifiedAccountCodeTable.id} from ${verifiedAccountCodeTable} where ${verifiedAccountCodeTable.networkId} = ${networkId} and ${verifiedAccountCodeTable.code} = ${root})`,
    packageId: packageIdOf(commitment),
    packageCommitment: commitment,
    source,
    createdAt: now,
    updatedAt: now,
  });
  const target = [
    verifiedAccountComponentTable.verifiedAccountId,
    verifiedAccountComponentTable.packageCommitment,
  ];
  return (
    source === PLAYGROUND_SOURCE
      ? insert.onConflictDoNothing({ target })
      : insert.onConflictDoUpdate({
          target,
          set: { source, packageId: packageIdOf(commitment), createdAt: now, updatedAt: now },
          setWhere: eq(verifiedAccountComponentTable.source, PLAYGROUND_SOURCE),
        })
  ).returning({ id: verifiedAccountComponentTable.id });
};

// Keyed on the script root alone, so a taken-over record also takes this
// verification's package. Otherwise as `insertAccountComponent`.
const insertNote = (db: Database, { networkId, root, commitment, source }: RecordKey) => {
  const now = new Date();
  const insert = db.insert(verifiedNoteScriptTable).values({
    networkId,
    script: root,
    source,
    packageId: packageIdOf(commitment),
    packageCommitment: commitment,
    createdAt: now,
    updatedAt: now,
  });
  const target = [verifiedNoteScriptTable.networkId, verifiedNoteScriptTable.script];
  return (
    source === PLAYGROUND_SOURCE
      ? insert.onConflictDoNothing({ target })
      : insert.onConflictDoUpdate({
          target,
          set: {
            source,
            packageId: packageIdOf(commitment),
            packageCommitment: commitment,
            createdAt: now,
            updatedAt: now,
          },
          setWhere: eq(verifiedNoteScriptTable.source, PLAYGROUND_SOURCE),
        })
  ).returning({ id: verifiedNoteScriptTable.id });
};

const recordingOf = (db: Database, kind: Resource["kind"], key: RecordKey): Recording =>
  kind === "account"
    ? {
        alreadyVerified: "account component already verified",
        existingSource: async () => {
          const [existing] = await db
            .select({ source: verifiedAccountComponentTable.source })
            .from(verifiedAccountComponentTable)
            .innerJoin(
              verifiedAccountCodeTable,
              eq(verifiedAccountCodeTable.id, verifiedAccountComponentTable.verifiedAccountId),
            )
            .where(
              and(
                eq(verifiedAccountCodeTable.networkId, key.networkId),
                eq(verifiedAccountCodeTable.code, key.root),
                eq(verifiedAccountComponentTable.packageCommitment, key.commitment),
              ),
            );
          return existing?.source;
        },
        insertParent: insertAccountCode(db, key),
        insertRecord: () => insertAccountComponent(db, key),
      }
    : {
        alreadyVerified: "note already verified",
        existingSource: async () => {
          const [existing] = await db
            .select({ source: verifiedNoteScriptTable.source })
            .from(verifiedNoteScriptTable)
            .where(
              and(
                eq(verifiedNoteScriptTable.networkId, key.networkId),
                eq(verifiedNoteScriptTable.script, key.root),
              ),
            );
          return existing?.source;
        },
        insertRecord: () => insertNote(db, key),
      };

// Whether a verification from `source` leaves a record of `existing` source as
// it is: every record but the playground's, which any other source takes over.
const isRefused = (existing: string | undefined, source: string) =>
  existing !== undefined && (existing !== PLAYGROUND_SOURCE || source === PLAYGROUND_SOURCE);

class StoreTimeoutError extends Error {}

// Makes sure the package's artifact is stored, or gives up on a store that
// hangs. Without a package row the artifact is always written: a file may be
// left from a package the cleanup deleted, and come from another build of the
// same commitment. With a row, a stored file is left as it is. The write isn't
// cancelled: one that ends later stores this package's artifact all the same.
const storeMasp = async (
  maspStore: MaspStore,
  { commitment, masp, hasRow }: { commitment: string; masp: Uint8Array; hasRow: boolean },
) => {
  const store = async () => {
    if (!hasRow || !(await maspStore.get(commitment))) {
      await maspStore.put(commitment, masp);
    }
  };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new StoreTimeoutError("storing the artifact timed out")),
      MASP_PUT_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([store(), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Verifies that `project` compiles to the resource's package on `networkId`
 * and, when it does, records it: the package with its artifact, and the
 * verified account component or verified note keyed on the resource's root.
 * Returns whether it verified. Throws a 409 `HttpError` when the root is
 * already verified: for an account, by this very package, since an account
 * code is made of several; for a note, at all, since a note has one. A record
 * whose source is the playground's is taken over by a verification from any
 * other source instead. Throws a 413 when the package's row would be too
 * large to record.
 *
 * The artifact is stored first, then the package and its record in one batch:
 * a verification is recorded whole or not at all, and a package never exists
 * without its artifact. The artifact isn't part of the batch, so a
 * verification that fails or is refused after storing it leaves a file no
 * package uses, and of two first verifications of one package at once, either
 * build's file may be the one kept. Both are harmless: a file is keyed by the
 * commitment, which either build has
 * (docs/adr/0010-a-package-is-identified-by-its-dependency-commitment.md).
 */
export const verifyResource = async ({
  db,
  networkId,
  resource,
  project,
  source = "unknown",
  maspStore,
  apiCompile,
  signal,
}: {
  db: Database;
  networkId: string;
  resource: Resource;
  project: Project;
  source?: string;
  maspStore: MaspStore;
  apiCompile: ApiCompile;
  /** Aborts the build, as when the client went away. */
  signal?: AbortSignal;
}) => {
  const resourceId = resource.kind === "account" ? resource.accountId : resource.noteId;
  const build = await apiCompile.verify({
    project,
    networkId,
    resourceId,
    signal,
  });
  if (!build.verified) {
    return false;
  }
  const values = packageValues(project, build);
  if (rowBytes(values) > MAX_PACKAGE_ROW_BYTES) {
    throw new HttpError(413, "project too large to record");
  }
  // The root the verifier read on chain, which the record is keyed on.
  const { commitment, root } = build;
  const recording = recordingOf(db, resource.kind, { networkId, root, commitment, source });

  // A shortcut, so that a record that is refused stores no artifact. The batch
  // decides: a record another verification inserts from here on is refused
  // there.
  if (isRefused(await recording.existingSource(), source)) {
    throw new HttpError(409, recording.alreadyVerified);
  }
  const existingPackage = await db.query.packagesTable.findFirst({
    columns: { id: true },
    where: { commitment },
  });
  await storeMasp(maspStore, {
    commitment,
    masp: Buffer.from(build.masp, "base64"),
    hasRow: existingPackage !== undefined,
  });

  const insertPackage = db
    .insert(packagesTable)
    .values(values)
    .onConflictDoNothing({ target: packagesTable.commitment });
  // What makes a refused record leave no package: the one inserted above, when
  // the record's insert then changed nothing.
  const deleteUnusedPackage = db
    .delete(packagesTable)
    .where(and(eq(packagesTable.commitment, commitment), unreferencedPackage(db)));
  // After the artifact, which can take a while: the record's time is when it
  // is inserted.
  const insertRecord = recording.insertRecord();
  const [inserted] = recording.insertParent
    ? (
        await db.batch([insertPackage, recording.insertParent, insertRecord, deleteUnusedPackage])
      )[2]
    : (await db.batch([insertPackage, insertRecord, deleteUnusedPackage]))[1];
  if (!inserted) {
    throw new HttpError(409, recording.alreadyVerified);
  }
  return true;
};
