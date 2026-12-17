import type { PackageUse } from "miden-source-code-verification-utils/api-registry";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DATABASE_READ_TIMEOUT_MS } from "@/lib/constants.server";
import { loadPackagePage } from "@/lib/package-page.server";

import { fakeRegistry, json, shortenTimeouts } from "./fake-registry.ts";

const COMMITMENT = `0x${"ab".repeat(32)}`;
const UNAVAILABLE = "The package could not be looked up right now. Please try again in a minute.";

const packageUse: PackageUse = {
  name: "counter",
  type: "account-component",
  commitment: COMMITMENT,
  entrypoint: ".",
  builtWith: null,
  createdAt: "2026-12-17T09:04:32.582Z",
  usedBy: [{ networkId: "mtst", verifiedAccounts: 2, verifiedNotes: 0 }],
};

const load = (commitment = COMMITMENT, visitorAddress: string | null = null) =>
  loadPackagePage({ commitment, visitorAddress });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadPackagePage", () => {
  it("looks a package up by its commitment, in either case", async () => {
    const requests = fakeRegistry(() => json(packageUse));
    expect(await load(COMMITMENT.toUpperCase().replace("0X", "0x"))).toEqual(packageUse);
    expect(requests.map(({ path }) => path)).toEqual([`/v1/packages/${COMMITMENT}`]);
  });

  it("passes the visitor's address on, when there is one", async () => {
    const requests = fakeRegistry(() => json(packageUse));
    await load(COMMITMENT, "203.0.113.7");
    await load();
    expect(requests.map(({ headers }) => headers.get("x-real-ip"))).toEqual(["203.0.113.7", null]);
  });

  it.each(["nope", COMMITMENT.slice(0, -1), ` ${COMMITMENT}`, `${COMMITMENT}/../x`])(
    "throws a 404 for %j, which isn't a commitment, without a lookup",
    async (commitment) => {
      const requests = fakeRegistry(() => json(packageUse));
      await expect(load(commitment)).rejects.toMatchObject({ init: { status: 404 } });
      expect(requests).toEqual([]);
    },
  );

  it("throws a 404 when no package has the commitment", async () => {
    fakeRegistry(() => json({ error: "package not found" }, 404));
    await expect(load()).rejects.toMatchObject({ init: { status: 404 } });
  });

  it("throws the registry's 429, with how long to wait", async () => {
    fakeRegistry(() => json({ error: "too many requests" }, 429, { "Retry-After": "1" }));
    await expect(load()).rejects.toMatchObject({
      init: { status: 429, statusText: "Too many requests. Please try again in 1 second." },
    });
  });

  it("reports an unavailable registry as temporary", async () => {
    fakeRegistry(() => json({ error: "unavailable" }, 503));
    await expect(load()).rejects.toMatchObject({ init: { status: 503, statusText: UNAVAILABLE } });
    fakeRegistry(() => Promise.reject(new TypeError("fetch failed")));
    await expect(load()).rejects.toMatchObject({ init: { status: 502, statusText: UNAVAILABLE } });
  });

  it("gives up on a registry that doesn't answer", async () => {
    const timeout = shortenTimeouts();
    fakeRegistry(() => new Promise(() => {}));
    await expect(load()).rejects.toMatchObject({ init: { status: 504, statusText: UNAVAILABLE } });
    expect(timeout).toHaveBeenCalledWith(DATABASE_READ_TIMEOUT_MS);
  });
});
