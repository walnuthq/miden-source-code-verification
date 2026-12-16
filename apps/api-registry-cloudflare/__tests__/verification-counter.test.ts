import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDurableObjectRateLimiter, VerificationCounter } from "../src/verification-counter";

// The limit is 30 per 60 seconds (vitest.config.ts).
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
  it("counts each key in an object of its own", async () => {
    const getByName = vi.fn<(name: string) => { take: () => Promise<{ ok: boolean }> }>((name) => ({
      take: async () => ({ ok: name === "203.0.113.7" }),
    }));
    const limiter = createDurableObjectRateLimiter(
      () => ({ getByName }) as unknown as DurableObjectNamespace<VerificationCounter>,
    );
    expect(await limiter.take("203.0.113.7")).toEqual({ ok: true });
    expect(await limiter.take("203.0.113.8")).toEqual({ ok: false });
  });
});
