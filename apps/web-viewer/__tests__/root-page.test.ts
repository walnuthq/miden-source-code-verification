import type {
  Package,
  VerifiedAccount,
  VerifiedNote,
} from "miden-source-code-verification-utils/api-registry";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadRootPage } from "@/lib/root-page.server";

import { fakeRegistry, json } from "./fake-registry.ts";

const ROOT = `0x${"ab".repeat(32)}`;
const at = "2026-12-17T09:04:32.582Z";

const pkg = (name: string): Package => ({
  id: name,
  name,
  type: "account-component",
  files: { "lib.masm": "pub proc run\nend\n" },
  commitment: ROOT,
  manifest: { exports: [], dependencies: [] },
  entrypoint: ".",
  builtWith: null,
  readOnly: {},
  parameters: {},
  createdAt: at,
  updatedAt: at,
});

const record = { id: "record", networkId: "mtst", createdAt: at, updatedAt: at };
const component = (name: string, source: string) => ({
  ...record,
  verifiedAccountId: "record",
  packageId: name,
  packageCommitment: ROOT,
  source,
  package: pkg(name),
});

const account: VerifiedAccount = {
  ...record,
  code: ROOT,
  verifiedAccountComponents: [component("one", "miden-verify"), component("two", "unknown")],
};

const note: VerifiedNote = {
  ...record,
  script: ROOT,
  source: "web-verifier",
  packageId: "note",
  packageCommitment: ROOT,
  package: pkg("note"),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadRootPage", () => {
  it("shows an account's packages, and no verification status", async () => {
    const requests = fakeRegistry(() => json(account));
    const page = await loadRootPage({ networkId: "mtst", kind: "account", root: ROOT });
    expect(requests.map(({ path }) => path)).toEqual([`/v1/mtst/verified-accounts/code/${ROOT}`]);
    expect(Object.keys(page).sort()).toEqual(["networkName", "packages", "root"]);
    expect(page.packages.map(({ name, source }) => ({ name, source }))).toEqual([
      { name: "one", source: "miden-verify" },
      { name: "two", source: "unknown" },
    ]);
  });

  it("looks a note up by its script, in lower case", async () => {
    const requests = fakeRegistry(() => json(note));
    const root = ROOT.toUpperCase().replace("0X", "0x");
    const page = await loadRootPage({ networkId: "mdev", kind: "note", root });
    expect(requests.map(({ path }) => path)).toEqual([`/v1/mdev/verified-notes/script/${ROOT}`]);
    expect(page).toMatchObject({
      networkName: "Devnet",
      root: ROOT,
      packages: [{ name: "note", source: "web-verifier" }],
    });
  });

  it.each([
    ["mxx", ROOT],
    ["mtst", "junk"],
    ["mtst", "0x7db388f2c58f4251104a1aa6a7c2d4"],
  ])("throws a 404 for %s and %s without a lookup", async (networkId, root) => {
    const requests = fakeRegistry(() => json(account));
    await expect(loadRootPage({ networkId, kind: "account", root })).rejects.toMatchObject({
      init: { status: 404 },
    });
    expect(requests).toEqual([]);
  });

  it.each([
    [404, 404],
    [429, 429],
    [503, 503],
  ])("answers the registry's %i with a %i", async (registryStatus, status) => {
    fakeRegistry(() => json({ error: "no" }, registryStatus));
    await expect(
      loadRootPage({ networkId: "mtst", kind: "note", root: ROOT }),
    ).rejects.toMatchObject({ init: { status } });
  });
});
