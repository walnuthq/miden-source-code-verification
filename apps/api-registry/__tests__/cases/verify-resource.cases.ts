import { setTimeout } from "node:timers/promises";

import { and, eq } from "drizzle-orm";
import type { VerifyResponse } from "miden-source-code-verification-utils/api-compile";
import { HttpError } from "miden-source-code-verification-utils/http-errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DatabaseBatchError } from "../../src/db/index.ts";
import {
  packagesTable,
  verifiedAccountCodeTable,
  verifiedNoteScriptTable,
} from "../../src/db/schema.ts";
import { type ApiCompile, ApiCompileError } from "../../src/lib/api-compile.ts";
import { cleanupPlaygroundResources } from "../../src/lib/cleanup-playground.ts";
import { findVerifiedRecordByRoot } from "../../src/lib/verified-record.ts";
import { type Resource, verifyResource } from "../../src/lib/verify-resource.ts";
import { fakeApiCompile, masmVerified } from "../fake-api-compile.ts";
import { type UseDatabase, useMaspStore } from "../registry.ts";

// Runs the verification in-process, on the store's database, with api-compile
// faked: the only way to see what recording the same root twice does. A
// verification only calls `verify`, which answers the resource's root.

export const COMMITMENT = `0x${"aa".repeat(32)}`;
const files = {
  "miden-project.toml": '[package]\nname = "counter-contract"\n',
  "counter_contract.masm": "",
};
export const project = {
  files,
  entrypoint: ".",
  name: "counter-contract",
};

export const ACCOUNT: Resource = {
  kind: "account",
  accountId: "0x858c680a7a66d2916230cc8c2a6c98",
};
export const NOTE: Resource = { kind: "note", noteId: `0x${"cc".repeat(32)}` };

// Without the root, which each test picks so that its record is its own.
export const built = (): Omit<VerifyResponse, "root"> => ({
  verified: true,
  masp: Buffer.from("release").toString("base64"),
  commitment: COMMITMENT,
  kind: "account-component",
  manifest: { exports: [], dependencies: [] },
  readOnly: {},
  callsForeign: {},
  files,
  diagnostics: [],
  builtWith: "miden-assembly 0.36.6",
});

/** How `verifyResource` records, on whichever store `useDatabase` gives. */
export const verifyResourceCases = (useDatabase: UseDatabase) => {
  describe("verifyResource", () => {
    const database = useDatabase();
    const store = useMaspStore();
    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const getPackage = (commitment: string) =>
      database().query.packagesTable.findFirst({ where: { commitment } });
    const findAccount = (root: string) =>
      findVerifiedRecordByRoot({ db: database(), networkId: "mtst", kind: "account", root });
    const findNote = (root: string) =>
      findVerifiedRecordByRoot({ db: database(), networkId: "mtst", kind: "note", root });

    const verify = (
      resource: Resource,
      apiCompile: ApiCompile,
      source?: string,
      networkId = "mtst",
    ) =>
      verifyResource({
        db: database(),
        networkId,
        resource,
        project,
        source,
        maspStore: store(),
        apiCompile,
      });

    // Each root its own, so each verification is a new record.
    const verifyBuilt = (
      resource: Resource,
      result: Omit<VerifyResponse, "root">,
      root: string,
      source?: string,
      networkId?: string,
    ) =>
      verify(
        resource,
        fakeApiCompile({ verify: async () => ({ ...result, root }) }),
        source,
        networkId,
      );

    it("stores an account's package", async () => {
      const root = `0x${"01".repeat(32)}`;
      const apiCompile = fakeApiCompile({
        verify: vi.fn(async () => ({ ...built(), root })),
      });

      expect(await verify(ACCOUNT, apiCompile)).toBe(true);

      expect(apiCompile.verify).toHaveBeenCalledWith({
        project,
        networkId: "mtst",
        resourceId: ACCOUNT.accountId,
      });
      expect(await getPackage(COMMITMENT)).toMatchObject({
        entrypoint: ".",
        builtWith: "miden-assembly 0.36.6",
      });
      expect(Buffer.from((await store().get(COMMITMENT)) ?? []).toString()).toBe("release");
    });

    it("records a note", async () => {
      const root = `0x${"01".repeat(32)}`;
      const apiCompile = fakeApiCompile({
        verify: vi.fn(async () => ({
          ...built(),
          kind: "note" as const,
          root,
        })),
      });

      expect(await verify(NOTE, apiCompile)).toBe(true);

      expect(apiCompile.verify).toHaveBeenCalledWith({
        project,
        networkId: "mtst",
        resourceId: NOTE.noteId,
      });
      expect(await findNote(root)).toMatchObject({
        packageCommitment: COMMITMENT,
        source: "unknown",
        package: { type: "note" },
      });
      expect(Buffer.from((await store().get(COMMITMENT)) ?? []).toString()).toBe("release");
    });

    it("records two accounts verified with the same new package at once", async () => {
      // The second insert conflicts on the commitment, and its record finds
      // the first's row.
      expect(
        await Promise.all([
          verifyBuilt(ACCOUNT, built(), `0x${"01".repeat(32)}`),
          verifyBuilt(ACCOUNT, built(), `0x${"02".repeat(32)}`),
        ]),
      ).toEqual([true, true]);

      const dbPackage = await getPackage(COMMITMENT);
      expect(dbPackage).toBeDefined();
      for (const code of [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`]) {
        const verifiedAccount = await findAccount(code);
        expect(verifiedAccount.verifiedAccountComponents).toMatchObject([
          { packageId: dbPackage?.id },
        ]);
      }
    });

    it("records two components verified into one new account at once", async () => {
      // Both read no verified account first, so the second insert conflicts on
      // (networkId, code) and its component finds the first's row.
      const root = `0x${"01".repeat(32)}`;
      const other = `0x${"dd".repeat(32)}`;
      expect(
        await Promise.all([
          verifyBuilt(ACCOUNT, built(), root),
          verifyBuilt(ACCOUNT, { ...built(), commitment: other }, root),
        ]),
      ).toEqual([true, true]);

      expect(
        await database().$count(
          verifiedAccountCodeTable,
          and(
            eq(verifiedAccountCodeTable.networkId, "mtst"),
            eq(verifiedAccountCodeTable.code, root),
          ),
        ),
      ).toBe(1);
      const verifiedAccount = await findAccount(root);
      expect(
        verifiedAccount.verifiedAccountComponents
          .map(({ packageCommitment }) => packageCommitment)
          .sort(),
      ).toEqual([COMMITMENT, other]);
    });

    it("answers an account's components in the order they were verified", async () => {
      const root = `0x${"01".repeat(32)}`;
      const commitments = ["d3", "d1", "d2"].map((byte) => `0x${byte.repeat(32)}`);
      for (const commitment of commitments) {
        await verifyBuilt(ACCOUNT, { ...built(), commitment }, root);
        // Times are to the millisecond: two components of the same one are
        // ordered by id.
        await setTimeout(2);
      }
      const { verifiedAccountComponents } = await findAccount(root);
      expect(verifiedAccountComponents.map(({ package: { commitment } }) => commitment)).toEqual(
        commitments,
      );
      // Each component carries its own id and dates, not its package's.
      for (const component of verifiedAccountComponents) {
        expect(component.id).not.toBe(component.package.id);
        expect(component.packageId).toBe(component.package.id);
      }
    });

    it("records nothing when the package isn't the resource's", async () => {
      const apiCompile = fakeApiCompile({
        verify: async () => ({
          ...built(),
          verified: false,
          root: `0x${"01".repeat(32)}`,
        }),
      });

      expect(await verify(ACCOUNT, apiCompile)).toBe(false);

      expect(await getPackage(COMMITMENT)).toBeUndefined();
      expect(await store().get(COMMITMENT)).toBeNull();
    });

    it("answers 409 for an account component already verified", async () => {
      const root = `0x${"01".repeat(32)}`;
      await verifyBuilt(ACCOUNT, built(), root);

      const error = await verifyBuilt(ACCOUNT, built(), root).catch((error) => error);

      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({
        status: 409,
        message: "account component already verified",
      });
      const verifiedAccount = await findAccount(root);
      expect(verifiedAccount.verifiedAccountComponents).toHaveLength(1);
    });

    it("answers 409 for an account component verified twice at once", async () => {
      const root = `0x${"01".repeat(32)}`;
      const other = `0x${"dd".repeat(32)}`;
      // The account code already verified with another component, and the
      // package already stored, verified on another network: both
      // verifications read no component of theirs, and the batch of the second
      // finds the first's.
      await verifyBuilt(ACCOUNT, { ...built(), commitment: other }, root);
      await verifyBuilt(ACCOUNT, built(), root, undefined, "mdev");

      const results = await Promise.allSettled([
        verifyBuilt(ACCOUNT, built(), root),
        verifyBuilt(ACCOUNT, built(), root),
      ]);

      expect(results.filter(({ status }) => status === "fulfilled")).toMatchObject([
        { value: true },
      ]);
      const rejected = results.find(({ status }) => status === "rejected");
      expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(HttpError);
      expect(rejected).toMatchObject({
        reason: { status: 409, message: "account component already verified" },
      });
      const verifiedAccount = await findAccount(root);
      expect(
        verifiedAccount.verifiedAccountComponents
          .map(({ packageCommitment }) => packageCommitment)
          .sort(),
      ).toEqual([COMMITMENT, other]);
    });

    it("answers 409 for a note already verified", async () => {
      const root = `0x${"01".repeat(32)}`;
      await verifyBuilt(NOTE, built(), root);

      const error = await verifyBuilt(NOTE, built(), root).catch((error) => error);

      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({
        status: 409,
        message: "note already verified",
      });
    });

    // Renaming a project is enough: the commitment covers the package's name,
    // and the script root doesn't.
    const RENAMED = `0x${"dd".repeat(32)}`;

    it("stores no artifact for a note already verified by another package", async () => {
      const root = `0x${"01".repeat(32)}`;
      await verifyBuilt(NOTE, built(), root);

      const error = await verifyBuilt(NOTE, { ...built(), commitment: RENAMED }, root).catch(
        (error) => error,
      );

      expect(error).toMatchObject({ status: 409, message: "note already verified" });
      expect(await getPackage(RENAMED)).toBeUndefined();
      expect(await store().get(RENAMED)).toBeNull();
      expect(await store().get(COMMITMENT)).not.toBeNull();
    });

    it("leaves no package for a note refused when two packages verify it at once", async () => {
      const root = `0x${"01".repeat(32)}`;

      const results = await Promise.allSettled([
        verifyBuilt(NOTE, built(), root),
        verifyBuilt(NOTE, { ...built(), commitment: RENAMED }, root),
      ]);

      expect(results.filter(({ status }) => status === "fulfilled")).toMatchObject([
        { value: true },
      ]);
      expect(results.find(({ status }) => status === "rejected")).toMatchObject({
        reason: { status: 409, message: "note already verified" },
      });
      // The refused one inserted its package and deleted it in the same batch.
      // Its artifact may stay: it was stored before the batch decided.
      const { packageCommitment } = await findNote(root);
      const refused = packageCommitment === COMMITMENT ? RENAMED : COMMITMENT;
      expect(await getPackage(packageCommitment)).toBeDefined();
      expect(await getPackage(refused)).toBeUndefined();
      expect(await store().get(packageCommitment)).not.toBeNull();
    });

    it("records nothing when the artifact can't be stored", async () => {
      const root = `0x${"01".repeat(32)}`;
      vi.spyOn(store(), "put").mockRejectedValueOnce(new Error("store unavailable"));

      await expect(verifyBuilt(NOTE, built(), root)).rejects.toThrow("store unavailable");

      expect(await getPackage(COMMITMENT)).toBeUndefined();
      // A retry records it whole.
      expect(await verifyBuilt(NOTE, built(), root)).toBe(true);
      expect(await store().get(COMMITMENT)).not.toBeNull();
    });

    it("records nothing when the batch fails, and keeps the artifact it stored", async () => {
      const root = `0x${"01".repeat(32)}`;
      // A kind the packages table refuses, so the batch fails at its first
      // statement, after the artifact was stored.
      const error = await verifyBuilt(NOTE, { ...built(), kind: "wasm" as never }, root).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(DatabaseBatchError);
      expect(await getPackage(COMMITMENT)).toBeUndefined();
      expect(await database().$count(verifiedNoteScriptTable)).toBe(0);
      expect(await store().get(COMMITMENT)).not.toBeNull();
      // A retry records it whole.
      expect(await verifyBuilt(NOTE, built(), root)).toBe(true);
    });

    it("writes the artifact again for a package whose row a cleanup deleted", async () => {
      // The playground's note, old enough for the cleanup, which deletes the
      // rows and leaves the file.
      await verifyBuilt(NOTE, built(), `0x${"01".repeat(32)}`, "miden-playground");
      await cleanupPlaygroundResources({
        db: database(),
        now: new Date(Date.now() + 25 * 60 * 60 * 1000),
      });
      expect(await getPackage(COMMITMENT)).toBeUndefined();
      expect(Buffer.from((await store().get(COMMITMENT)) ?? []).toString()).toBe("release");

      // Another build of the same commitment: its bytes replace the file left.
      const other = { ...built(), masp: Buffer.from("another build").toString("base64") };
      expect(await verifyBuilt(NOTE, other, `0x${"02".repeat(32)}`)).toBe(true);

      expect(Buffer.from((await store().get(COMMITMENT)) ?? []).toString()).toBe("another build");
    });

    it("leaves the artifact of a package that has its row", async () => {
      await verifyBuilt(NOTE, built(), `0x${"01".repeat(32)}`);
      const put = vi.spyOn(store(), "put");

      const other = { ...built(), masp: Buffer.from("another build").toString("base64") };
      expect(await verifyBuilt(NOTE, other, `0x${"02".repeat(32)}`)).toBe(true);

      expect(put).not.toHaveBeenCalled();
      expect(Buffer.from((await store().get(COMMITMENT)) ?? []).toString()).toBe("release");
    });

    it("stores the artifact again for a package whose row has none", async () => {
      await verifyBuilt(NOTE, built(), `0x${"01".repeat(32)}`);
      // The store lost it.
      vi.spyOn(store(), "get").mockResolvedValueOnce(null);
      const put = vi.spyOn(store(), "put");

      expect(await verifyBuilt(NOTE, built(), `0x${"02".repeat(32)}`)).toBe(true);

      expect(put).toHaveBeenCalledWith(COMMITMENT, expect.anything());
    });

    describe("a package near the size a row may have", () => {
      const root = `0x${"01".repeat(32)}`;
      // Sources with characters of two and four bytes, which count as bytes.
      const sourceOf = (bytes: number) => "é😀".repeat(Math.floor(bytes / 6));
      const sized = (bytes: number) => ({
        ...built(),
        files: { "miden-project.toml": "", "lib.masm": sourceOf(bytes) },
      });

      it("records one just under the limit, and reads it back", async () => {
        const build = sized(1_890_000);

        expect(await verifyBuilt(NOTE, build, root)).toBe(true);

        expect((await findNote(root)).package.files).toEqual(build.files);
      });

      it("answers 413 for one over it, and stores nothing", async () => {
        const error = await verifyBuilt(NOTE, sized(1_900_000), root).catch(
          (caught: unknown) => caught,
        );

        expect(error).toBeInstanceOf(HttpError);
        expect(error).toMatchObject({ status: 413, message: "project too large to record" });
        expect(await database().$count(packagesTable)).toBe(0);
        expect(await store().get(COMMITMENT)).toBeNull();
      });

      it("counts the manifest and the procedures with the sources", async () => {
        const half = sized(950_000);
        const parameters = { "::lib::run": [{ name: sourceOf(950_000), type: "felt" }] };

        const error = await verifyBuilt(NOTE, { ...half, parameters }, root).catch(
          (caught: unknown) => caught,
        );

        expect(error).toMatchObject({ status: 413 });
      });

      it("answers an account whose packages total more than a value may hold", async () => {
        // Three packages of 0.9 MB: 2.7 MB in one answer.
        const commitments = ["d1", "d2", "d3"].map((byte) => `0x${byte.repeat(32)}`);
        const build = sized(900_000);
        for (const commitment of commitments) {
          await verifyBuilt(ACCOUNT, { ...build, commitment }, root);
        }

        const { verifiedAccountComponents } = await findAccount(root);

        expect(
          verifiedAccountComponents.map(({ package: { commitment } }) => commitment).sort(),
        ).toEqual(commitments);
        for (const { package: stored } of verifiedAccountComponents) {
          expect(stored.files).toEqual(build.files);
        }
      });
    });

    describe("a record the playground verified", () => {
      const root = `0x${"01".repeat(32)}`;
      // What the verification rejected with, to assert on.
      const caught = (promise: Promise<boolean>) => promise.catch((error: unknown) => error);

      it("takes over an account component the playground verified", async () => {
        await verifyBuilt(ACCOUNT, built(), root, "miden-playground");

        expect(await verifyBuilt(ACCOUNT, built(), root, "miden-verify")).toBe(true);

        const { verifiedAccountComponents } = await findAccount(root);
        expect(verifiedAccountComponents).toHaveLength(1);
        expect(verifiedAccountComponents[0]).toMatchObject({
          source: "miden-verify",
        });
      });

      it("takes over a note the playground verified", async () => {
        await verifyBuilt(NOTE, built(), root, "miden-playground");

        expect(await verifyBuilt(NOTE, built(), root, "miden-verify")).toBe(true);

        expect(await findNote(root)).toMatchObject({ source: "miden-verify" });
      });

      it("gives a note taken over the new package and a new date", async () => {
        await verifyBuilt(NOTE, built(), root, "miden-playground");
        const before = await findNote(root);

        expect(
          await verifyBuilt(NOTE, { ...built(), commitment: RENAMED }, root, "miden-verify"),
        ).toBe(true);

        const after = await findNote(root);
        expect(after).toMatchObject({
          id: before.id,
          packageCommitment: RENAMED,
          package: { commitment: RENAMED },
        });
        expect(after.packageId).toBe((await getPackage(RENAMED))?.id);
        expect(Date.parse(after.createdAt)).toBeGreaterThanOrEqual(Date.parse(before.createdAt));
        // The package it had stays until a cleanup.
        expect(await getPackage(COMMITMENT)).toBeDefined();
      });

      // The source of the root's one record: the account's one component, or
      // the note.
      const recordSource = async (resource: Resource) => {
        if (resource.kind === "account") {
          const { verifiedAccountComponents } = await findAccount(root);
          expect(verifiedAccountComponents).toHaveLength(1);
          return verifiedAccountComponents[0]?.source;
        }
        return (await findNote(root)).source;
      };

      describe.each([
        ["an account component", ACCOUNT],
        ["a note", NOTE],
      ])("for %s", (_, resource) => {
        it("answers 409 when the playground verifies its own record again", async () => {
          await verifyBuilt(resource, built(), root, "miden-playground");

          const error = await caught(verifyBuilt(resource, built(), root, "miden-playground"));

          expect(error).toBeInstanceOf(HttpError);
          expect(error).toMatchObject({ status: 409 });
          expect(await recordSource(resource)).toBe("miden-playground");
        });

        it("answers 409 when the record is another source's", async () => {
          await verifyBuilt(resource, built(), root, "miden-verify");

          const error = await caught(verifyBuilt(resource, built(), root, "web-verifier"));

          expect(error).toBeInstanceOf(HttpError);
          expect(error).toMatchObject({ status: 409 });
          expect(await recordSource(resource)).toBe("miden-verify");
        });

        it("leaves a record another source verified alone when the playground comes after", async () => {
          await verifyBuilt(resource, built(), root, "miden-verify");

          const error = await caught(verifyBuilt(resource, built(), root, "miden-playground"));

          expect(error).toBeInstanceOf(HttpError);
          expect(error).toMatchObject({ status: 409 });
          expect(await recordSource(resource)).toBe("miden-verify");
        });

        it("takes it over once when two other sources verify it at once", async () => {
          await verifyBuilt(resource, built(), root, "miden-playground");

          const results = await Promise.allSettled([
            verifyBuilt(resource, built(), root, "miden-verify"),
            verifyBuilt(resource, built(), root, "web-verifier"),
          ]);

          expect(results.filter(({ status }) => status === "fulfilled")).toMatchObject([
            { value: true },
          ]);
          expect(results.find(({ status }) => status === "rejected")).toMatchObject({
            reason: { status: 409 },
          });
          expect(["miden-verify", "web-verifier"]).toContain(await recordSource(resource));
        });
      });
    });

    it("answers 409 for a note verified twice at once", async () => {
      const root = `0x${"01".repeat(32)}`;
      // The package already stored, verified on another network: both
      // verifications read no note of this root, and the batch of the second
      // finds the first's.
      await verifyBuilt(NOTE, built(), root, undefined, "mdev");

      const results = await Promise.allSettled([
        verifyBuilt(NOTE, built(), root),
        verifyBuilt(NOTE, built(), root),
      ]);

      expect(results.filter(({ status }) => status === "fulfilled")).toMatchObject([
        { value: true },
      ]);
      const rejected = results.find(({ status }) => status === "rejected");
      expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(HttpError);
      expect(rejected).toMatchObject({
        reason: { status: 409, message: "note already verified" },
      });
      expect(
        await database().$count(
          verifiedNoteScriptTable,
          and(
            eq(verifiedNoteScriptTable.networkId, "mtst"),
            eq(verifiedNoteScriptTable.script, root),
          ),
        ),
      ).toBe(1);
    });

    it("fails with the status of a /verify that may pass on a retry", async () => {
      const failure = new ApiCompileError("rpc error: request timed out", 502);
      const apiCompile = fakeApiCompile({
        verify: () => Promise.reject(failure),
      });

      await expect(verify(ACCOUNT, apiCompile)).rejects.toBe(failure);

      expect(await getPackage(COMMITMENT)).toBeUndefined();
    });

    describe("parameters", () => {
      const parameters = {
        '::"miden:bank-account/bank@0.1.0"::deposit': [
          { name: "depositor", type: "account-id" },
          { name: "deposit-asset", type: "asset" },
        ],
      };

      it("stores the parameters the build read", async () => {
        await verifyBuilt(ACCOUNT, { ...built(), parameters }, `0x${"51".repeat(32)}`);
        expect(await getPackage(COMMITMENT)).toHaveProperty("parameters", parameters);
      });

      it("stores `{}` when the build read none", async () => {
        await verifyBuilt(ACCOUNT, built(), `0x${"52".repeat(32)}`);
        expect(await getPackage(COMMITMENT)).toHaveProperty("parameters", {});
      });

      it("keeps what a package already has", async () => {
        await verifyBuilt(ACCOUNT, { ...built(), parameters: {} }, `0x${"55".repeat(32)}`);
        await verifyBuilt(ACCOUNT, { ...built(), parameters }, `0x${"56".repeat(32)}`);
        expect(await getPackage(COMMITMENT)).toHaveProperty("parameters", {});
      });
    });

    describe("a MASM project", () => {
      const MASM_COMMITMENT = `0x${"bb".repeat(32)}`;
      const masmFiles = {
        "miden-project.toml": '[package]\nname = "counter-contract"\n',
        "counter_contract.masm": "pub proc increment_count(amount: felt)\nend\n",
      };
      const masmProject = {
        files: masmFiles,
        entrypoint: ".",
        name: "counter-contract",
      };

      it("stores its package, with the assembler as builtWith", async () => {
        const root = `0x${"61".repeat(32)}`;
        const answer = masmVerified(masmFiles, MASM_COMMITMENT);
        expect(
          await verifyResource({
            db: database(),
            networkId: "mtst",
            resource: ACCOUNT,
            project: masmProject,
            maspStore: store(),
            apiCompile: fakeApiCompile({
              verify: async () => ({ ...answer, root }),
            }),
          }),
        ).toBe(true);

        expect(await getPackage(MASM_COMMITMENT)).toMatchObject({
          name: "counter-contract",
          type: "account-component",
          files: masmFiles,
          entrypoint: ".",
          builtWith: "miden-assembly 0.36.6, miden-protocol 0.19.0",
          parameters: answer.parameters,
          readOnly: answer.readOnly,
        });
        expect(Buffer.from((await store().get(MASM_COMMITMENT)) ?? []).toString()).toBe(
          "masm package",
        );
        const record = await findAccount(root);
        expect(record.verifiedAccountComponents[0]?.package).toMatchObject({
          commitment: MASM_COMMITMENT,
        });
      });
    });
  });
};
