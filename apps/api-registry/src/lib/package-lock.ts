import { sql } from "drizzle-orm";

import db, { type Database } from "../db/index.ts";
import type { MaspStore } from "../storage/masp-store.ts";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// Verifications and deletions take two advisory locks, so that records, their
// packages and the artifacts change together. Transaction-level ones, which
// Hyperdrive supports.
//
// The records lock: shared by verifications, held alone while records and the
// account codes they leave empty are deleted. The store isn't called with it
// held alone, so a store that hangs can't stop every verification.
//
// A package's lock: shared by its verifications, held alone while it and its
// artifact are deleted. Until that deletion settles, nothing can store the
// artifact again for it to remove. So a deletion has no timeout: past one, it
// could still remove an artifact stored since. Losing the database connection
// during one leaves that risk.
//
// An arbitrary number: nothing else in this database takes an advisory lock.
const LOCK = 24_185;

// The second, 32-bit key of a package's lock. Two packages sharing one would
// only wait for each other.
const packageKey = (commitment: string) => Number.parseInt(commitment.slice(2, 10), 16) | 0;

/** Held by a verification of `commitment` until it commits. */
export const lockForVerification = async (tx: Transaction, commitment: string) => {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${LOCK})`);
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${LOCK}, ${packageKey(commitment)})`);
};

// New verifications queue behind a waiting deletion, and one before it may be
// stuck writing its artifact.
const giveUpAfter10Seconds = (tx: Transaction) => tx.execute(sql`set local lock_timeout = '10s'`);

/**
 * Held by a deletion of records until it commits: it sees every record the
 * verifications before it committed, and those after it see its deletions.
 * Gives up after 10 s.
 */
export const lockForRecordDeletion = async (tx: Transaction) => {
  await giveUpAfter10Seconds(tx);
  await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
};

/**
 * Held by a deletion of the package `commitment`, or of its artifact, until it
 * commits. Gives up after 10 s.
 */
export const lockForPackageDeletion = async (tx: Transaction, commitment: string) => {
  await giveUpAfter10Seconds(tx);
  await tx.execute(sql`select pg_advisory_xact_lock(${LOCK}, ${packageKey(commitment)})`);
};

/**
 * Deletes the artifact of `commitment` unless a package has it, as when a
 * verification stored it again since the caller's failed. Opens its own transaction, so call it outside of one.
 */
export const deleteUnusedMasp = (maspStore: MaspStore, commitment: string) =>
  db.transaction(async (tx) => {
    await lockForPackageDeletion(tx, commitment);
    const used = await tx.query.packagesTable.findFirst({
      columns: { id: true },
      where: { commitment },
    });
    if (!used) {
      await maspStore.delete(commitment);
    }
  });
