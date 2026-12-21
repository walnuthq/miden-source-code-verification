import { setTimeout } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../../src/db/schema.ts";
import { cleanupPlaygroundResources } from "../../src/lib/cleanup-playground.ts";
import { PLAYGROUND_SOURCE } from "../../src/lib/playground.ts";
import { verifyResource } from "../../src/lib/verify-resource.ts";
import type { MaspStore } from "../../src/storage/masp-store.ts";
import { fakeApiCompile } from "../fake-api-compile.ts";
import { type UseDatabase, useMaspStore } from "../registry.ts";

// Runs the cleanup in-process, on the store's database and an fs store.

const NOW = new Date("2026-10-20T12:00:00Z");
const OLD = new Date("2026-10-19T11:00:00Z"); // 25 h before NOW
const RECENT = new Date("2026-10-19T13:00:00Z"); // 23 h before NOW

const hex = (byte: string) => `0x${byte.repeat(32)}`;

const firstId = ([row]: { id: string }[]) => {
  if (!row) {
    throw new Error("insert failed");
  }
  return row.id;
};

/** What the playground cleanup deletes, on whichever store `useDatabase` gives. */
export const cleanupPlaygroundCases = (useDatabase: UseDatabase) => {
  describe("cleanupPlaygroundResources", () => {
    const database = useDatabase();
    const store = useMaspStore();

    const insertPackage = async (commitment: string) => {
      await store().put(commitment, Buffer.from("release"));
      const rows = await database()
        .insert(packagesTable)
        .values({
          commitment,
          readOnly: {},
          parameters: {},
        })
        .returning({ id: packagesTable.id });
      return { id: firstId(rows), commitment };
    };

    type StoredPackage = Awaited<ReturnType<typeof insertPackage>>;

    const insertAccount = async (code: string) => {
      const rows = await database()
        .insert(verifiedAccountCodeTable)
        .values({ networkId: "mtst", code })
        .returning({ id: verifiedAccountCodeTable.id });
      return firstId(rows);
    };

    // With the package's commitment, since an account code has one component
    // per package commitment.
    const insertComponent = (
      verifiedAccountId: string,
      { id: packageId, commitment: packageCommitment }: StoredPackage,
      source: string,
      createdAt: Date,
    ) =>
      database().insert(verifiedAccountComponentTable).values({
        verifiedAccountId,
        packageId,
        packageCommitment,
        source,
        createdAt,
      });

    const insertNote = (
      script: string,
      { id: packageId, commitment: packageCommitment }: StoredPackage,
      source: string,
      createdAt: Date,
    ) =>
      database().insert(verifiedNoteScriptTable).values({
        networkId: "mtst",
        script,
        packageId,
        packageCommitment,
        source,
        createdAt,
      });

    // Verifies an account of code `root` as another source, with the package
    // `commitment`.
    const verifyAccount = (maspStore: MaspStore, root: string, commitment: string) =>
      verifyResource({
        db: database(),
        networkId: "mtst",
        resource: { kind: "account", accountId: "0x858c680a7a66d2916230cc8c2a6c98" },
        project: { files: {}, entrypoint: ".", name: "counter" },
        source: "miden-verify",
        maspStore,
        apiCompile: fakeApiCompile({
          verify: async () => ({
            verified: true,
            masp: Buffer.from("release").toString("base64"),
            commitment,
            root,
            kind: "account-component",
            manifest: { exports: [], dependencies: [] },
            readOnly: {},
            callsForeign: {},
            files: {},
            diagnostics: [],
            builtWith: "miden-assembly 0.36.6",
          }),
        }),
      });

    const ids = async () => ({
      packages: (await database().select().from(packagesTable)).map((p) => p.commitment),
      accounts: (await database().select().from(verifiedAccountCodeTable)).map((a) => a.code),
      components: (await database().select().from(verifiedAccountComponentTable)).length,
      notes: (await database().select().from(verifiedNoteScriptTable)).map((n) => n.script),
    });

    const cleanup = () => cleanupPlaygroundResources({ db: database(), now: NOW });

    it("deletes old playground verifications and what only they used, but no artifact", async () => {
      // An old playground account, alone with its package.
      const oldAccount = await insertAccount(hex("01"));
      const oldPackage = await insertPackage(hex("a1"));
      await insertComponent(oldAccount, oldPackage, PLAYGROUND_SOURCE, OLD);
      // An old playground note, alone with its package.
      const notePackage = await insertPackage(hex("a2"));
      await insertNote(hex("02"), notePackage, PLAYGROUND_SOURCE, OLD);

      const result = await cleanup();

      expect(result).toEqual({
        verifiedAccountComponents: 1,
        verifiedAccounts: 1,
        verifiedNotes: 1,
        packages: 2,
      });
      expect(await ids()).toEqual({
        packages: [],
        accounts: [],
        components: 0,
        notes: [],
      });
      // A verification under way may need them, and nothing can hold it back.
      for (const commitment of [hex("a1"), hex("a2")]) {
        expect(await store().get(commitment)).not.toBeNull();
      }
    });

    it("keeps recent ones, other sources', and anything still shared", async () => {
      // A recent playground account.
      const recentAccount = await insertAccount(hex("01"));
      const recentPackage = await insertPackage(hex("a1"));
      await insertComponent(recentAccount, recentPackage, PLAYGROUND_SOURCE, RECENT);
      // An old account another client verified.
      const otherAccount = await insertAccount(hex("02"));
      const sharedPackage = await insertPackage(hex("a2"));
      await insertComponent(otherAccount, sharedPackage, "miden-verify", OLD);
      // An old playground account sharing that package, and with a second
      // component another client verified.
      const mixedAccount = await insertAccount(hex("03"));
      const playgroundPackage = await insertPackage(hex("a3"));
      await insertComponent(mixedAccount, sharedPackage, PLAYGROUND_SOURCE, OLD);
      await insertComponent(mixedAccount, playgroundPackage, "web-verifier", OLD);
      // An old note another client verified.
      const notePackage = await insertPackage(hex("a4"));
      await insertNote(hex("04"), notePackage, "unknown", OLD);

      const result = await cleanup();

      expect(result).toEqual({
        verifiedAccountComponents: 1,
        verifiedAccounts: 0,
        verifiedNotes: 0,
        packages: 0,
      });
      const after = await ids();
      expect(after.accounts.sort()).toEqual([hex("01"), hex("02"), hex("03")]);
      expect(after.packages.sort()).toEqual([hex("a1"), hex("a2"), hex("a3"), hex("a4")]);
      expect(after.components).toBe(3);
      expect(after.notes).toEqual([hex("04")]);
    });

    it("deletes a package left when another source took over its note", async () => {
      await insertPackage(hex("a1"));
      const current = await insertPackage(hex("a2"));
      // As the takeover leaves it: the note points at the other package.
      await insertNote(hex("01"), current, "miden-verify", OLD);

      const result = await cleanup();

      expect(result).toMatchObject({ verifiedNotes: 0, packages: 1 });
      expect((await ids()).packages).toEqual([current.commitment]);
    });

    it("deletes an account code with no component, whatever left it so", async () => {
      await insertAccount(hex("01"));

      expect(await cleanup()).toMatchObject({ verifiedAccountComponents: 0, verifiedAccounts: 1 });

      expect((await ids()).accounts).toEqual([]);
    });

    it("deletes more records than a statement may bind parameters", async () => {
      const oldPackage = await insertPackage(hex("a1"));
      const count = 120;
      // Ten per statement, each of five values.
      for (let start = 0; start < count; start += 10) {
        await database()
          .insert(verifiedNoteScriptTable)
          .values(
            Array.from({ length: 10 }, (_, n) => ({
              networkId: "mtst",
              script: `0x${(start + n).toString(16).padStart(64, "0")}`,
              packageId: oldPackage.id,
              packageCommitment: oldPackage.commitment,
              source: PLAYGROUND_SOURCE,
              createdAt: OLD,
            })),
          );
      }

      expect(await cleanup()).toMatchObject({ verifiedNotes: count, packages: 1 });

      expect(await ids()).toMatchObject({ packages: [], notes: [] });
    });

    it("keeps a component being verified into an account code it empties", async () => {
      const account = await insertAccount(hex("01"));
      const oldPackage = await insertPackage(hex("a1"));
      await insertComponent(account, oldPackage, PLAYGROUND_SOURCE, OLD);
      // The verification is storing its artifact, and records only once the
      // cleanup has run.
      let onStoring = () => {};
      const storing = new Promise<void>((resolve) => {
        onStoring = resolve;
      });
      const slowStore: MaspStore = {
        ...store(),
        put: async (commitment, masp) => {
          onStoring();
          await setTimeout(300);
          await store().put(commitment, masp);
        },
      };
      const verification = verifyAccount(slowStore, hex("01"), hex("a2"));
      await storing;

      expect(await cleanup()).toMatchObject({ verifiedAccounts: 1, packages: 1 });

      // It inserts the account code again, with its component.
      expect(await verification).toBe(true);
      expect(await ids()).toEqual({
        packages: [hex("a2")],
        accounts: [hex("01")],
        components: 1,
        notes: [],
      });
    });

    it("leaves a verification under way its package's artifact", async () => {
      const oldPackage = await insertPackage(hex("a1"));
      await insertNote(hex("01"), oldPackage, PLAYGROUND_SOURCE, OLD);
      // The verification found the package's row, so it leaves the artifact as
      // it is, and records only once the cleanup has deleted the row.
      let onRead = () => {};
      const read = new Promise<void>((resolve) => {
        onRead = resolve;
      });
      const slowStore: MaspStore = {
        ...store(),
        get: async (commitment) => {
          const masp = await store().get(commitment);
          onRead();
          await setTimeout(300);
          return masp;
        },
      };
      const verification = verifyAccount(slowStore, hex("02"), hex("a1"));
      await read;

      expect(await cleanup()).toMatchObject({ verifiedNotes: 1, packages: 1 });

      // Its batch inserts the package again, and the artifact is still there.
      expect(await verification).toBe(true);
      expect(await ids()).toMatchObject({ packages: [hex("a1")], components: 1, notes: [] });
      expect(await store().get(hex("a1"))).not.toBeNull();
    });
  });
};
