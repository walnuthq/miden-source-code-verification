import { sql } from "drizzle-orm";

import db, { type Database } from "../db/index.ts";
import type { MaspStore } from "../storage/masp-store.ts";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// What verifications and deletions lock, so that a package, the records that
// reference it and its artifact change together. An arbitrary number: nothing
// else in this database takes an advisory lock. Transaction-level, the kind
// Hyperdrive supports.
const PACKAGES_LOCK = 24_185;

/** Held by a verification until it commits: several run at once, but no deletion. */
export const lockForVerification = async (tx: Transaction) => {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${PACKAGES_LOCK})`);
};

/**
 * Held by a deletion until it commits, alone: it sees every record the
 * verifications before it committed, and those after it see its deletions.
 * Gives up after 10 s, since new verifications queue behind it and one before
 * it may be stuck writing its artifact.
 */
export const lockForDeletion = async (tx: Transaction) => {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  await tx.execute(sql`select pg_advisory_xact_lock(${PACKAGES_LOCK})`);
};

/**
 * Deletes the artifact of `commitment` unless a package has it, as when a
 * verification stored it again since the caller last looked. Returns whether
 * it was deleted. Opens its own transaction, so call it outside of one.
 */
export const deleteUnusedMasp = (maspStore: MaspStore, commitment: string) =>
  db.transaction(async (tx) => {
    await lockForDeletion(tx);
    const used = await tx.query.packagesTable.findFirst({
      columns: { id: true },
      where: { commitment },
    });
    if (used) {
      return false;
    }
    await maspStore.delete(commitment);
    return true;
  });
