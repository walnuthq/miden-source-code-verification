import path from "node:path";

import { defineConfig } from "vitest/config";

// Runs in Node, with `cloudflare:workers` stubbed and the registry's source
// rather than its build.
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": path.resolve(import.meta.dirname, "./__tests__/cloudflare-workers.ts"),
      "miden-source-code-verification-api-registry/rate-limit": path.resolve(
        import.meta.dirname,
        "../api-registry/src/lib/rate-limit.ts",
      ),
    },
  },
  test: {
    env: { VERIFY_RATE_LIMIT: "30", VERIFY_RATE_LIMIT_WINDOW_SECONDS: "60" },
  },
});
