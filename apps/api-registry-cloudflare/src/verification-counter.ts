import { DurableObject } from "cloudflare:workers";
import {
  createVerificationLimiter,
  type RateLimiter,
} from "miden-source-code-verification-api-registry/rate-limit";

// Counts one client address's verifications, for every isolate of the Worker:
// each address has an object of its own, and an object is a single instance.
// The count is in memory. An idle object is evicted, which forgets a window
// nobody is using.
export class VerificationCounter extends DurableObject<Env> {
  readonly #limiter = createVerificationLimiter();

  take(key: string): ReturnType<RateLimiter["take"]> {
    return this.#limiter?.take(key) ?? Promise.resolve({ ok: true });
  }
}

// The registry's rate limiter on those objects. The binding comes from the
// per-request `env`, so it is resolved on each call rather than captured here.
export const createDurableObjectRateLimiter = (
  getCounters: () => DurableObjectNamespace<VerificationCounter>,
): RateLimiter => ({
  take: async (key) => await getCounters().getByName(key).take(key),
});
