import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDurableObjectRateLimiter, VerificationCounter } from "../src/verification-counter";

// The default limit is 30 per 60 seconds (vitest.config.ts).
describe("VerificationCounter", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setUp = () => {
    const stored = new Map<string, unknown>();
    const storage = {
      kv: {
        get: (key: string) => structuredClone(stored.get(key)),
        put: (key: string, value: unknown) => void stored.set(key, structuredClone(value)),
      },
      setAlarm: vi.fn<(time: number) => Promise<void>>(async () => {}),
      deleteAll: async () => stored.clear(),
    };
    // An object that lost its memory is a new instance on the same storage.
    const wake = () =>
      new VerificationCounter({ storage } as unknown as DurableObjectState, {} as Env);
    return { stored, storage, wake };
  };

  it("keeps the count when it loses its memory", async () => {
    const { wake } = setUp();
    const counter = wake();
    for (let i = 0; i < 30; i++) {
      expect(await counter.take()).toEqual({ ok: true });
    }
    vi.advanceTimersByTime(14_000);
    expect(await wake().take()).toEqual({ ok: false, retryAfterSeconds: 46 });
  });

  it("counts against the limit it is given", async () => {
    const { wake } = setUp();
    const limit = { max: 2, windowMs: 10_000 };
    expect(await wake().take(limit)).toEqual({ ok: true });
    expect(await wake().take(limit)).toEqual({ ok: true });
    expect(await wake().take(limit)).toEqual({ ok: false, retryAfterSeconds: 10 });
  });

  it("starts a new window once the last one has ended", async () => {
    const { storage, wake } = setUp();
    for (let i = 0; i < 31; i++) {
      await wake().take();
    }
    vi.advanceTimersByTime(60_000);
    expect(await wake().take()).toEqual({ ok: true });
    expect(storage.setAlarm.mock.calls).toEqual([[1_060_000], [1_120_000]]);
  });

  it("stores nothing once its alarm has run", async () => {
    const { stored, wake } = setUp();
    await wake().take();
    expect(stored.size).toBe(1);
    vi.advanceTimersByTime(60_000);
    await wake().alarm();
    expect(stored.size).toBe(0);
  });

  it("keeps a window that started before the last one's alarm ran", async () => {
    const { stored, storage, wake } = setUp();
    await wake().take();
    vi.advanceTimersByTime(60_000);
    await wake().take();
    storage.setAlarm.mockClear();
    await wake().alarm();
    expect(stored.size).toBe(1);
    expect(storage.setAlarm).toHaveBeenCalledExactlyOnceWith(1_120_000);
  });
});

describe("createDurableObjectRateLimiter", () => {
  const verifications = { max: 30, windowMs: 60_000 };
  const reads = { max: 60, windowMs: 60_000 };

  const setUp = () => {
    const take = vi.fn<(name: string, limit: unknown) => Promise<{ ok: boolean }>>(
      async (name) => ({ ok: name === "203.0.113.7" }),
    );
    const counters = {
      getByName: (name: string) => ({ take: (limit: unknown) => take(name, limit) }),
    } as unknown as DurableObjectNamespace<VerificationCounter>;
    return { take, getCounters: () => counters };
  };

  it("counts each key in an object of its own", async () => {
    const { getCounters } = setUp();
    const limiter = createDurableObjectRateLimiter(getCounters, { limit: verifications });
    expect(await limiter.take("203.0.113.7")).toEqual({ ok: true });
    expect(await limiter.take("203.0.113.8")).toEqual({ ok: false });
  });

  it("counts a key's reads apart from its verifications, each against its limit", async () => {
    const { take, getCounters } = setUp();
    await createDurableObjectRateLimiter(getCounters, { limit: verifications }).take("203.0.113.7");
    await createDurableObjectRateLimiter(getCounters, { limit: reads, prefix: "read:" }).take(
      "203.0.113.7",
    );
    expect(take.mock.calls).toEqual([
      ["203.0.113.7", verifications],
      ["read:203.0.113.7", reads],
    ]);
  });
});
