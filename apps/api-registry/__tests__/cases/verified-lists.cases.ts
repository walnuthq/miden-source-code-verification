import { setTimeout } from "node:timers/promises";

import { eq, sql } from "drizzle-orm";
import { request } from "miden-source-code-verification-test-utils";
import type {
  PackageUse,
  Page,
  VerifiedAccountPage,
  VerifiedNotePage,
} from "miden-source-code-verification-utils/api-registry";
import { beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.ts";
import {
  verifiedAccountCodeTable,
  verifiedAccountComponentTable,
  verifiedNoteScriptTable,
} from "../../src/db/schema.ts";
import { PLAYGROUND_SOURCE } from "../../src/lib/playground.ts";
import { fakeApiCompile, masmVerified } from "../fake-api-compile.ts";
import { type UseDatabase, useMaspStore } from "../registry.ts";

// In process, with an api-compile that answers the root and the commitment a
// test asks for: a list needs several records, and there is one account and one
// note fixture on chain.
const networkId = "mtst";

// The nth root, and the nth package's commitment.
const hexOf = (prefix: string, n: number) => `0x${prefix}${n.toString(16).padStart(62, "0")}`;
const rootOf = (n: number) => hexOf("aa", n);
const commitmentOf = (n: number) => hexOf("cc", n);

/** The lists and the package lookup, on whichever store `useDatabase` gives. */
export const verifiedListsCases = (useDatabase: UseDatabase) => {
  const database = useDatabase();
  const store = useMaspStore();
  let app: ReturnType<typeof request>;
  let next: { root: string; commitment: string };

  beforeEach(() => {
    app = request(
      createApp({
        db: database(),
        maspStore: store(),
        apiCompile: fakeApiCompile({
          verify: async ({ project, resourceId }) => ({
            ...masmVerified(project.files, next.commitment),
            kind: resourceId === NOTE_ID ? "note" : "account-component",
            root: next.root,
          }),
        }),
      }),
    );
  });

  const NOTE_ID = `0x${"cc".repeat(32)}`;
  const ACCOUNT_ID = "0xe69e6ca6e39df1b10c1e5399399feb";

  const LISTS = {
    "verified-notes": {
      id: { noteId: NOTE_ID },
      table: verifiedNoteScriptTable,
      rootColumn: verifiedNoteScriptTable.script,
      root: "script",
      index: "verified_notes_script_network_id_created_at_id_idx",
    },
    "verified-accounts": {
      id: { accountId: ACCOUNT_ID },
      table: verifiedAccountCodeTable,
      rootColumn: verifiedAccountCodeTable.code,
      root: "code",
      index: "verified_accounts_code_network_id_created_at_id_idx",
    },
  } as const;
  type List = keyof typeof LISTS;

  // Verifies the root `n` with the package `pkg`, the nth by default.
  const verify = async (
    list: List,
    n: number,
    {
      pkg = n,
      source,
      network = networkId,
    }: { pkg?: number; source?: string; network?: string } = {},
  ) => {
    next = { root: rootOf(n), commitment: commitmentOf(pkg) };
    const res = await app.post(`/v1/${network}/${list}`).send({
      ...LISTS[list].id,
      files: { "miden-project.toml": `[package]\nname = "package-${pkg}"\n`, "lib.masm": "" },
      source,
    });
    expect(res.body).toEqual({ verified: true });
    // Times are to the millisecond, and records of the same one are ordered by
    // id: the next record is of a later one, so the tests know the order.
    await setTimeout(2);
  };

  const get = (list: List, query = "") => app.get(`/v1/${networkId}/${list}${query}`);

  const rootsOf = (list: List, page: Page<object>) =>
    page.items.map((item) => (item as Record<string, unknown>)[LISTS[list].root]);

  const listedRoots = async (list: List, query = "") => {
    const res = await get(list, query);
    expect(res.status).toBe(200);
    return rootsOf(list, res.body);
  };

  const isoDate = expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:]{8}\.\d{3}Z$/);
  const heavy = /"(files|manifest|readOnly|parameters)":/;

  describe.each(["verified-notes", "verified-accounts"] as const)("GET /:networkId/%s", (list) => {
    it("answers an empty page when nothing was verified", async () => {
      const res = await get(list);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ items: [], nextCursor: null });
    });

    it("may be cached for a minute, but not a refusal", async () => {
      expect((await get(list)).headers["cache-control"]).toBe("public, max-age=60");
      expect((await get(list, "?limit=0")).headers).not.toHaveProperty("cache-control");
    });

    it("answers a page at a time, newest first", async () => {
      for (const n of [1, 2, 3]) {
        await verify(list, n);
      }

      const first = await get(list, "?limit=2");
      expect(first.status).toBe(200);
      expect(rootsOf(list, first.body)).toEqual([rootOf(3), rootOf(2)]);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const second = await get(list, `?limit=2&cursor=${first.body.nextCursor}`);
      expect(second.status).toBe(200);
      expect(rootsOf(list, second.body)).toEqual([rootOf(1)]);
      expect(second.body.nextCursor).toBeNull();
    });

    it("has no next page after a last page that is full", async () => {
      await verify(list, 1);
      const res = await get(list, "?limit=1");
      expect(rootsOf(list, res.body)).toEqual([rootOf(1)]);
      expect(res.body.nextCursor).toBeNull();
    });

    it("answers 20 records by default, and up to 100", async () => {
      for (let n = 1; n <= 21; n++) {
        await verify(list, n);
      }
      expect(await listedRoots(list)).toHaveLength(20);
      expect(await listedRoots(list, "?limit=100")).toHaveLength(21);
    });

    // When the record `n` was created: its `created_at`, set after the fact.
    const setCreatedAt = async (n: number, createdAt: Date) => {
      const { table, rootColumn } = LISTS[list];
      await database()
        .update(table)
        .set({ createdAt })
        .where(eq(rootColumn, rootOf(n)));
    };

    // Every root, read a record at a time, with the cursor left at the end.
    const readOneByOne = async (pages: number) => {
      const listed: unknown[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < pages; page++) {
        const res = await get(list, `?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
        expect(res.status).toBe(200);
        listed.push(...rootsOf(list, res.body));
        cursor = res.body.nextCursor;
      }
      return { listed, cursor };
    };

    it("skips no record of the same millisecond", async () => {
      // The last two at the same time: their ids tell them apart.
      for (const [n, createdAt] of [
        [1, "2026-12-17T10:00:00.123Z"],
        [2, "2026-12-17T10:00:00.124Z"],
        [3, "2026-12-17T10:00:00.124Z"],
      ] as const) {
        await verify(list, n);
        await setCreatedAt(n, new Date(createdAt));
      }

      const { listed, cursor } = await readOneByOne(3);

      expect(listed.toSorted()).toEqual([rootOf(1), rootOf(2), rootOf(3)]);
      expect(listed.at(-1)).toBe(rootOf(1));
      expect(cursor).toBeNull();
    });

    const decode = (cursor: string) => Buffer.from(cursor, "base64url").toString();

    it("writes a cursor's time to the microsecond, the last three digits as 000", async () => {
      for (const n of [1, 2]) {
        await verify(list, n);
        await setCreatedAt(n, new Date(`2026-12-17T10:00:0${n}.123Z`));
      }
      const res = await get(list, "?limit=1");
      expect(decode(res.body.nextCursor)).toMatch(
        /^2026-12-17T10:00:02\.123000_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
      );
    });

    it("still reads a cursor written with microseconds, and ignores them", async () => {
      for (const n of [1, 2, 3]) {
        await verify(list, n);
        await setCreatedAt(n, new Date(`2026-12-17T10:00:0${n}.123Z`));
      }
      const first = await get(list, "?limit=1");
      // As the registry wrote it on Postgres, for the same record.
      const old = Buffer.from(
        decode(first.body.nextCursor).replace(".123000_", ".123987_"),
      ).toString("base64url");

      const res = await get(list, `?cursor=${old}`);

      expect(res.status).toBe(200);
      expect(rootsOf(list, res.body)).toEqual([rootOf(2), rootOf(1)]);
    });

    it("finds a page through the index on the network, the time and the id", async () => {
      const { table, index } = LISTS[list];
      const plan = await database().all<{ detail: string }>(
        sql`explain query plan select ${table.id} from ${table}
        where ${table.networkId} = ${networkId}
          and (${table.createdAt}, ${table.id}) < (${1_800_000_000_000}, ${"00000000-0000-4000-8000-000000000000"})
        order by ${table.createdAt} desc, ${table.id} desc limit 21`,
      );
      const details = plan.map(({ detail }) => detail).join("\n");
      // The row comparison bounds the search in the index, and the order is the
      // index's: no sort.
      expect(details).toContain(
        `USING COVERING INDEX ${index} (network_id=? AND (created_at,id)<(?,?))`,
      );
      expect(details).not.toContain("TEMP B-TREE");
    });

    it("doesn't list a record of another network", async () => {
      await verify(list, 1, { network: "mdev" });
      expect(await listedRoots(list)).toEqual([]);
    });

    it("doesn't list the Playground's records", async () => {
      await verify(list, 1);
      await verify(list, 2, { source: PLAYGROUND_SOURCE });
      expect(await listedRoots(list)).toEqual([rootOf(1)]);
      expect(await listedRoots(list, `?package=${commitmentOf(2)}`)).toEqual([]);
    });

    it("lists only the records that use a package, a page at a time", async () => {
      await verify(list, 1, { pkg: 7 });
      await verify(list, 2, { pkg: 8 });
      await verify(list, 3, { pkg: 7 });

      const first = await get(list, `?limit=1&package=${commitmentOf(7)}`);
      expect(rootsOf(list, first.body)).toEqual([rootOf(3)]);
      const query = `?limit=1&package=${commitmentOf(7)}&cursor=${first.body.nextCursor}`;
      const second = await get(list, query);
      expect(rootsOf(list, second.body)).toEqual([rootOf(1)]);
      expect(second.body.nextCursor).toBeNull();
    });

    it("takes a package commitment in either case", async () => {
      await verify(list, 1);
      const upper = `0x${commitmentOf(1).slice(2).toUpperCase()}`;
      expect(await listedRoots(list, `?package=${upper}`)).toEqual([rootOf(1)]);
    });

    it("answers an empty page for a package it doesn't have", async () => {
      await verify(list, 1);
      const res = await get(list, `?package=${commitmentOf(2)}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ items: [], nextCursor: null });
    });

    it.each(["0", "101", "-1", "1.5", "ten", "", "1&limit=2"])(
      "rejects the limit %j",
      async (limit) => {
        const res = await get(list, `?limit=${limit}`);
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ error: "invalid limit" });
      },
    );

    const cursorOf = (value: string) => Buffer.from(value).toString("base64url");
    const id = "00000000-0000-4000-8000-000000000000";
    const valid = cursorOf(`2026-12-17T10:00:00.123456_${id}`);
    it.each([
      ["an empty one", ""],
      ["one that decodes to something else", cursorOf("nonsense")],
      ["one with no id", cursorOf("2026-12-17T10:00:00.123456")],
      ["one with a day that doesn't exist", cursorOf(`2026-02-30T10:00:00.123456_${id}`)],
      ["one with an hour that doesn't exist", cursorOf(`2026-12-17T25:00:00.123456_${id}`)],
      ["one with something added", `${valid}!!`],
      ["one sent twice", `${valid}&cursor=${valid}`],
    ])("rejects an invalid cursor: %s", async (_, cursor) => {
      const res = await get(list, `?cursor=${cursor}`);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "invalid cursor" });
    });

    it.each([
      ["an empty one", ""],
      ["a short one", "0xdeadbeef"],
      ["a name", "counter-contract"],
      ["one sent twice", `${commitmentOf(1)}&package=${commitmentOf(1)}`],
    ])("rejects an invalid package commitment: %s", async (_, commitment) => {
      const res = await get(list, `?package=${commitment}`);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "invalid package commitment" });
    });
  });

  describe("the items of GET /:networkId/verified-notes", () => {
    it("have the record's key, source, date and package, and nothing heavy", async () => {
      await verify("verified-notes", 1, { source: "miden-verify" });

      const res = await get("verified-notes");

      // The whole item, so a column added to the answer fails here.
      expect(res.body).toEqual({
        items: [
          {
            networkId,
            script: rootOf(1),
            source: "miden-verify",
            createdAt: isoDate,
            package: { name: "package-1", type: "note", commitment: commitmentOf(1) },
          },
        ],
        nextCursor: null,
      } satisfies VerifiedNotePage);
      expect(JSON.stringify(res.body)).not.toMatch(heavy);
    });
  });

  describe("the items of GET /:networkId/verified-accounts", () => {
    const items = async (query = "") =>
      ((await get("verified-accounts", query)).body as VerifiedAccountPage).items;

    it("have the record's key, date and components, and nothing heavy", async () => {
      await verify("verified-accounts", 1, { pkg: 1, source: "miden-verify" });
      await verify("verified-accounts", 1, { pkg: 2 });

      const res = await get("verified-accounts");

      expect(res.body).toEqual({
        items: [
          {
            networkId,
            code: rootOf(1),
            createdAt: isoDate,
            componentCount: 2,
            components: [
              {
                source: "miden-verify",
                createdAt: isoDate,
                package: {
                  name: "package-1",
                  type: "account-component",
                  commitment: commitmentOf(1),
                },
              },
              {
                source: "unknown",
                createdAt: isoDate,
                package: {
                  name: "package-2",
                  type: "account-component",
                  commitment: commitmentOf(2),
                },
              },
            ],
          },
        ],
        nextCursor: null,
      } satisfies VerifiedAccountPage);
      expect(JSON.stringify(res.body)).not.toMatch(heavy);
    });

    it("leave out the Playground's components", async () => {
      await verify("verified-accounts", 1, { pkg: 1, source: PLAYGROUND_SOURCE });
      await verify("verified-accounts", 1, { pkg: 2 });

      const [account] = await items();
      expect(account?.componentCount).toBe(1);
      expect(account?.components.map((component) => component.package.commitment)).toEqual([
        commitmentOf(2),
      ]);
      // The Playground's component uses package 1, and the other one doesn't.
      expect(await items(`?package=${commitmentOf(1)}`)).toEqual([]);
      expect(await items(`?package=${commitmentOf(2)}`)).toHaveLength(1);
    });

    it("show the first 16 components, and count them all", async () => {
      for (let pkg = 1; pkg <= 17; pkg++) {
        await verify("verified-accounts", 1, { pkg });
      }

      const [account] = await items();
      expect(account?.componentCount).toBe(17);
      expect(account?.components.map((component) => component.package.commitment)).toEqual(
        Array.from({ length: 16 }, (_, index) => commitmentOf(index + 1)),
      );
      // A package past the 16th is found all the same.
      expect(await items(`?package=${commitmentOf(17)}`)).toEqual([account]);
    });

    it("keep the account's place when a Playground component is taken over", async () => {
      await verify("verified-accounts", 1, { source: PLAYGROUND_SOURCE });
      await verify("verified-accounts", 2);
      await verify("verified-accounts", 1);
      expect(await listedRoots("verified-accounts")).toEqual([rootOf(2), rootOf(1)]);
    });
  });

  describe("GET /packages/:commitment", () => {
    const getPackage = (commitment: string) => app.get(`/v1/packages/${commitment}`);
    const usedBy = async (pkg: number) => {
      const res = await getPackage(commitmentOf(pkg));
      expect(res.status).toBe(200);
      return (res.body as PackageUse).usedBy;
    };

    it("answers the package and its uses on each network, and nothing heavy", async () => {
      // Not in the order of the networks, nor of their counts.
      await verify("verified-accounts", 1, { pkg: 7 });
      await verify("verified-notes", 1, { pkg: 7, network: "mm" });
      await verify("verified-notes", 1, { pkg: 7 });
      await verify("verified-notes", 2, { pkg: 7 });
      await verify("verified-notes", 3, { pkg: 7 });
      await verify("verified-accounts", 2, { pkg: 7 });
      await verify("verified-accounts", 1, { pkg: 7, network: "mdev" });
      // Other packages, one of them in an account that uses this one.
      await verify("verified-accounts", 1, { pkg: 8 });
      await verify("verified-notes", 4, { pkg: 8 });

      const res = await getPackage(commitmentOf(7));

      expect(res.status).toBe(200);
      // The whole answer, so a column added to it fails here.
      expect(res.body).toEqual({
        name: "package-7",
        type: "account-component",
        commitment: commitmentOf(7),
        entrypoint: ".",
        builtWith: expect.any(String),
        createdAt: isoDate,
        usedBy: [
          { networkId: "mdev", verifiedAccounts: 1, verifiedNotes: 0 },
          { networkId: "mm", verifiedAccounts: 0, verifiedNotes: 1 },
          { networkId: "mtst", verifiedAccounts: 2, verifiedNotes: 3 },
        ],
      } satisfies PackageUse);
      expect(JSON.stringify(res.body)).not.toMatch(heavy);
      const query = `?package=${commitmentOf(7)}`;
      expect(await listedRoots("verified-accounts", query)).toHaveLength(2);
      expect(await listedRoots("verified-notes", query)).toHaveLength(3);
    });

    it("counts an account once, however many of its components use the package", async () => {
      await verify("verified-accounts", 1);
      // No verification makes this row, but the schema allows it.
      const [component] = await database().select().from(verifiedAccountComponentTable);
      if (!component) {
        throw new Error("the verification recorded no component");
      }
      await database()
        .insert(verifiedAccountComponentTable)
        .values({
          verifiedAccountId: component.verifiedAccountId,
          packageId: component.packageId,
          packageCommitment: commitmentOf(2),
        });

      expect(await usedBy(1)).toEqual([{ networkId, verifiedAccounts: 1, verifiedNotes: 0 }]);
      expect(await listedRoots("verified-accounts", `?package=${commitmentOf(1)}`)).toEqual([
        rootOf(1),
      ]);
    });

    it("doesn't count the Playground's records", async () => {
      await verify("verified-accounts", 1, { pkg: 7 });
      await verify("verified-accounts", 2, { pkg: 7, source: PLAYGROUND_SOURCE });
      // Another source's component doesn't make up for the Playground's.
      await verify("verified-accounts", 2, { pkg: 8 });
      await verify("verified-notes", 1, { pkg: 7 });
      await verify("verified-notes", 2, { pkg: 7, source: PLAYGROUND_SOURCE });
      await verify("verified-notes", 3, { pkg: 7, source: PLAYGROUND_SOURCE, network: "mdev" });

      expect(await usedBy(7)).toEqual([{ networkId, verifiedAccounts: 1, verifiedNotes: 1 }]);
    });

    it("answers a package that only the Playground uses, with no use", async () => {
      await verify("verified-accounts", 1, { source: PLAYGROUND_SOURCE });
      await verify("verified-notes", 1, { source: PLAYGROUND_SOURCE });

      const res = await getPackage(commitmentOf(1));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: "package-1", usedBy: [] });
    });

    it("takes a commitment in either case", async () => {
      await verify("verified-notes", 1);
      const res = await getPackage(`0x${commitmentOf(1).slice(2).toUpperCase()}`);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("commitment", commitmentOf(1));
    });

    it("may be cached for a minute", async () => {
      await verify("verified-notes", 1);
      const res = await getPackage(commitmentOf(1));
      expect(res.headers["cache-control"]).toBe("public, max-age=60");
    });

    it("answers 404 for a package it doesn't have, not to be cached", async () => {
      const res = await getPackage(commitmentOf(1));
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "package not found" });
      expect(res.headers).not.toHaveProperty("cache-control");
    });

    it.each([
      "0xdeadbeef",
      "counter-contract",
      commitmentOf(1).slice(2),
      `${commitmentOf(1)}.masp`,
    ])("rejects %j, not to be cached", async (commitment) => {
      const res = await getPackage(commitment);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "invalid package commitment" });
      expect(res.headers).not.toHaveProperty("cache-control");
    });

    it("leaves the .masp route as it was", async () => {
      await verify("verified-notes", 1);
      const res = await app.get(`/v1/${networkId}/packages/masp/${commitmentOf(1)}.masp`);
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    });
  });
};
