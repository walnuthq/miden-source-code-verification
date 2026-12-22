import { defineWranglerConfig } from "wrangler/experimental-config";

// Build settings: `cf` builds this package with Wrangler. The rest of the
// Worker's configuration is in cloudflare.config.ts.
export default defineWranglerConfig({
  // web-verifier is a Vite app whose Dockerless build output lives in
  // `apps/web-verifier/dist` (built by the cf:dev / cf:deploy scripts). Those
  // scripts also copy in this package's `_headers` (asset caching).
  assetsDirectory: "../web-verifier/dist",
});
