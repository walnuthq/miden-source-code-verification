import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import db, { createDb, dbScope } from "../src/db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../src/db/schema.ts";
import { cleanupPlaygroundResources } from "../src/lib/cleanup-playground.ts";
import { PLAYGROUND_SOURCE } from "../src/lib/playground.ts";
import { verifyResource } from "../src/lib/verify-resource.ts";
import { createFsMaspStore, type MaspStore } from "../src/storage/masp-store.ts";
import { fakeApiCompile } from "./fake-api-compile.ts";

// Runs the cleanup in-process, against the local database and an fs store.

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

const insertPackage = async (maspStore: MaspStore, commitment: string) => {
  await maspStore.put(commitment, Buffer.from("release"));
  const rows = await db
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
  const rows = await db
    .insert(verifiedAccountCodeTable)
    .values({ networkId: "mtst", code })
    .returning({ id: verifiedAccountCodeTable.id });
  return firstId(rows);
};

// With the package's commitment, since an account code has one component per
// package commitment.
const insertComponent = (
  verifiedAccountId: string,
  { id: packageId, commitment: packageCommitment }: StoredPackage,
  source: string,
  createdAt: Date,
) =>
  db.insert(verifiedAccountComponentTable).values({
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
  db.insert(verifiedNoteScriptTable).values({
    networkId: "mtst",
    script,
    packageId,
    packageCommitment,
    source,
    createdAt,
  });

// Verifies an account of code `root` as another source, with the package
// `commitment`. On its own connection, as each request is on Cloudflare: the
// shared pool has one, which the cleanup uses.
const verifyAccount = async (maspStore: MaspStore, root: string, commitment: string) => {
  const own = createDb();
  try {
    return await dbScope.run(own, () =>
      verifyResource({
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
      }),
    );
  } finally {
    await own.$client.end();
  }
};

const ids = async () => ({
  packages: (await db.select().from(packagesTable)).map((p) => p.commitment),
  accounts: (await db.select().from(verifiedAccountCodeTable)).map((a) => a.code),
  components: (await db.select().from(verifiedAccountComponentTable)).length,
  notes: (await db.select().from(verifiedNoteScriptTable)).map((n) => n.script),
});

describe("cleanupPlaygroundResources", () => {
  let dir: string;
  let maspStore: MaspStore;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "masp-store-"));
    maspStore = createFsMaspStore(dir);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("deletes old playground verifications and what only they used", async () => {
    // An old playground account, alone with its package.
    const oldAccount = await insertAccount(hex("01"));
    const oldPackage = await insertPackage(maspStore, hex("a1"));
    await insertComponent(oldAccount, oldPackage, PLAYGROUND_SOURCE, OLD);
    // An old playground note, alone with its package.
    const notePackage = await insertPackage(maspStore, hex("a2"));
    await insertNote(hex("02"), notePackage, PLAYGROUND_SOURCE, OLD);

    const result = await cleanupPlaygroundResources({ maspStore, now: NOW });

    expect(result).toEqual({
      verifiedAccountComponents: 1,
      verifiedAccounts: 1,
      verifiedNotes: 1,
      packages: 2,
      masps: 2,
    });
    expect(await ids()).toEqual({
      packages: [],
      accounts: [],
      components: 0,
      notes: [],
    });
    for (const commitment of [hex("a1"), hex("a2")]) {
      expect(await maspStore.get(commitment)).toBeNull();
    }
  });

  it("keeps recent ones, other sources', and anything still shared", async () => {
    // A recent playground account.
    const recentAccount = await insertAccount(hex("01"));
    const recentPackage = await insertPackage(maspStore, hex("a1"));
    await insertComponent(recentAccount, recentPackage, PLAYGROUND_SOURCE, RECENT);
    // An old account another client verified.
    const otherAccount = await insertAccount(hex("02"));
    const sharedPackage = await insertPackage(maspStore, hex("a2"));
    await insertComponent(otherAccount, sharedPackage, "miden-verify", OLD);
    // An old playground account sharing that package, and with a second
    // component another client verified.
    const mixedAccount = await insertAccount(hex("03"));
    const playgroundPackage = await insertPackage(maspStore, hex("a3"));
    await insertComponent(mixedAccount, sharedPackage, PLAYGROUND_SOURCE, OLD);
    await insertComponent(mixedAccount, playgroundPackage, "web-verifier", OLD);
    // An old note another client verified.
    const notePackage = await insertPackage(maspStore, hex("a4"));
    await insertNote(hex("04"), notePackage, "unknown", OLD);

    const result = await cleanupPlaygroundResources({ maspStore, now: NOW });

    expect(result).toEqual({
      verifiedAccountComponents: 1,
      verifiedAccounts: 0,
      verifiedNotes: 0,
      packages: 0,
      masps: 0,
    });
    const after = await ids();
    expect(after.accounts.sort()).toEqual([hex("01"), hex("02"), hex("03")]);
    expect(after.packages.sort()).toEqual([hex("a1"), hex("a2"), hex("a3"), hex("a4")]);
    expect(after.components).toBe(3);
    expect(after.notes).toEqual([hex("04")]);
    expect(await maspStore.get(hex("a2"))).not.toBeNull();
  });

  it("deletes a package left when another source took over its note", async () => {
    const replaced = await insertPackage(maspStore, hex("a1"));
    const current = await insertPackage(maspStore, hex("a2"));
    // As the takeover leaves it: the note points at the other package.
    await insertNote(hex("01"), current, "miden-verify", OLD);

    const result = await cleanupPlaygroundResources({ maspStore, now: NOW });

    expect(result).toMatchObject({ verifiedNotes: 0, packages: 1, masps: 1 });
    expect((await ids()).packages).toEqual([current.commitment]);
    expect(await maspStore.get(replaced.commitment)).toBeNull();
    expect(await maspStore.get(current.commitment)).not.toBeNull();
  });

  it("keeps the artifact of a package verified again while it runs", async () => {
    const oldPackage = await insertPackage(maspStore, hex("a1"));
    await insertNote(hex("01"), oldPackage, PLAYGROUND_SOURCE, OLD);
    // The verification starts once the row is deleted, and gets the time to
    // finish before the artifact is deleted, unless the cleanup holds it back.
    let verification: Promise<boolean> | undefined;
    const slowStore: MaspStore = {
      ...maspStore,
      delete: async (commitment) => {
        verification = verifyAccount(maspStore, hex("02"), hex("a1"));
        await Promise.race([verification, setTimeout(500)]);
        await maspStore.delete(commitment);
      },
    };

    await cleanupPlaygroundResources({ maspStore: slowStore, now: NOW });

    expect(await verification).toBe(true);
    expect((await ids()).packages).toEqual([hex("a1")]);
    expect(await maspStore.get(hex("a1"))).not.toBeNull();
  });

  it("keeps a component being verified into an account code it empties", async () => {
    const account = await insertAccount(hex("01"));
    const oldPackage = await insertPackage(maspStore, hex("a1"));
    await insertComponent(account, oldPackage, PLAYGROUND_SOURCE, OLD);
    // The verification has recorded its component, and commits only once the
    // cleanup has had the time to run into it.
    let onStoring = () => {};
    const storing = new Promise<void>((resolve) => {
      onStoring = resolve;
    });
    const slowStore: MaspStore = {
      ...maspStore,
      put: async (commitment, masp) => {
        onStoring();
        await setTimeout(500);
        await maspStore.put(commitment, masp);
      },
    };
    const verification = verifyAccount(slowStore, hex("01"), hex("a2"));
    await storing;

    await cleanupPlaygroundResources({ maspStore, now: NOW });

    expect(await verification).toBe(true);
    expect(await ids()).toEqual({
      packages: [hex("a2")],
      accounts: [hex("01")],
      components: 1,
      notes: [],
    });
  });

  it("keeps a package verified again before its turn", async () => {
    const commitments = [hex("a1"), hex("a2")];
    for (const commitment of commitments) {
      const oldPackage = await insertPackage(maspStore, commitment);
      await insertNote(commitment, oldPackage, PLAYGROUND_SOURCE, OLD);
    }
    // The other package is verified while the first one is being deleted, and
    // commits only once its own deletion has had the time to start.
    const slowToCommit: MaspStore = {
      ...maspStore,
      get: async (commitment) => {
        await setTimeout(1000);
        return maspStore.get(commitment);
      },
    };
    let kept = "";
    let verification: Promise<boolean> | undefined;
    const slowStore: MaspStore = {
      ...maspStore,
      delete: async (commitment) => {
        if (!verification) {
          kept = commitments.find((other) => other !== commitment) ?? "";
          verification = verifyAccount(slowToCommit, hex("02"), kept);
          await setTimeout(500);
        }
        await maspStore.delete(commitment);
      },
    };

    const result = await cleanupPlaygroundResources({ maspStore: slowStore, now: NOW });

    expect(await verification).toBe(true);
    expect(result).toMatchObject({ packages: 1, masps: 1 });
    expect(await ids()).toMatchObject({ packages: [kept], components: 1 });
    expect(await maspStore.get(kept)).not.toBeNull();
  });

  it("finishes on the next run when an artifact can't be deleted", async () => {
    const oldPackage = await insertPackage(maspStore, hex("a1"));
    await insertNote(hex("01"), oldPackage, PLAYGROUND_SOURCE, OLD);
    const failingStore: MaspStore = {
      ...maspStore,
      delete: () => Promise.reject(new Error("store unavailable")),
    };

    await expect(cleanupPlaygroundResources({ maspStore: failingStore, now: NOW })).rejects.toThrow(
      "store unavailable",
    );
    expect(await maspStore.get(hex("a1"))).not.toBeNull();

    expect(await cleanupPlaygroundResources({ maspStore, now: NOW })).toMatchObject({
      packages: 1,
      masps: 1,
    });
    expect((await ids()).packages).toEqual([]);
    expect(await maspStore.get(hex("a1"))).toBeNull();
  });

  it("lets other packages be verified while a deletion hangs", async () => {
    const oldPackage = await insertPackage(maspStore, hex("a1"));
    await insertNote(hex("01"), oldPackage, PLAYGROUND_SOURCE, OLD);
    let onDeleting = () => {};
    const deleting = new Promise<void>((resolve) => {
      onDeleting = resolve;
    });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hungStore: MaspStore = {
      ...maspStore,
      delete: async (commitment) => {
        onDeleting();
        await released;
        await maspStore.delete(commitment);
      },
    };
    const cleanup = cleanupPlaygroundResources({ maspStore: hungStore, now: NOW });
    await deleting;

    const other = verifyAccount(maspStore, hex("02"), hex("a2"));
    const same = verifyAccount(maspStore, hex("03"), hex("a1"));
    const first = await Promise.race([
      other.then(() => "other"),
      same.then(() => "same"),
      setTimeout(2000, "none"),
    ]);
    release();

    expect(first).toBe("other");
    // The same package's waits for the deletion, then stores it again.
    expect(await same).toBe(true);
    expect(await cleanup).toMatchObject({ packages: 1 });
    expect((await ids()).packages.sort()).toEqual([hex("a1"), hex("a2")]);
    expect(await maspStore.get(hex("a1"))).not.toBeNull();
  });

  it("has a package stored again when its deletion failed after the artifact's", async () => {
    const oldPackage = await insertPackage(maspStore, hex("a1"));
    await insertNote(hex("01"), oldPackage, PLAYGROUND_SOURCE, OLD);
    const failingStore: MaspStore = {
      ...maspStore,
      delete: async (commitment) => {
        await maspStore.delete(commitment);
        throw new Error("connection lost");
      },
    };
    await expect(cleanupPlaygroundResources({ maspStore: failingStore, now: NOW })).rejects.toThrow(
      "connection lost",
    );

    expect(await verifyAccount(maspStore, hex("02"), hex("a1"))).toBe(true);

    expect(await maspStore.get(hex("a1"))).not.toBeNull();
  });
});
