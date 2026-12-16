import { DurableObject } from "cloudflare:workers";
import {
  type RateLimiter,
  type RateLimitOutcome,
  type RateLimitWindow,
  takeFromWindow,
  verificationLimit,
} from "miden-source-code-verification-api-registry/rate-limit";

const WINDOW = "window";

// Counts one client address's verifications, for every isolate of the Worker:
// each address has an object of its own, and an object is a single instance.
// The window is in storage, since an object loses its memory after 10 idle
// seconds, and a client that paused would get a new budget.
export class VerificationCounter extends DurableObject<Env> {
  async take(): Promise<RateLimitOutcome> {
    if (verificationLimit === undefined) {
      return { ok: true };
    }
    const { storage } = this.ctx;
    const stored = storage.kv.get<RateLimitWindow>(WINDOW);
    const { window, taken } = takeFromWindow(stored, verificationLimit, Date.now());
    if (taken.ok) {
      storage.kv.put(WINDOW, window);
    }
    if (window.end !== stored?.end) {
      await storage.setAlarm(window.end);
    }
    return taken;
  }

  // Leaves nothing stored for a client that is gone.
  override async alarm() {
    const { storage } = this.ctx;
    const stored = storage.kv.get<RateLimitWindow>(WINDOW);
    // A request may have started the next window just before this ran.
    if (stored !== undefined && Date.now() < stored.end) {
      await storage.setAlarm(stored.end);
      return;
    }
    await storage.deleteAll();
  }
}

// The registry's rate limiter on those objects. The binding comes from the
// per-request `env`, so it is resolved on each call rather than captured here.
export const createDurableObjectRateLimiter = (
  getCounters: () => DurableObjectNamespace<VerificationCounter>,
): RateLimiter => ({
  take: async (key) => await getCounters().getByName(key).take(),
});
