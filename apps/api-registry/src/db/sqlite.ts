import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";

import { type Database, DatabaseBatchError, relations, type Statement } from "./index.ts";

// How long a statement waits for another process's write before it fails as
// busy. The registry is one process; this is for a script or a shell on the
// same file.
const BUSY_TIMEOUT_MS = 5000;

// How Drizzle runs a built statement on a store that answers at once. Not in
// its types: `batch` below is the one place that relies on it.
type SyncStatement = { _prepare(): { execute(): { sync(): unknown } } };

/**
 * The registry's database in the SQLite file at `file`, created with its
 * directory when missing. It holds no table until `migrateSqliteDatabase` ran.
 */
export const openSqliteDatabase = (file: string): Database => {
  mkdirSync(path.dirname(file), { recursive: true });
  const client = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS });
  // WAL lets another process read while this one writes. Foreign keys are off
  // by default in SQLite, and the cascades rely on them.
  client.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
  const db = drizzle({ client, relations });
  return Object.assign(db, {
    batch: async <T extends Readonly<[Statement, ...Statement[]]>>(statements: T) => {
      try {
        // `immediate` takes the write lock now, not at the first write, so a
        // batch never fails halfway on a lock another process holds.
        client.exec("begin immediate");
        try {
          // Nothing is awaited between `begin` and `commit`, so no other query
          // of this process runs inside the transaction.
          const results = statements.map((statement) =>
            (statement as unknown as SyncStatement)._prepare().execute().sync(),
          );
          client.exec("commit");
          return results as BatchResponse<T>;
        } catch (error) {
          // SQLite has rolled back by itself after some errors (a full disk):
          // a second rollback would throw, and hide the first error.
          if (client.isTransaction) {
            client.exec("rollback");
          }
          throw error;
        }
      } catch (error) {
        throw new DatabaseBatchError({ cause: error });
      }
    },
  });
};

type BatchResponse<T extends readonly Statement[]> = { [K in keyof T]: T[K]["_"]["result"] };

/** Applies the migrations in `folder` that the file doesn't have yet. */
export const migrateSqliteDatabase = (file: string, folder: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  const client = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS });
  try {
    client.exec("pragma foreign_keys = on;");
    migrate(drizzle({ client }), { migrationsFolder: folder });
  } finally {
    client.close();
  }
};
