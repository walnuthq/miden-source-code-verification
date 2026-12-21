import path from "node:path";

import { defineConfig } from "vitest/config";

// Runs in Node, with `cloudflare:workers` stubbed and the registry's source
// rather than its build. The `d1-*` files run the registry's own cases on
// Wrangler's local D1, which needs no network.
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": path.resolve(import.meta.dirname, "./__tests__/cloudflare-workers.ts"),
      "miden-source-code-verification-api-registry/rate-limit": path.resolve(
        import.meta.dirname,
        "../api-registry/src/lib/rate-limit.ts",
      ),
      // The source too, so that the errors the D1 database throws are the
      // classes the registry's cases look for.
      "miden-source-code-verification-api-registry/db": path.resolve(
        import.meta.dirname,
        "../api-registry/src/db/index.ts",
      ),
    },
  },
  test: {
    env: { VERIFY_RATE_LIMIT: "30", VERIFY_RATE_LIMIT_WINDOW_SECONDS: "60" },
    // Each `d1-*` file starts a local D1, and some cases store megabytes.
    testTimeout: 30_000,
  },
});
