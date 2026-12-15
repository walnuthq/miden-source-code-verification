import { request } from "miden-source-code-verification-test-utils";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.ts";
import { type ApiCompile, ApiCompileError } from "../src/lib/api-compile.ts";
import { fakeApiCompile } from "./fake-api-compile.ts";

// Which ids the id-keyed reads pass on to api-compile. In process and without a
// database: an id is turned away before any query, and the faked import finds
// nothing, so no case gets as far as a record.
const ACCOUNT_ID = "0x7db388f2c58f4251104a1aa6a7c2d4";
const NOTE_ID = "0xb080e8318dfdf8230bda5d8acd67119621aacfe89eab1d08deb3114cc87ac606";
const ADDRESS = "mm1arnfum9xuwwlrvgvrefejwvlavn3vk24_qr7qqq9wr6w";

const get = async (path: string) => {
  const importResource = vi.fn<ApiCompile["importResource"]>(() =>
    Promise.reject(new ApiCompileError("not found on the network", 404)),
  );
  const app = request(createApp({ apiCompile: fakeApiCompile({ importResource }) }));
  return { res: await app.get(`/v1${path}`), importResource };
};

describe("GET /:networkId/verified-accounts/:accountId", () => {
  it.each([
    ["a string that is no id", "nonsense"],
    ["a note's id", NOTE_ID],
    ["an account's id after a space", `%20${ACCOUNT_ID}`],
  ])("returns 404 for %s, without an import", async (_, id) => {
    const { res, importResource } = await get(`/mtst/verified-accounts/${id}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "verified account not found" });
    expect(importResource).not.toHaveBeenCalled();
  });

  // As sent: api-compile checks an address's network, and reads both prefixes.
  it.each([
    ["an account's id", "mtst", ACCOUNT_ID],
    ["an id in upper-case digits", "mtst", `0x${ACCOUNT_ID.slice(2).toUpperCase()}`],
    ["an id with an upper-case prefix", "mtst", ACCOUNT_ID.replace("0x", "0X")],
    ["an address", "mm", ADDRESS],
  ])("imports %s as it was sent", async (_, networkId, id) => {
    const { res, importResource } = await get(`/${networkId}/verified-accounts/${id}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "verified account not found" });
    expect(importResource).toHaveBeenCalledExactlyOnceWith({ networkId, resourceId: id });
  });
});

describe("GET /:networkId/verified-notes/:noteId", () => {
  it.each([
    ["a string that is no id", "nonsense"],
    ["an account's id", ACCOUNT_ID],
    ["a note's id with an upper-case prefix", NOTE_ID.replace("0x", "0X")],
  ])("returns 404 for %s, without an import", async (_, id) => {
    const { res, importResource } = await get(`/mtst/verified-notes/${id}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "verified note not found" });
    expect(importResource).not.toHaveBeenCalled();
  });

  it("imports a note's id as it was sent", async () => {
    const { res, importResource } = await get(`/mtst/verified-notes/${NOTE_ID}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "verified note not found" });
    expect(importResource).toHaveBeenCalledExactlyOnceWith({
      networkId: "mtst",
      resourceId: NOTE_ID,
    });
  });
});
