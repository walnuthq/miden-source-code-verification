import { isIPv6 } from "node:net";

import type { RequestHandler } from "express";
import { HttpError } from "miden-source-code-verification-utils/http-errors";

import {
  READ_RATE_LIMIT,
  READ_RATE_LIMIT_WINDOW_SECONDS,
  VERIFY_RATE_LIMIT,
  VERIFY_RATE_LIMIT_WINDOW_SECONDS,
} from "./constants.ts";

// How many verifications a client may request, which slows one that spams the
// registry with records (docs/adr/0016-rate-limiting-and-api-keys.md), and how
// many lists and packages it may read, which slows one that walks the whole
// registry (docs/adr/0017-verified-records-are-listed-by-page.md). Each has a
// limit and a count of its own.

/** Whether a request is within the limit. */
export type RateLimitOutcome = { ok: true } | { ok: false; retryAfterSeconds: number };

/** Counts requests per key, and says when one is over its limit. */
export type RateLimiter = {
  take(key: string): Promise<RateLimitOutcome>;
};

export class RateLimitedError extends HttpError {
  constructor(message: string, retryAfterSeconds: number) {
    super(429, message, {
      headers: { "Retry-After": String(retryAfterSeconds) },
    });
  }
}

export type RateLimit = { max: number; windowMs: number };

/** One client's count, until `end` (in ms since the epoch). */
export type RateLimitWindow = { count: number; end: number };

/**
 * Counts a request at `now` in `window`, the client's last one if it has any.
 * Once that has ended, the request starts a new one. Returns the window to keep.
 */
export const takeFromWindow = (
  window: RateLimitWindow | undefined,
  { max, windowMs }: RateLimit,
  now: number,
): { window: RateLimitWindow; taken: RateLimitOutcome } => {
  const current =
    window !== undefined && now < window.end ? window : { count: 0, end: now + windowMs };
  if (current.count >= max) {
    return {
      window: current,
      taken: { ok: false, retryAfterSeconds: Math.ceil((current.end - now) / 1000) },
    };
  }
  return { window: { ...current, count: current.count + 1 }, taken: { ok: true } };
};

/**
 * A {@link RateLimiter} that counts in this process's memory. Several
 * processes each count on their own.
 */
export const createMemoryRateLimiter = ({
  now = Date.now,
  ...limit
}: RateLimit & { now?: () => number }): RateLimiter => {
  const windows = new Map<string, RateLimitWindow>();
  let nextSweep = 0;
  return {
    take: async (key) => {
      const time = now();
      // Drops the ended windows once per `windowMs`, so the map doesn't grow
      // with every client ever seen.
      if (time >= nextSweep) {
        for (const [other, { end }] of windows) {
          if (time >= end) {
            windows.delete(other);
          }
        }
        nextSweep = time + limit.windowMs;
      }
      const { window, taken } = takeFromWindow(windows.get(key), limit, time);
      windows.set(key, window);
      return taken;
    },
  };
};

const limitFrom = (max: number, windowSeconds: number): RateLimit | undefined =>
  max > 0 ? { max, windowMs: windowSeconds * 1000 } : undefined;

/** The limit the environment sets, or none when `VERIFY_RATE_LIMIT` is 0. */
export const verificationLimit = limitFrom(VERIFY_RATE_LIMIT, VERIFY_RATE_LIMIT_WINDOW_SECONDS);

/** The same for the limited reads, and `READ_RATE_LIMIT`. */
export const readLimit = limitFrom(READ_RATE_LIMIT, READ_RATE_LIMIT_WINDOW_SECONDS);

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
 * Refuses a request with a `RateLimitedError` of this `message` once its
 * client's address is over the limit. On Cloudflare, `req.ip` is the
 * `CF-Connecting-IP`. A limiter that fails refuses nobody: the limit only slows
 * abuse, and isn't worth an outage.
 */
const limitRequests =
  (message: string) =>
  (rateLimiter: RateLimiter): RequestHandler =>
  async (req, _res, next) => {
    // Express has no address for a client that is already gone.
    if (req.ip !== undefined) {
      const taken = await rateLimiter.take(addressKey(req.ip)).catch((error: unknown) => {
        console.error("The rate limiter failed, so a request wasn't counted:", error);
        return { ok: true } as const;
      });
      if (!taken.ok) {
        throw new RateLimitedError(message, taken.retryAfterSeconds);
      }
    }
    next();
  };

export const limitVerifications = limitRequests("too many verifications, retry later");
export const limitReads = limitRequests("too many requests, retry later");
