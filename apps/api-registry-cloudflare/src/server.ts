import { httpServerHandler } from "cloudflare:node";
import { createApp } from "miden-source-code-verification-api-registry/app";
import {
  readLimit,
  verificationLimit,
} from "miden-source-code-verification-api-registry/rate-limit";

import { createD1Database } from "./d1-database";
import { createR2MaspStore } from "./r2-masp-store";
import { createDurableObjectRateLimiter, type VerificationCounter } from "./verification-counter";

// The Durable Object class, which the Worker's entrypoint must export.
export { VerificationCounter } from "./verification-counter";

// Cloudflare Workers entrypoint: run the vendor-neutral Express app from
// `miden-source-code-verification-api-registry` on top of the Workers Node-compat
// HTTP server, with its records in D1 and its artifacts in R2.
const PORT = Number(process.env.PORT ?? "8081");

// `env` (and therefore the D1, R2 and Durable Object bindings) is only
// available per request, not at module load. Capture them on first request —
// they are stable for the lifetime of the isolate.
let d1: D1Database | undefined;
let maspBucket: R2Bucket | undefined;
let verificationCounters: DurableObjectNamespace<VerificationCounter> | undefined;

const getVerificationCounters = () => {
  if (!verificationCounters) {
    throw new Error("Verification counters not initialized");
  }
  return verificationCounters;
};

const app = createApp({
  db: createD1Database(() => {
    if (!d1) {
      throw new Error("D1 database not initialized");
    }
    return d1;
  }),
  maspStore: createR2MaspStore(() => {
    if (!maspBucket) {
      throw new Error("R2 MASP bucket not initialized");
    }
    return maspBucket;
  }),
  rateLimiter:
    verificationLimit &&
    createDurableObjectRateLimiter(getVerificationCounters, { limit: verificationLimit }),
  readRateLimiter:
    readLimit &&
    createDurableObjectRateLimiter(getVerificationCounters, { limit: readLimit, prefix: "read:" }),
});
app.listen(PORT);

const { fetch: fetchHandler } = httpServerHandler({ port: PORT });
if (!fetchHandler) {
  throw new Error("httpServerHandler did not provide a fetch handler");
}

export default {
  fetch(request, env, ctx) {
    d1 ??= env.DB;
    maspBucket ??= env.MASP_BUCKET;
    // `cf` types a binding by its class only when cloudflare.config.ts imports
    // this module, and the scripts import that file in Node.
    verificationCounters ??=
      env.VERIFICATION_COUNTER as DurableObjectNamespace<VerificationCounter>;
    return fetchHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
