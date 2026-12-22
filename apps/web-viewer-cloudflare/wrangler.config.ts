import { defineWranglerConfig } from "wrangler/experimental-config";

// Build settings: `cf` builds this package with Wrangler. The rest of the
// Worker's configuration is in cloudflare.config.ts.
export default defineWranglerConfig({
  // `react-router build` -> build/client, run by the cf:dev / cf:deploy scripts,
  // which also copy in this package's `_headers` (asset caching).
  assetsDirectory: "../web-viewer/build/client",
  // `cf deploy` uploads any source map the build leaves in its output.
  uploadSourceMaps: false,
});
