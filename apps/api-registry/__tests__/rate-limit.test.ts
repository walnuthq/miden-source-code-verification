import { request } from "miden-source-code-verification-test-utils";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.ts";
import type { ApiCompile } from "../src/lib/api-compile.ts";
import { addressKey, createMemoryRateLimiter, type RateLimiter } from "../src/lib/rate-limit.ts";
import { fakeApiCompile, masmVerified } from "./fake-api-compile.ts";
import { noDatabase } from "./registry.ts";

describe("createMemoryRateLimiter", () => {
  const limiterAt = ({ max }: { max: number }) => {
    const clock = { time: 1_000 };
    const limiter = createMemoryRateLimiter({ max, windowMs: 60_000, now: () => clock.time });
    return { limiter, clock };
  };

  it("allows `max` takes in a window, then refuses with the time left", async () => {
    const { limiter, clock } = limiterAt({ max: 2 });
    expect(await limiter.take("a")).toEqual({ ok: true });
    expect(await limiter.take("a")).toEqual({ ok: true });
    clock.time += 14_500;
    expect(await limiter.take("a")).toEqual({ ok: false, retryAfterSeconds: 46 });
  });

  it("allows again in a new window", async () => {
    const { limiter, clock } = limiterAt({ max: 1 });
    await limiter.take("a");
    clock.time += 59_999;
    expect(await limiter.take("a")).toEqual({ ok: false, retryAfterSeconds: 1 });
    clock.time += 1;
    expect(await limiter.take("a")).toEqual({ ok: true });
  });

  it("starts a key's window at its first take", async () => {
    const { limiter, clock } = limiterAt({ max: 1 });
    await limiter.take("a");
    clock.time += 50_000;
    await limiter.take("b");
    clock.time += 10_000;
    expect(await limiter.take("a")).toEqual({ ok: true });
    expect(await limiter.take("b")).toEqual({ ok: false, retryAfterSeconds: 50 });
  });

  it("counts each key on its own", async () => {
    const { limiter } = limiterAt({ max: 1 });
    await limiter.take("a");
    expect(await limiter.take("b")).toEqual({ ok: true });
    expect(await limiter.take("a")).toHaveProperty("ok", false);
  });
});

describe("addressKey", () => {
  it.each([
    ["an IPv4 address as itself", "203.0.113.7", "203.0.113.7"],
    ["an IPv4-mapped address as the IPv4 one", "::ffff:203.0.113.7", "203.0.113.7"],
    ["an IPv4-mapped address in hex", "::ffff:cb00:7107", "203.0.113.7"],
    ["an IPv4-mapped address in full", "0:0:0:0:0:ffff:203.0.113.7", "203.0.113.7"],
    ["an address with a zone", "fe80::1%eth0", "fe80:0:0:0::/64"],
    ["an IPv6 address as its /64", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["a shortened IPv6 address", "2001:db8::1", "2001:db8:0:0::/64"],
    ["leading zeros", "2001:0db8:0001:0002::1", "2001:db8:1:2::/64"],
    ["the loopback address", "::1", "0:0:0:0::/64"],
    ["an embedded IPv4 address", "64:ff9b::192.0.2.1", "64:ff9b:0:0::/64"],
  ])("counts %s", (_, address, key) => {
    expect(addressKey(address)).toBe(key);
  });
});

// In process and without a database: the faked verify doesn't match, so a
// verification that is let through records nothing.
describe("the registry's rate limit", () => {
  const NOTE_ID = "0xb080e8318dfdf8230bda5d8acd67119621aacfe89eab1d08deb3114cc87ac606";
  const files = { "miden-project.toml": '[package]\nname = "counter-note"\n' };
  const path = "/v1/mtst/verified-notes";

  const setUp = (options: Parameters<typeof createApp>[0] = {}) => {
    const verify = vi.fn<ApiCompile["verify"]>(async () => ({
      ...masmVerified(files, `0x${"aa".repeat(32)}`),
      verified: false,
      root: `0x${"bb".repeat(32)}`,
    }));
    const app = request(
      createApp({ db: noDatabase, apiCompile: fakeApiCompile({ verify }), ...options }),
    );
    return { app, verify };
  };
  const refuse = () =>
    vi.fn<RateLimiter["take"]>(async () => ({ ok: false, retryAfterSeconds: 42 }));

  it("answers 429 with Retry-After, without a verification", async () => {
    const { app, verify } = setUp({ rateLimiter: { take: refuse() } });
    const res = await app
      .post(path)
      .set("Origin", "https://example.com")
      .send({ noteId: NOTE_ID, files });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "too many verifications, retry later" });
    expect(res.headers["retry-after"]).toBe("42");
    // A browser can read the refusal and its header.
    expect(res.headers).toHaveProperty("access-control-allow-origin");
    expect(res.headers["access-control-expose-headers"]).toBe("Retry-After");
    expect(verify).not.toHaveBeenCalled();
  });

  it("refuses before it parses the body", async () => {
    const { app } = setUp({ rateLimiter: { take: refuse() } });
    const res = await app.post(path).set("Content-Type", "application/json").send("{");
    expect(res.status).toBe(429);
  });

  it("limits no other POST", async () => {
    const take = refuse();
    const { app } = setUp({ rateLimiter: { take } });
    expect((await app.post("/v1/mtst/unknown").send({})).status).toBe(404);
    expect(take).not.toHaveBeenCalled();
  });

  it("limits both verification routes, however the path is spelled", async () => {
    const { app } = setUp({ rateLimiter: { take: refuse() } });
    for (const spelled of ["/v1/mtst/verified-accounts", "/V1/mtst/Verified-Notes/"]) {
      expect((await app.post(spelled).send({})).status).toBe(429);
    }
  });

  it("doesn't count a read as a verification", async () => {
    const take = refuse();
    const { app } = setUp({ rateLimiter: { take } });
    for (const read of [`${path}/script/0xdeadbeef`, `${path}?limit=0`]) {
      expect((await app.get(read)).status).toBe(400);
    }
    expect(take).not.toHaveBeenCalled();
  });

  it("lets a verification through when the limiter fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const take = vi.fn<RateLimiter["take"]>().mockRejectedValue(new Error("unreachable"));
    const { app, verify } = setUp({ rateLimiter: { take } });
    const res = await app.post(path).send({ noteId: NOTE_ID, files });
    expect(res.status).toBe(200);
    expect(verify).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("lets a client within its limit through", async () => {
    const take = vi.fn<RateLimiter["take"]>(async () => ({ ok: true }));
    const { app, verify } = setUp({ rateLimiter: { take } });
    const res = await app.post(path).send({ noteId: NOTE_ID, files });
    expect(res.status).toBe(200);
    expect(take).toHaveBeenCalledOnce();
    expect(verify).toHaveBeenCalledOnce();
  });

  it("ignores a forged X-Forwarded-For when no proxy is trusted", async () => {
    const take = vi.fn<RateLimiter["take"]>(async () => ({ ok: true }));
    const { app } = setUp({ rateLimiter: { take } });
    await app.post(path).set("X-Forwarded-For", "203.0.113.7").send({ noteId: NOTE_ID, files });
    expect(take).toHaveBeenCalledExactlyOnceWith("127.0.0.1");
  });

  it("refuses nothing when no limit is set", async () => {
    const { app, verify } = setUp();
    const res = await app.post(path).send({ noteId: NOTE_ID, files });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ verified: false });
    expect(verify).toHaveBeenCalledOnce();
  });
});

// In process and without a database: an invalid `limit` or commitment is refused
// before any query, so it tells a read that was let through.
describe("the registry's limit on reads of the lists and the package lookup", () => {
  const lists = ["/v1/mtst/verified-accounts", "/v1/mtst/verified-notes"];
  const reads = [...lists.map((list) => `${list}?limit=0`), "/v1/packages/nonsense"];
  const refuse = () =>
    vi.fn<RateLimiter["take"]>(async () => ({ ok: false, retryAfterSeconds: 42 }));
  const setUp = (options: Parameters<typeof createApp>[0]) =>
    request(createApp({ db: noDatabase, apiCompile: fakeApiCompile(), ...options }));

  it.each(reads)("answers 429 with Retry-After: %s", async (read) => {
    const res = await setUp({ readRateLimiter: { take: refuse() } })
      .get(read)
      .set("Origin", "https://example.com");
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "too many requests, retry later" });
    expect(res.headers["retry-after"]).toBe("42");
    // Nothing may keep the refusal.
    expect(res.headers).not.toHaveProperty("cache-control");
    expect(res.headers).toHaveProperty("access-control-allow-origin");
  });

  it("gives them all one budget", async () => {
    const limiter = createMemoryRateLimiter({ max: 3, windowMs: 60_000 });
    const app = setUp({ readRateLimiter: limiter });
    const statuses: number[] = [];
    for (const read of [...reads, ...reads]) {
      statuses.push((await app.get(read)).status);
    }
    expect(statuses).toEqual([400, 400, 400, 429, 429, 429]);
  });

  it("limits no verification and no other read", async () => {
    const take = refuse();
    const app = setUp({ readRateLimiter: { take } });
    for (const list of lists) {
      expect((await app.post(list).send({})).status).toBe(400);
      // Not an id, which is answered without a lookup.
      expect((await app.get(`${list}/nonsense`)).status).toBe(404);
    }
    expect((await app.get("/v1/mtst/verified-accounts/code/0xdeadbeef")).status).toBe(400);
    expect((await app.get("/v1/mtst/verified-notes/script/0xdeadbeef")).status).toBe(400);
    expect((await app.get("/v1/mtst/packages/masp/nonsense")).status).toBe(400);
    expect(take).not.toHaveBeenCalled();
  });

  it("refuses nothing when no limit is set", async () => {
    expect((await setUp({}).get(`${lists[0]}?limit=0`)).status).toBe(400);
  });
});
