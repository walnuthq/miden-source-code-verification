import { isIPv6 } from "node:net";

import type { RequestHandler } from "express";
import { HttpError } from "miden-source-code-verification-utils/http-errors";

import { VERIFY_RATE_LIMIT, VERIFY_RATE_LIMIT_WINDOW_SECONDS } from "./constants.ts";

// How many verifications a client may request. It slows one that spams the
// registry with records (docs/adr/0016-rate-limiting-and-api-keys.md).

/** Counts requests per key, and says when one is over its limit. */
export type RateLimiter = {
  take(key: string): Promise<{ ok: true } | { ok: false; retryAfterSeconds: number }>;
};

export class RateLimitedError extends HttpError {
  constructor(retryAfterSeconds: number) {
    super(429, "too many verifications, retry later", {
      headers: { "Retry-After": String(retryAfterSeconds) },
    });
  }
}

/**
 * A {@link RateLimiter} that counts in this process's memory: `limit` takes per
 * key in each window of `windowMs`. Several processes, or Workers isolates,
 * each count on their own.
 */
export const createMemoryRateLimiter = ({
  limit,
  windowMs,
  now = Date.now,
}: {
  limit: number;
  windowMs: number;
  now?: () => number;
}): RateLimiter => {
  // One window for every key (so a client can spend two budgets around its end), so starting the next drops all the counts: the
  // map never holds more than the keys seen within one window.
  const counts = new Map<string, number>();
  let windowEnd = Number.NEGATIVE_INFINITY;
  return {
    take: async (key) => {
      const time = now();
      if (time >= windowEnd) {
        counts.clear();
        windowEnd = time + windowMs;
      }
      const count = counts.get(key) ?? 0;
      if (count >= limit) {
        return { ok: false, retryAfterSeconds: Math.ceil((windowEnd - time) / 1000) };
      }
      counts.set(key, count + 1);
      return { ok: true };
    },
  };
};

/** The in-memory limiter as `VERIFY_RATE_LIMIT` sets it, or none when it is 0. */
export const createVerificationLimiter = () =>
  VERIFY_RATE_LIMIT > 0
    ? createMemoryRateLimiter({
        limit: VERIFY_RATE_LIMIT,
        windowMs: VERIFY_RATE_LIMIT_WINDOW_SECONDS * 1000,
      })
    : undefined;

/**
 * What an address is counted as: an IPv6 one as its /64, since a client holds
 * at least that many addresses, and an IPv4 one as itself, also when a
 * dual-stack socket reports it as `::ffff:192.0.2.1`.
 */
export const addressKey = (address: string) => {
  if (!isIPv6(address)) {
    return address;
  }
  // `URL` spells an IPv6 address one way: lower case, no leading zeros, no
  // embedded IPv4 address. It takes no zone (`fe80::1%eth0`).
  const { hostname } = new URL(`http://[${address.replace(/%.*$/, "")}]`);
  // `::` stands for the zero groups missing to make eight.
  const [head = "", tail = ""] = hostname.slice(1, -1).split("::");
  const groupsOf = (part: string) => (part === "" ? [] : part.split(":"));
  const start = groupsOf(head);
  const end = groupsOf(tail);
  const groups = [...start, ...Array<string>(8 - start.length - end.length).fill("0"), ...end];
  if (groups.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
    return groups
      .slice(6)
      .map((group) => Number.parseInt(group, 16))
      .flatMap((value) => [value >> 8, value & 0xff])
      .join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
};

/**
 * Refuses a request with a `RateLimitedError` once its client's address is over
 * the limit. On Cloudflare, `req.ip` is the `CF-Connecting-IP`.
 */
export const limitVerifications =
  (rateLimiter: RateLimiter): RequestHandler =>
  async (req, _res, next) => {
    // Express has no address for a client that is already gone.
    if (req.ip !== undefined) {
      const taken = await rateLimiter.take(addressKey(req.ip));
      if (!taken.ok) {
        throw new RateLimitedError(taken.retryAfterSeconds);
      }
    }
    next();
  };
