import { and, count, countDistinct, eq, ne, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import type { PackageUse } from "miden-source-code-verification-utils/api-registry";

import { PLAYGROUND_SOURCE } from "../lib/playground.ts";
import db from "./index.ts";
import {
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "./schema.ts";

export const getPackage = (commitment: string) =>
  db.query.packagesTable.findFirst({
    where: { commitment },
  });

// How many verified records the lists answer for a package on each network, in
// the order of the network's identifier. A network with none is left out.
const countPackageUses = (packageId: string): Promise<PackageUse["usedBy"]> => {
  const uses = unionAll(
    db
      .select({
        networkId: verifiedAccountCodeTable.networkId,
        accountId: sql<string | null>`${verifiedAccountCodeTable.id}`.as("account_id"),
        noteId: sql<string | null>`null::uuid`.as("note_id"),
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
        accountId: sql<string | null>`null::uuid`.as("account_id"),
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
export const getPackageUse = async (commitment: string): Promise<PackageUse | undefined> => {
  const row = await db.query.packagesTable.findFirst({
    columns: {
      id: true,
      name: true,
      type: true,
      commitment: true,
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
    name: row.name,
    type: row.type,
    commitment: row.commitment,
    entrypoint: row.entrypoint,
    builtWith: row.builtWith,
    createdAt: row.createdAt.toISOString(),
    usedBy: await countPackageUses(row.id),
  };
};
