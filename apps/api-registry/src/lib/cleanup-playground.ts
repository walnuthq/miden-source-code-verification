import { and, eq, inArray, lt, notExists } from "drizzle-orm";

import db from "../db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../db/schema.ts";
import type { MaspStore } from "../storage/masp-store.ts";
import { lockForPackageDeletion, lockForRecordDeletion, type Transaction } from "./package-lock.ts";
import { PLAYGROUND_SOURCE, PLAYGROUND_TTL_MS } from "./playground.ts";

const unique = <T>(values: T[]) => [...new Set(values)];

// The packages no verified account component or note references.
const unreferenced = (tx: Transaction) =>
  and(
    notExists(
      tx
        .select({ id: verifiedAccountComponentTable.id })
        .from(verifiedAccountComponentTable)
        .where(eq(verifiedAccountComponentTable.packageId, packagesTable.id)),
    ),
    notExists(
      tx
        .select({ id: verifiedNoteScriptTable.id })
        .from(verifiedNoteScriptTable)
        .where(eq(verifiedNoteScriptTable.packageId, packagesTable.id)),
    ),
  );

// Deletes a package with its artifact, unless a verification has used it
// since it was listed. Returns whether it did. An artifact that can't be
// deleted keeps its row, so the next cleanup finds it again.
const deleteUnreferencedPackage = (maspStore: MaspStore, commitment: string) =>
  db.transaction(async (tx) => {
    await lockForPackageDeletion(tx, commitment);
    const [deleted] = await tx
      .delete(packagesTable)
      .where(and(eq(packagesTable.commitment, commitment), unreferenced(tx)))
      .returning({ id: packagesTable.id });
    if (!deleted) {
      return false;
    }
    await maspStore.delete(commitment);
    return true;
  });

// Removes the playground's verified account components and notes older than
// `PLAYGROUND_TTL_MS`, then the account codes they leave without a component,
// and every package nothing references any more, along with its artifact. Not
// only the packages of the records it deletes: a playground note another
// source took over with a different package left its own behind. A package or
// account code another source also verified stays.
export const cleanupPlaygroundResources = async ({
  maspStore,
  now = new Date(),
}: {
  maspStore: MaspStore;
  now?: Date;
}) => {
  const cutoff = new Date(now.getTime() - PLAYGROUND_TTL_MS);
  const { components, notes, accounts, unused } = await db.transaction(async (tx) => {
    await lockForRecordDeletion(tx);
    const components = await tx
      .delete(verifiedAccountComponentTable)
      .where(
        and(
          eq(verifiedAccountComponentTable.source, PLAYGROUND_SOURCE),
          lt(verifiedAccountComponentTable.createdAt, cutoff),
        ),
      )
      .returning({
        verifiedAccountId: verifiedAccountComponentTable.verifiedAccountId,
      });
    const notes = await tx
      .delete(verifiedNoteScriptTable)
      .where(
        and(
          eq(verifiedNoteScriptTable.source, PLAYGROUND_SOURCE),
          lt(verifiedNoteScriptTable.createdAt, cutoff),
        ),
      )
      .returning({ id: verifiedNoteScriptTable.id });

    const accountIds = unique(components.map((c) => c.verifiedAccountId));
    const accounts = accountIds.length
      ? await tx
          .delete(verifiedAccountCodeTable)
          .where(
            and(
              inArray(verifiedAccountCodeTable.id, accountIds),
              notExists(
                tx
                  .select({ id: verifiedAccountComponentTable.id })
                  .from(verifiedAccountComponentTable)
                  .where(
                    eq(
                      verifiedAccountComponentTable.verifiedAccountId,
                      verifiedAccountCodeTable.id,
                    ),
                  ),
              ),
            ),
          )
          .returning({ id: verifiedAccountCodeTable.id })
      : [];

    const packages = await tx
      .select({ commitment: packagesTable.commitment })
      .from(packagesTable)
      .where(unreferenced(tx));

    return { components, notes, accounts, unused: packages };
  });

  // Each in its own transaction, which only holds up verifications of that
  // package. A failure ends the cleanup; the next one resumes it.
  let packages = 0;
  for (const { commitment } of unused) {
    if (await deleteUnreferencedPackage(maspStore, commitment)) {
      packages += 1;
    }
  }

  return {
    verifiedAccountComponents: components.length,
    verifiedAccounts: accounts.length,
    verifiedNotes: notes.length,
    packages,
    masps: packages,
  };
};
