import { bindings, defineConfig } from "cf/config";

// The custom domains are not declared here, and a deploy leaves them alone.
export default defineConfig({
  worker: {
    name: "miden-source-code-verification-web-viewer",
    entrypoint: "src/index.ts",
    compatibilityDate: "2026-09-25",
    // Populates `process.env` from the text bindings, which is where web-viewer
    // reads its config (as on Node).
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
    },
    env: {
      // A plain same-zone fetch reaches the registry only because it runs on a
      // Custom Domain; a Worker on a route would need a service binding instead.
      // Override locally in `.dev.vars` (e.g. http://localhost:8081).
      API_REGISTRY_URL: bindings.text(
        "https://miden-source-code-verification-api-registry.walnut.dev",
      ),
      // The header Cloudflare puts the visitor's address in, whatever the visitor
      // sent. The server passes it on to the registry as `x-real-ip` when it
      // reads a list or a package, which the registry limits per address
      // (docs/adr/0016-rate-limiting-and-api-keys.md).
      VISITOR_ADDRESS_HEADER: bindings.text("cf-connecting-ip"),
      // The client build of web-viewer (`assetsDirectory` in wrangler.config.ts).
      // Requests matching a file there are served straight from the assets;
      // everything else falls through to the Worker, which server-renders the
      // page.
      ASSETS: bindings.assets(),
    },
  },
});
