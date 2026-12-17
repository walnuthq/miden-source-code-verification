import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const request = new Request("http://viewer.test/", {
  headers: { "cf-connecting-ip": "203.0.113.7", "x-real-ip": "198.51.100.1" },
});

// `constants.server.ts` reads the environment when it is loaded.
const load = async () => (await import("@/lib/visitor-address.server")).visitorAddressOf;

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("visitorAddressOf", () => {
  it("reads the header the platform sets", async () => {
    vi.stubEnv("VISITOR_ADDRESS_HEADER", "cf-connecting-ip");
    const visitorAddressOf = await load();
    expect(visitorAddressOf(request)).toBe("203.0.113.7");
    expect(visitorAddressOf(new Request("http://viewer.test/"))).toBeNull();
  });

  it("trusts no header unless one is named", async () => {
    vi.stubEnv("VISITOR_ADDRESS_HEADER", undefined);
    expect((await load())(request)).toBeNull();
  });
});
