import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["__tests__/**/*.test.ts"],
    setupFiles: ["./__tests__/setup.ts"],
    // Each file has a database of its own, but several verify the same two
    // fixtures through the one api-compile, which then reads Testnet: one file
    // at a time keeps its helper tools within their timeout.
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
