import { describe, expect, it, vi } from "vitest";

import { verifyResource } from "../src/lib/verify-resource.ts";
import { built, NOTE, project, verifyResourceCases } from "./cases/verify-resource.cases.ts";
import { fakeApiCompile } from "./fake-api-compile.ts";
import { useMaspStore, useSqliteDatabase } from "./registry.ts";

// Short enough to test.
vi.mock("../src/lib/constants.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/constants.ts")>()),
  MASP_PUT_TIMEOUT_MS: 300,
}));

// How a verification is recorded, on a SQLite file. apps/api-registry-cloudflare
// runs the same cases on its own store.
verifyResourceCases(useSqliteDatabase);

// Nothing here depends on the store, so it runs on this one alone.
describe("verifyResource and an artifact store that hangs", () => {
  const database = useSqliteDatabase();
  const store = useMaspStore();
  const root = `0x${"01".repeat(32)}`;
  const verifyNote = () =>
    verifyResource({
      db: database(),
      networkId: "mtst",
      resource: NOTE,
      project,
      maspStore: store(),
      apiCompile: fakeApiCompile({ verify: async () => ({ ...built(), root }) }),
    });

  it("gives up on an artifact whose write hangs", async () => {
    vi.spyOn(store(), "put").mockReturnValueOnce(new Promise(() => {}));

    await expect(verifyNote()).rejects.toThrow("storing the artifact timed out");

    expect(await database().query.packagesTable.findFirst()).toBeUndefined();
    // A retry records it whole.
    expect(await verifyNote()).toBe(true);
    expect(await store().get(built().commitment)).not.toBeNull();
  });
});
