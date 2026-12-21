import { request } from "miden-source-code-verification-test-utils";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.ts";
import type { ApiCompile } from "../src/lib/api-compile.ts";
import type { RateLimiter } from "../src/lib/rate-limit.ts";
import { fakeApiCompile, masmVerified } from "./fake-api-compile.ts";
import { noDatabase } from "./registry.ts";

// In process and without a database: the faked verify doesn't match, so a
// verification that is let through records nothing.
describe("a registry whose verifications are paused", () => {
  const NOTE_ID = "0xb080e8318dfdf8230bda5d8acd67119621aacfe89eab1d08deb3114cc87ac606";
  const files = { "miden-project.toml": '[package]\nname = "counter-note"\n' };
  const verifications = ["/v1/mtst/verified-accounts", "/v1/mtst/verified-notes"];
  const cleanup = "/admin/playground/cleanup";

  const setUp = (options: Parameters<typeof createApp>[0] = {}) => {
    const verify = vi.fn<ApiCompile["verify"]>(async () => ({
      ...masmVerified(files, `0x${"aa".repeat(32)}`),
      verified: false,
      root: `0x${"bb".repeat(32)}`,
    }));
    const app = request(
      createApp({
        db: noDatabase,
        apiCompile: fakeApiCompile({ verify }),
        verificationsPaused: true,
        ...options,
      }),
    );
    return { app, verify };
  };

  it.each([...verifications, cleanup])(
    "answers 503 with Retry-After, and does nothing: POST %s",
    async (path) => {
      const { app, verify } = setUp();
      const res = await app
        .post(path)
        .set("Origin", "https://example.com")
        .send({ noteId: NOTE_ID, files });
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: "verifications are paused, retry later" });
      expect(res.headers["retry-after"]).toBe("60");
      // A browser can read the refusal and its header.
      expect(res.headers).toHaveProperty("access-control-allow-origin");
      expect(res.headers["access-control-expose-headers"]).toBe("Retry-After");
      expect(verify).not.toHaveBeenCalled();
    },
  );

  it("refuses before it counts the request against the rate limit", async () => {
    const take = vi.fn<RateLimiter["take"]>(async () => ({ ok: false, retryAfterSeconds: 42 }));
    const { app } = setUp({ rateLimiter: { take } });
    for (const path of verifications) {
      expect((await app.post(path).send({})).status).toBe(503);
    }
    expect(take).not.toHaveBeenCalled();
  });

  it("refuses before it parses the body", async () => {
    const { app } = setUp();
    const res = await app
      .post("/v1/mtst/verified-notes")
      .set("Content-Type", "application/json")
      .send("{");
    expect(res.status).toBe(503);
  });

  it("refuses however the path is spelled", async () => {
    const { app } = setUp();
    expect((await app.post("/V1/mtst/Verified-Notes/").send({})).status).toBe(503);
  });

  it("still answers reads, and refuses no other POST", async () => {
    const { app } = setUp();
    // Each is answered without a database: an invalid parameter, or no route.
    expect((await app.get("/")).status).toBe(200);
    for (const path of verifications) {
      expect((await app.get(`${path}?limit=0`)).status).toBe(400);
    }
    expect((await app.get("/v1/mtst/verified-notes/script/0xdeadbeef")).status).toBe(400);
    expect((await app.get("/v1/packages/nonsense")).status).toBe(400);
    expect((await app.get("/v1/mtst/packages/masp/nonsense")).status).toBe(400);
    expect((await app.post("/v1/mtst/unknown").send({})).status).toBe(404);
  });

  it("refuses nothing when verifications aren't paused", async () => {
    const { app, verify } = setUp({ verificationsPaused: false });
    const res = await app.post("/v1/mtst/verified-notes").send({ noteId: NOTE_ID, files });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ verified: false });
    expect(verify).toHaveBeenCalledOnce();
    // The admin check answers: 404 without an `ADMIN_TOKEN`, 401 with one.
    expect([401, 404]).toContain((await app.post(cleanup)).status);
  });
});
