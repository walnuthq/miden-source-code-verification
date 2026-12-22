import { defineWranglerConfig } from "wrangler/experimental-config";

// Build settings: `cf` builds this package with Wrangler. The rest of the
// Worker's configuration is in cloudflare.config.ts.
export default defineWranglerConfig({
  uploadSourceMaps: true,
});
