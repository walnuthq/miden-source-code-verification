import { defineConfig } from "vitest/config";

// The test files that need neither api-compile nor Testnet, so CI can run
// them: each runs in process, on a temporary SQLite file where it needs a
// database. No setup file, unlike vitest.config.ts, so no `.env` either.
export default defineConfig({
  test: {
    environment: "node",
    include: [
      "__tests__/api-compile.test.ts",
      "__tests__/cleanup-playground.test.ts",
      "__tests__/database.test.ts",
      "__tests__/errors.test.ts",
      "__tests__/masp-store.test.ts",
      "__tests__/query-errors.test.ts",
      "__tests__/rate-limit.test.ts",
      "__tests__/resource-ids.test.ts",
      "__tests__/verifications-paused.test.ts",
      "__tests__/verified-lists.test.ts",
      "__tests__/verify-resource.test.ts",
    ],
  },
});
