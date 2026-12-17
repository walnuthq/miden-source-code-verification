import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeRegistry, json } from "./fake-registry.ts";

const ROOT = `0x${"a".repeat(64)}`;

// What React Router gives a loader, as far as these read it.
const argsFor = (path: string, params: Record<string, string> = {}) => {
  const url = new URL(path, "http://viewer.test");
  const request = new Request(url, { headers: { "cf-connecting-ip": "203.0.113.7" } });
  return { request, url, params } as never;
};

// `constants.server.ts` reads the environment when it is loaded.
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("VISITOR_ADDRESS_HEADER", "cf-connecting-ip");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the routes the registry limits", () => {
  it("passes the visitor's address on from the home page", async () => {
    const requests = fakeRegistry(() => json({ items: [], nextCursor: null }));
    const page = (await import("@/routes/home")).loader(argsFor("/"));
    await Promise.all([page.accounts, page.notes]);
    expect(requests.map(({ headers }) => headers.get("x-real-ip"))).toEqual([
      "203.0.113.7",
      "203.0.113.7",
    ]);
  });

  it("passes the visitor's address on from a package's page", async () => {
    const requests = fakeRegistry(() => json({ commitment: ROOT, usedBy: [] }));
    const { loader } = await import("@/routes/package");
    await loader(argsFor(`/packages/${ROOT}`, { commitment: ROOT }));
    expect(requests.map(({ headers }) => headers.get("x-real-ip"))).toEqual(["203.0.113.7"]);
  });
});

describe("the page by root", () => {
  it.each([
    ["code", `/v1/mtst/verified-accounts/code/${ROOT}`],
    ["script", `/v1/mtst/verified-notes/script/${ROOT}`],
  ])("looks up the record its %s param is of", async (param, path) => {
    const requests = fakeRegistry(() => json({ error: "not found" }, 404));
    const { loader } = await import("@/routes/verified-root");
    await expect(
      loader(argsFor(path.slice("/v1".length), { networkId: "mtst", [param]: ROOT })),
    ).rejects.toMatchObject({ init: { status: 404 } });
    expect(requests.map((request) => request.path)).toEqual([path]);
  });
});
