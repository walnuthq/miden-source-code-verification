import type {
  VerifiedAccountPage,
  VerifiedNotePage,
} from "miden-source-code-verification-utils/api-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { streamTimeout } from "@/entry.server";
import { LIST_TIMEOUT_MS } from "@/lib/constants.server";
import { loadHomePage } from "@/lib/home-page.server";

import { fakeRegistry, json, shortenTimeouts } from "./fake-registry.ts";

const at = "2026-12-17T09:04:32.582Z";
const root = (digit: string) => `0x${digit.repeat(64)}`;

const accounts: VerifiedAccountPage = {
  items: [
    {
      networkId: "mtst",
      code: root("a"),
      createdAt: at,
      componentCount: 1,
      components: [
        {
          source: "miden-verify",
          createdAt: at,
          package: { name: "counter", type: "account-component", commitment: root("b") },
        },
      ],
    },
  ],
  nextCursor: "next-accounts",
};

const notes: VerifiedNotePage = { items: [], nextCursor: null };

const UNAVAILABLE = { failure: { reason: "unavailable" } };

const load = async (search = "", visitorAddress: string | null = null) => {
  const page = loadHomePage({ url: new URL(`http://viewer.test/${search}`), visitorAddress });
  return { ...page, accounts: await page.accounts, notes: await page.notes };
};

// Answers the accounts with `response`, and the notes as usual.
const accountsAnswer = (response: () => Response | Promise<Response>) =>
  fakeRegistry(({ pathname }) =>
    pathname.endsWith("/verified-accounts") ? response() : json(notes),
  );

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadHomePage", () => {
  it("reads the first page of both lists on the default network", async () => {
    const requests = accountsAnswer(() => json(accounts));
    expect(await load()).toEqual({
      networkId: "mtst",
      cursors: { account: null, note: null },
      accounts: { page: accounts },
      notes: { page: notes },
    });
    expect(requests.map(({ path }) => path)).toEqual([
      "/v1/mtst/verified-accounts",
      "/v1/mtst/verified-notes",
    ]);
    expect(requests.map(({ query }) => query.has("cursor"))).toEqual([false, false]);
  });

  it("gives each list its own cursor, as it stands, on the selected network", async () => {
    const requests = accountsAnswer(() => json(accounts));
    await load("?network=mdev&accounts=a%26limit%3D1%2B%2F&notes=b");
    expect(requests.map(({ path }) => path)).toEqual([
      "/v1/mdev/verified-accounts",
      "/v1/mdev/verified-notes",
    ]);
    expect(requests.map(({ query }) => query.getAll("cursor"))).toEqual([["a&limit=1+/"], ["b"]]);
    expect(requests.map(({ query }) => query.getAll("limit"))).toEqual([["10"], ["10"]]);
  });

  it("doesn't wait for the registry", () => {
    fakeRegistry(() => new Promise(() => {}));
    const page = loadHomePage({ url: new URL("http://viewer.test/"), visitorAddress: null });
    expect(page.accounts).toBeInstanceOf(Promise);
    expect(page.notes).toBeInstanceOf(Promise);
  });

  it("says how long to wait after a 429, and still has the other list", async () => {
    accountsAnswer(() => json({ error: "too many requests" }, 429, { "Retry-After": "42" }));
    expect(await load()).toMatchObject({
      accounts: { failure: { reason: "too many requests", retryAfterSeconds: 42 } },
      notes: { page: notes },
    });
  });

  it.each([
    ["can't be reached", () => Promise.reject(new TypeError("fetch failed"))],
    ["answers a 500", () => json({ error: "failed" }, 500)],
    ["answers a 503", () => json({ error: "busy" }, 503)],
    ["answers something that isn't JSON", () => new Response("<html>")],
  ])("reports a registry that %s, and still has the other list", async (_, response) => {
    accountsAnswer(response);
    expect(await load()).toMatchObject({ accounts: UNAVAILABLE, notes: { page: notes } });
  });

  it("gives up on a list that doesn't answer before the page's stream ends", async () => {
    const timeout = shortenTimeouts();
    accountsAnswer(() => new Promise(() => {}));
    expect(await load()).toMatchObject({ accounts: UNAVAILABLE, notes: { page: notes } });
    expect(timeout).toHaveBeenCalledWith(LIST_TIMEOUT_MS);
    expect(LIST_TIMEOUT_MS).toBeLessThan(streamTimeout);
  });

  it("tells an edited cursor from a registry that fails", async () => {
    accountsAnswer(() => json({ error: "invalid cursor" }, 400));
    expect(await load("?accounts=edited")).toMatchObject({
      accounts: { failure: { reason: "invalid cursor" } },
    });
    expect(await load()).toMatchObject({ accounts: UNAVAILABLE });
  });

  it("passes the visitor's address on to both lists, when there is one", async () => {
    const requests = accountsAnswer(() => json(accounts));
    await load("", "203.0.113.7");
    await load();
    expect(requests.map(({ headers }) => headers.get("x-real-ip"))).toEqual([
      "203.0.113.7",
      "203.0.113.7",
      null,
      null,
    ]);
  });
});
