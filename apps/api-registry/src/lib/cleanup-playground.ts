import { and, eq, lt, notExists } from "drizzle-orm";

import type { Database } from "../db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../db/schema.ts";
import { unreferencedPackage } from "../db/unreferenced-package.ts";
import { PLAYGROUND_SOURCE, PLAYGROUND_TTL_MS } from "./playground.ts";

// Removes the playground's verified account components and notes older than
// `PLAYGROUND_TTL_MS`, then every account code without a component and every
// package nothing references any more. Not only the packages of the records it
// deletes: a playground note another source took over with a different
// package left its own behind. A package or account code another source also
// verified stays.
//
// One batch, so a verification sees all of it or none. Each statement finds
// its rows itself, since a list of ids could pass the parameters a statement
// may bind. No artifact is deleted: nothing could keep a verification under
// way from needing the file, and one left behind is harmless, as it is keyed
// by its commitment.
export const cleanupPlaygroundResources = async ({
  db,
  now = new Date(),
}: {
  db: Database;
  now?: Date;
}) => {
  const cutoff = new Date(now.getTime() - PLAYGROUND_TTL_MS);
  const [components, notes, accounts, packages] = await db.batch([
    db
      .delete(verifiedAccountComponentTable)
      .where(
        and(
          eq(verifiedAccountComponentTable.source, PLAYGROUND_SOURCE),
          lt(verifiedAccountComponentTable.createdAt, cutoff),
        ),
      )
      .returning({ id: verifiedAccountComponentTable.id }),
    db
      .delete(verifiedNoteScriptTable)
      .where(
        and(
          eq(verifiedNoteScriptTable.source, PLAYGROUND_SOURCE),
          lt(verifiedNoteScriptTable.createdAt, cutoff),
        ),
      )
      .returning({ id: verifiedNoteScriptTable.id }),
    // Every one, not only those the first statement emptied: a verification
    // inserts an account code and its component in one batch, so none is ever
    // waiting for its first.
    db
      .delete(verifiedAccountCodeTable)
      .where(
        notExists(
          db
            .select({ id: verifiedAccountComponentTable.id })
            .from(verifiedAccountComponentTable)
            .where(
              eq(verifiedAccountComponentTable.verifiedAccountId, verifiedAccountCodeTable.id),
            ),
        ),
      )
      .returning({ id: verifiedAccountCodeTable.id }),
    db.delete(packagesTable).where(unreferencedPackage(db)).returning({ id: packagesTable.id }),
  ]);

  return {
    verifiedAccountComponents: components.length,
    verifiedAccounts: accounts.length,
    verifiedNotes: notes.length,
    packages: packages.length,
  };
};
