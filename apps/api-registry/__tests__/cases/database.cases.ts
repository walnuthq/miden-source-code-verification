import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { DatabaseBatchError } from "../../src/db/index.ts";
import { packagesTable, verifiedNoteScriptTable } from "../../src/db/schema.ts";
import type { UseDatabase } from "../registry.ts";

const hex = (byte: string) => `0x${byte.repeat(32)}`;

/** What the registry needs of any store's `batch`. */
export const databaseCases = (useDatabase: UseDatabase) => {
  describe("a database's batch", () => {
    const database = useDatabase();

    const insertPackage = (commitment: string) =>
      database().insert(packagesTable).values({ commitment, readOnly: {}, parameters: {} });
    const commitments = async () =>
      (await database().select().from(packagesTable)).map(({ commitment }) => commitment).sort();

    it("runs its statements in order, each seeing the ones before", async () => {
      const db = database();
      const [, notes] = await db.batch([
        insertPackage(hex("a1")),
        db
          .insert(verifiedNoteScriptTable)
          .values({
            networkId: "mtst",
            script: hex("01"),
            packageCommitment: hex("a1"),
            packageId: sql`(select ${packagesTable.id} from ${packagesTable} where ${packagesTable.commitment} = ${hex("a1")})`,
          })
          .returning({ packageId: verifiedNoteScriptTable.packageId }),
      ]);
      const [stored] = await db.select().from(packagesTable);
      expect(notes).toEqual([{ packageId: stored?.id }]);
    });

    it("changes nothing when a statement fails, and hides why", async () => {
      const db = database();
      const error = await db
        .batch([
          insertPackage(hex("a1")),
          // No package has this id: the foreign key refuses the note.
          db.insert(verifiedNoteScriptTable).values({
            networkId: "mtst",
            script: hex("01"),
            packageCommitment: hex("a1"),
            packageId: "00000000-0000-4000-8000-000000000000",
          }),
        ])
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(DatabaseBatchError);
      expect((error as Error).message).toBe("database batch failed");
      expect(await commitments()).toEqual([]);
    });

    it("goes on after a statement that matches no row", async () => {
      const db = database();
      const [deleted] = await db.batch([
        db
          .delete(packagesTable)
          .where(eq(packagesTable.commitment, hex("ff")))
          .returning({ id: packagesTable.id }),
        insertPackage(hex("a1")),
      ]);
      expect(deleted).toEqual([]);
      expect(await commitments()).toEqual([hex("a1")]);
    });

    it("refuses a package of an unknown type", async () => {
      const error = await database()
        .batch([
          database()
            .insert(packagesTable)
            .values({
              commitment: hex("a1"),
              type: "wasm" as never,
              readOnly: {},
              parameters: {},
            }),
        ])
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DatabaseBatchError);
      expect(await commitments()).toEqual([]);
    });

    it("deletes a package's records with it", async () => {
      const db = database();
      await db.batch([
        insertPackage(hex("a1")),
        db.insert(verifiedNoteScriptTable).values({
          networkId: "mtst",
          script: hex("01"),
          packageCommitment: hex("a1"),
          packageId: sql`(select ${packagesTable.id} from ${packagesTable} where ${packagesTable.commitment} = ${hex("a1")})`,
        }),
      ]);
      await db.delete(packagesTable);
      expect(await db.$count(verifiedNoteScriptTable)).toBe(0);
    });

    it("reads back JSON and times as they were written", async () => {
      const db = database();
      const createdAt = new Date("2026-12-21T10:00:00.123Z");
      const files = { "lib.masm": "# é \u{1F600}\n" };
      await db
        .insert(packagesTable)
        .values({ commitment: hex("a1"), files, readOnly: { a: null }, parameters: {}, createdAt });
      const [stored] = await db.select().from(packagesTable);
      expect(stored).toMatchObject({ files, readOnly: { a: null }, createdAt });
      expect(stored?.id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    });
  });
};
