import { httpServerHandler } from "cloudflare:node";
import { createApp } from "miden-source-code-verification-api-registry/app";
import { createDb } from "miden-source-code-verification-api-registry/db";
import {
  readLimit,
  verificationLimit,
} from "miden-source-code-verification-api-registry/rate-limit";

import { createR2MaspStore } from "./r2-masp-store";
import { createDurableObjectRateLimiter, type VerificationCounter } from "./verification-counter";

// The Durable Object class, which the Worker's entrypoint must export.
export { VerificationCounter } from "./verification-counter";

// Cloudflare Workers entrypoint: run the vendor-neutral Express app from
// `miden-source-code-verification-api-registry` on top of the Workers Node-compat
// HTTP server.
//
// Workers cannot reuse a database connection across requests (a socket is bound
// to the I/O context of the request that opened it), so we open a fresh
// connection per request through Hyperdrive and let the app dispose it when the
// response closes. Hyperdrive keeps the upstream Postgres connections warm at the
// edge, so this stays cheap and avoids exhausting the origin database.
const PORT = Number(process.env.PORT ?? "8081");

// `env` (and therefore the Hyperdrive, R2 and Durable Object bindings) is only
// available per request, not at module load. Capture them on first request —
// they are stable for the lifetime of the isolate.
let connectionString: string | undefined;
let maspBucket: R2Bucket | undefined;
let verificationCounters: DurableObjectNamespace<VerificationCounter> | undefined;

const getVerificationCounters = () => {
  if (!verificationCounters) {
    throw new Error("Verification counters not initialized");
  }
  return verificationCounters;
};

const app = createApp({
  requestDbFactory: () => {
    if (!connectionString) {
      throw new Error("Hyperdrive connection string not initialized");
    }
    return createDb(connectionString);
  },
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
    connectionString ??= env.HYPERDRIVE.connectionString;
    maspBucket ??= env.MASP_BUCKET;
    verificationCounters ??= env.VERIFICATION_COUNTER;
    return fetchHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
