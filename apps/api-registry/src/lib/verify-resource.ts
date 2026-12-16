import { eq, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { VerifyResponse } from "miden-source-code-verification-utils/api-compile";
import { HttpError } from "miden-source-code-verification-utils/http-errors";
import type { Project } from "miden-source-code-verification-utils/project";

import db from "../db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../db/schema.ts";
import type { MaspStore } from "../storage/masp-store.ts";
import type { ApiCompile } from "./api-compile.ts";
import { MASP_PUT_TIMEOUT_MS } from "./constants.ts";
import { deleteUnusedMasp, lockForVerification, type Transaction } from "./package-lock.ts";
import { PLAYGROUND_SOURCE } from "./playground.ts";

// The on-chain resource a verification or a lookup is for, named by its id.
export type Resource = { kind: "account"; accountId: string } | { kind: "note"; noteId: string };

// The conflict clause of a verified record's insert: a conflict is the root
// verified before, or by a concurrent verification that committed first. A
// verification from any other source takes over a playground record with
// `set` (see "Source" in GLOSSARY.md). Any other conflict changes nothing and
// returns no row: already verified.
const onConflictTakeOverPlayground = <TSet, TInsert>(
  insert: {
    onConflictDoNothing(config: { target: PgColumn[] }): TInsert;
    onConflictDoUpdate(config: { target: PgColumn[]; set: TSet; setWhere: SQL }): TInsert;
  },
  {
    source,
    target,
    sourceColumn,
    set,
  }: {
    source: string;
    target: PgColumn[];
    sourceColumn: PgColumn;
    set: TSet;
  },
) =>
  source === PLAYGROUND_SOURCE
    ? insert.onConflictDoNothing({ target })
    : insert.onConflictDoUpdate({
        target,
        set,
        setWhere: eq(sourceColumn, PLAYGROUND_SOURCE),
      });

// The package's row: inserted, or found when it exists, whether from an
// earlier verification or a concurrent one. One found
// (not `isNew`) normally has its artifact: the verification that inserted it
// stored that before its commit made the row visible.
const insertPackage = async (
  tx: Transaction,
  { name, entrypoint }: Project,
  build: VerifyResponse,
) => {
  const [inserted] = await tx
    .insert(packagesTable)
    .values({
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
    })
    .onConflictDoNothing({ target: packagesTable.commitment })
    .returning({ id: packagesTable.id });
  if (inserted) {
    return { id: inserted.id, isNew: true };
  }
  const existing = await tx.query.packagesTable.findFirst({
    columns: { id: true },
    where: { commitment: build.commitment },
  });
  if (!existing) {
    throw new Error("insert package conflicted, but no row has its commitment");
  }
  return { id: existing.id, isNew: false };
};

// The account code's verified account: inserted, or found when it exists,
// whether from an earlier verification or a concurrent one that inserted it
// since this one started.
const insertVerifiedAccount = async (tx: Transaction, networkId: string, code: string) => {
  const [inserted] = await tx
    .insert(verifiedAccountCodeTable)
    .values({ networkId, code })
    .onConflictDoNothing({
      target: [verifiedAccountCodeTable.networkId, verifiedAccountCodeTable.code],
    })
    .returning({ id: verifiedAccountCodeTable.id });
  if (inserted) {
    return inserted.id;
  }
  const existing = await tx.query.verifiedAccountCodeTable.findFirst({
    columns: { id: true },
    where: { networkId, code },
  });
  if (!existing) {
    throw new Error("insert verified account conflicted, but no row has its code");
  }
  return existing.id;
};

// Records the package as a component of the account code, under the verified
// account the code already has, or a new one.
const insertAccountComponent = async (
  tx: Transaction,
  {
    networkId,
    code,
    packageId,
    packageCommitment,
    source,
  }: {
    networkId: string;
    code: string;
    packageId: string;
    packageCommitment: string;
    source: string;
  },
) => {
  const verifiedAccountId = await insertVerifiedAccount(tx, networkId, code);
  // Keyed on the package within the code: the root is verified by this very
  // package.
  const now = new Date();
  const [inserted] = await onConflictTakeOverPlayground(
    tx
      .insert(verifiedAccountComponentTable)
      .values({ verifiedAccountId, packageId, packageCommitment, source }),
    {
      source,
      target: [
        verifiedAccountComponentTable.verifiedAccountId,
        verifiedAccountComponentTable.packageCommitment,
      ],
      sourceColumn: verifiedAccountComponentTable.source,
      set: { source, packageId, createdAt: now, updatedAt: now },
    },
  ).returning({ id: verifiedAccountComponentTable.id });
  if (!inserted) {
    throw new HttpError(409, "account component already verified");
  }
};

const insertNote = async (
  tx: Transaction,
  {
    networkId,
    script,
    packageId,
    packageCommitment,
    source,
  }: {
    networkId: string;
    script: string;
    packageId: string;
    packageCommitment: string;
    source: string;
  },
) => {
  // Keyed on the script root alone, so a taken-over record also takes this
  // verification's package.
  const now = new Date();
  const [inserted] = await onConflictTakeOverPlayground(
    tx
      .insert(verifiedNoteScriptTable)
      .values({ networkId, script, source, packageId, packageCommitment }),
    {
      source,
      target: [verifiedNoteScriptTable.networkId, verifiedNoteScriptTable.script],
      sourceColumn: verifiedNoteScriptTable.source,
      set: {
        source,
        packageId,
        packageCommitment,
        createdAt: now,
        updatedAt: now,
      },
    },
  ).returning({ id: verifiedNoteScriptTable.id });
  if (!inserted) {
    throw new HttpError(409, "note already verified");
  }
};

class StoreTimeoutError extends Error {}

// Makes sure the package's artifact is stored, or gives up on a store that
// hangs. A package that already had a row normally has its artifact, which is
// then left as it is: only a cleanup that failed after deleting it leaves the
// row without one. The write isn't cancelled: one that ends later stores
// this package's artifact all the same, which a retry uses or rewrites.
const storeMasp = async (
  maspStore: MaspStore,
  { commitment, masp, isNew }: { commitment: string; masp: Uint8Array; isNew: boolean },
) => {
  const store = async () => {
    if (isNew || !(await maspStore.get(commitment))) {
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
 * other source instead.
 */
export const verifyResource = async ({
  networkId,
  resource,
  project,
  source = "unknown",
  maspStore,
  apiCompile,
  signal,
}: {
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
  // The root the verifier read on chain, which the record is keyed on.
  const { commitment, root } = build;
  let artifactSent = false;
  try {
    // The package and its record commit together: a verification is recorded
    // whole or not at all.
    await db.transaction(async (tx) => {
      await lockForVerification(tx, commitment);
      const { id: packageId, isNew } = await insertPackage(tx, project, build);
      if (resource.kind === "account") {
        await insertAccountComponent(tx, {
          networkId,
          code: root,
          packageId,
          packageCommitment: commitment,
          source,
        });
      } else {
        await insertNote(tx, {
          networkId,
          script: root,
          packageId,
          packageCommitment: commitment,
          source,
        });
      }
      // Stored once the record is accepted, so a refused one leaves no
      // artifact, and before the commit, so a package never exists without its
      // own. The cost is a transaction open for the time of the write.
      artifactSent = true;
      await storeMasp(maspStore, {
        commitment,
        masp: Buffer.from(build.masp, "base64"),
        isNew,
      });
    });
  } catch (error) {
    // The write or the commit failed, maybe after the artifact was stored. If
    // deleting it fails too, as when the database is down or the client's
    // disconnection closed its connection, it stays until a retry rewrites it:
    // the error to answer is the first one. Not tried on a store that hangs,
    // which would hang again.
    if (artifactSent && !(error instanceof StoreTimeoutError)) {
      await deleteUnusedMasp(maspStore, commitment).catch(() => {});
    }
    throw error;
  }
  return true;
};
