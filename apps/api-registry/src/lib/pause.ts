import type { RequestHandler } from "express";
import { HttpError } from "miden-source-code-verification-utils/http-errors";

// How long a client is told to wait. A pause lasts minutes, and nothing knows
// when it ends.
const RETRY_AFTER_SECONDS = 60;

/** The routes that change the records, which a pause refuses. */
export const PAUSED_ROUTES = [
  "/v1/:networkId/verified-accounts",
  "/v1/:networkId/verified-notes",
  "/admin/playground/cleanup",
];

export class VerificationsPausedError extends HttpError {
  constructor() {
    super(503, "verifications are paused, retry later", {
      headers: { "Retry-After": String(RETRY_AFTER_SECONDS) },
    });
  }
}

/**
 * Refuses a request with a `VerificationsPausedError`. A `503`, which clients
 * resend after `Retry-After`: unlike a `429`, the client did nothing wrong.
 */
export const refuseWhilePaused: RequestHandler = () => {
  throw new VerificationsPausedError();
};
