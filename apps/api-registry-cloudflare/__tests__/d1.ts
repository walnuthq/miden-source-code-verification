import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, beforeEach } from "vitest";
import { getPlatformProxy } from "wrangler";

import {
  clearRecords,
  MIGRATIONS_DIR,
  type UseDatabase,
} from "../../api-registry/__tests__/registry.ts";
import { createD1Database } from "../src/d1-database";

// The registry's migrations as Wrangler applies them: each folder's
// `migration.sql`, in the order of the folders' names, a statement at a time.
const migrationStatements = () =>
  readdirSync(MIGRATIONS_DIR)
    .toSorted()
    .flatMap((folder) =>
      readFileSync(path.join(MIGRATIONS_DIR, folder, "migration.sql"), "utf8").split(
        "--> statement-breakpoint",
      ),
    )
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");

/**
 * A `UseDatabase` on Wrangler's local D1: a database of the file's own, kept in
 * memory, migrated once and emptied before each test. No network.
 */
export const useD1Database: UseDatabase = () => {
  let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>> | undefined;
  const d1 = () => {
    if (!proxy) {
      throw new Error("the database is opened by a hook: use it in a test or a later hook");
    }
    return proxy.env.DB;
  };
  const db = createD1Database(d1);
  beforeAll(async () => {
    proxy = await getPlatformProxy<{ DB: D1Database }>({
      configPath: path.join(import.meta.dirname, "wrangler.d1.jsonc"),
      persist: false,
      remoteBindings: false,
    });
    for (const statement of migrationStatements()) {
      await d1().prepare(statement).run();
    }
  });
  beforeEach(async () => {
    await clearRecords(db);
  });
  afterAll(async () => {
    await proxy?.dispose();
  });
  return () => db;
};
