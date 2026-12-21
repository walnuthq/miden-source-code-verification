import { drizzle } from "drizzle-orm/d1";
import {
  type Database,
  DatabaseBatchError,
  relations,
  type Statement,
} from "miden-source-code-verification-api-registry/db";

/**
 * The registry's database on D1. The binding comes from the per-request `env`,
 * so it is resolved on each call rather than captured here.
 *
 * D1 has no transaction to hold open: its `batch` runs the statements in one
 * and commits all of them or none, which is what the registry asks of it.
 */
export const createD1Database = (getD1: () => D1Database): Database => {
  // Drizzle keeps the client it is given, and calls no other method of it.
  const client = {
    prepare: (query) => getD1().prepare(query),
    batch: (statements) => getD1().batch(statements),
  } as D1Database;
  const db = drizzle(client, { relations });
  const batch = db.batch.bind(db);
  return Object.assign(db, {
    batch: async <T extends Readonly<[Statement, ...Statement[]]>>(statements: T) => {
      try {
        return await batch(statements);
      } catch (error) {
        throw new DatabaseBatchError({ cause: error });
      }
    },
  });
};
