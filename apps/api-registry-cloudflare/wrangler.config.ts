import { defineWranglerConfig } from "wrangler/experimental-config";

// Build settings: `cf` builds this package with Wrangler. The rest of the
// Worker's configuration is in cloudflare.config.ts.
export default defineWranglerConfig({
  // `cf deploy` uploads any source map the build leaves in its output.
  uploadSourceMaps: false,
});
