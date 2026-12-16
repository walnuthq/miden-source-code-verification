import { and, eq, inArray, lt, notExists } from "drizzle-orm";

import db from "../db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../db/schema.ts";
import type { MaspStore } from "../storage/masp-store.ts";
import { deleteUnusedMasp, lockForDeletion } from "./package-lock.ts";
import { PLAYGROUND_SOURCE, PLAYGROUND_TTL_MS } from "./playground.ts";

const unique = <T>(values: T[]) => [...new Set(values)];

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
  const deleted = await db.transaction(async (tx) => {
    await lockForDeletion(tx);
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
      .delete(packagesTable)
      .where(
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
        ),
      )
      .returning({ commitment: packagesTable.commitment });

    return { components, notes, accounts, packages };
  });

  // Deleted after the rows, so a row never outlives its artifact. A package
  // verified again since then keeps its own. With its row gone, the next
  // cleanup wouldn't find an artifact this one left, so a failure doesn't stop
  // the others.
  let masps = 0;
  const errors: unknown[] = [];
  for (const { commitment } of deleted.packages) {
    try {
      if (await deleteUnusedMasp(maspStore, commitment)) {
        masps += 1;
      }
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    throw errors[0];
  }

  return {
    verifiedAccountComponents: deleted.components.length,
    verifiedAccounts: deleted.accounts.length,
    verifiedNotes: deleted.notes.length,
    packages: deleted.packages.length,
    masps,
  };
};
