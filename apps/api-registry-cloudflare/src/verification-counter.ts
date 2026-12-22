import { DurableObject } from "cloudflare:workers";
import {
  type RateLimit,
  type RateLimiter,
  type RateLimitOutcome,
  type RateLimitWindow,
  takeFromWindow,
  verificationLimit,
} from "miden-source-code-verification-api-registry/rate-limit";

const WINDOW = "window";

// Counts one client address's requests against a limit, for every isolate of the
// Worker: each address has an object of its own per limit, and an object is a
// single instance. It is named after the first limit, on verifications:
// renaming a Durable Object class takes a `renamed` entry in `exports`.
// The window is in storage, since an object loses its memory after 10 idle
// seconds, and a client that paused would get a new budget.
export class VerificationCounter extends DurableObject<Env> {
  // The limit defaults to the verifications' for a Worker from before the
  // caller named it, which still runs while a deploy replaces it.
  async take(limit: RateLimit | undefined = verificationLimit): Promise<RateLimitOutcome> {
    if (limit === undefined) {
      return { ok: true };
    }
    const { storage } = this.ctx;
    const stored = storage.kv.get<RateLimitWindow>(WINDOW);
    const { window, taken } = takeFromWindow(stored, limit, Date.now());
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

// The registry's rate limiter for `limit` on those objects. Each limit but the
// verifications' prefixes its objects' names, so that it keeps its own count.
// The binding comes from the per-request `env`, so it is resolved on each call
// rather than captured here.
export const createDurableObjectRateLimiter = (
  getCounters: () => DurableObjectNamespace<VerificationCounter>,
  { limit, prefix = "" }: { limit: RateLimit; prefix?: string },
): RateLimiter => ({
  take: async (key) => await getCounters().getByName(`${prefix}${key}`).take(limit),
});
