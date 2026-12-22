import { defineConfig } from "cf/config";

// A static-assets-only Worker serving the built web-verifier SPA; the assets
// directory is a build setting, in wrangler.config.ts. Its custom domains are
// not declared here, and a deploy leaves them alone.
export default defineConfig({
  worker: {
    name: "miden-source-code-verification-web-verifier",
    compatibilityDate: "2026-09-25",
    observability: {
      enabled: true,
    },
  },
});
