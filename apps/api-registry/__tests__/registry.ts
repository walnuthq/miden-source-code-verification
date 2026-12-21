import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Express } from "express";
import { request } from "miden-source-code-verification-test-utils";
import { afterAll, beforeAll, beforeEach } from "vitest";

import { createApp } from "../src/app.ts";
import type { Database } from "../src/db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../src/db/schema.ts";
import { migrateSqliteDatabase, openSqliteDatabase } from "../src/db/sqlite.ts";
import { createFsMaspStore, type MaspStore } from "../src/storage/masp-store.ts";

/** The registry's migrations, which each store's tests apply to their own database. */
export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../drizzle");

/**
 * Gives the tests of a file, or of a `describe`, a database of their own,
 * emptied before each test. Called where the hooks go; the function it returns
 * answers the database from inside a hook or a test. The cases under `cases/`
 * take one, so each store runs them on its own database.
 */
export type UseDatabase = () => () => Database;

/** Deletes every record: children first, though the cascades would do it. */
export const clearRecords = (db: Database) =>
  db.batch([
    db.delete(verifiedAccountComponentTable),
    db.delete(verifiedNoteScriptTable),
    db.delete(verifiedAccountCodeTable),
    db.delete(packagesTable),
  ]);

/** A {@link UseDatabase} on a migrated SQLite file in a temporary directory. */
export const useSqliteDatabase: UseDatabase = () => {
  let dir = "";
  let db: Database | undefined;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "registry-db-"));
    const file = path.join(dir, "registry.sqlite");
    migrateSqliteDatabase(file, MIGRATIONS_DIR);
    db = openSqliteDatabase(file);
  });
  beforeEach(async () => {
    await clearRecords(database());
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const database = () => {
    if (!db) {
      throw new Error("the database is opened by a hook: use it in a test or a later hook");
    }
    return db;
  };
  return database;
};

/** A directory of artifacts of the file's own, emptied before each test. */
export const useMaspStore = (): (() => MaspStore) => {
  let dir = "";
  let maspStore: MaspStore | undefined;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "registry-masp-"));
    maspStore = createFsMaspStore(dir);
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return () => {
    if (!maspStore) {
      throw new Error("the store is created by a hook: use it in a test or a later hook");
    }
    return maspStore;
  };
};

/**
 * A registry of the file's own, in process: the app on a temporary SQLite file
 * and a temporary directory of artifacts. Its api-compile is the real one at
 * `API_COMPILE_URL` unless `options` gives another.
 */
export const useRegistry = (options: Parameters<typeof createApp>[0] = {}) => {
  const db = useSqliteDatabase();
  const maspStore = useMaspStore();
  let app: Express | undefined;
  beforeEach(() => {
    app = createApp({ db: db(), maspStore: maspStore(), ...options });
  });
  const send = (prefix: string) => {
    const to = () => {
      if (!app) {
        throw new Error("the app is created by a hook: use it in a test or a later hook");
      }
      return request(app);
    };
    return {
      get: (route: string) => to().get(`${prefix}${route}`),
      post: (route: string) => to().post(`${prefix}${route}`),
    };
  };
  return { db, maspStore, api: send(""), apiV1: send("/v1") };
};

/**
 * A database for the tests that must not reach one: any use of it fails the
 * test. Without it, `createApp` would open the file at `DATABASE_PATH`.
 */
export const noDatabase = new Proxy({} as Database, {
  get: (_target, property) => {
    throw new Error(`no query was expected, but the database's ${String(property)} was read`);
  },
});
