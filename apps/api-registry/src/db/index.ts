import type { BatchItem, BatchResponse } from "drizzle-orm/batch";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core/async/db";
import type { Request } from "express";

import type { relations } from "./relations.ts";

export { relations } from "./relations.ts";

/** The database `createApp` attached to the app handling `req`. */
export const getDb = (req: Request): Database => req.app.locals.db;

/** A statement built on a {@link Database}, not yet run. */
export type Statement = BatchItem<"sqlite">;

/**
 * The registry's database: Drizzle's SQLite queries with the registry's
 * relations, on whichever store runs them. `createApp` takes one; the file
 * store is `openSqliteDatabase` (./sqlite.ts), and a deployment may supply its
 * own. A query's result is awaited: a store may answer at once or later.
 *
 * It has no transaction to hold open, since not every store can: what must
 * change together goes in one `batch`.
 */
export type Database = SQLiteAsyncDatabase<"sync" | "async", unknown, typeof relations> & {
  /** Runs the statements in order: all of them take effect, or none. */
  batch<T extends Readonly<[Statement, ...Statement[]]>>(statements: T): Promise<BatchResponse<T>>;
};

/**
 * A batch that failed, and changed nothing. Its `cause` is the store's error,
 * whose message may hold SQL, values or a path: `hideQueryErrors` keeps it
 * from clients.
 */
export class DatabaseBatchError extends Error {
  constructor(options: { cause: unknown }) {
    super("database batch failed", options);
    this.name = "DatabaseBatchError";
  }
}
