import { DrizzleQueryError } from "drizzle-orm";
import type { ErrorRequestHandler } from "express";

import { DatabaseBatchError } from "../db/index.ts";

// Drizzle's message for a failed query is the SQL text and its parameters, and
// a failed batch's cause is the store's own error, which may name a table, a
// value or the database file; the error handler would answer either as is.
// Mounted just before it: the client gets a fixed message, and the handler
// still logs the original as the `cause`.
export const hideQueryErrors: ErrorRequestHandler = (error: unknown, _req, _res, next) => {
  next(
    error instanceof DrizzleQueryError || error instanceof DatabaseBatchError
      ? new Error("database query failed", { cause: error })
      : error,
  );
};
