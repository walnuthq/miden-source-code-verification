import { bindings, defineConfig, defineContainer, exports } from "cf/config";

const NAME = "miden-source-code-verification-api-compile";

const compiler = defineContainer({
  // The production container app. Another name would create a second one.
  name: `${NAME}-compiler`,
  // api-compile is a pnpm workspace package whose Dockerfile builds from the
  // monorepo root (needs the workspace lockfile + apps/api-compile/* paths),
  // matching docker-compose's `context: .`. Default context is the Dockerfile's
  // dir, so point it at the repo root instead.
  image: { dockerfile: "../api-compile/Dockerfile", buildContext: "../../" },
  maxInstances: 1,
  // 1/4 vCPU, 1 GiB, 4 GB disk. Builds assemble MASM in ~40 ms and the image is
  // ~0.4 GB; with every slot busy (4 builds or verifications and 4 imports at
  // once) the container's memory peaked at 364 MiB locally, above lite's
  // 256 MiB. standard-2 was for cargo and its 1.6 GB warm cache, until
  // 2026-11-26.
  instanceType: "basic",
  // Next to the Miden nodes (gateway.fm, Lelystad NL), which every import and
  // verification calls several times. The Durable Object's `locationHint`
  // (src/server.ts) doesn't place the container.
  constraints: { regions: ["WEUR"] },
  // Off unless someone is debugging the container: when enabled, anyone with
  // write access to it can SSH in.
  ssh: { enabled: false },
});

// No text bindings: they would reach this Worker, which reads none, and never
// the container. Its environment is the Dockerfile's `ENV` plus `envVars` in
// src/server.ts. The custom domain is not declared here, and a deploy leaves it
// alone.
export default defineConfig({
  worker: {
    name: NAME,
    entrypoint: "src/server.ts",
    compatibilityDate: "2026-09-25",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
    },
    env: {
      COMPILER: bindings.durableObject({ worker: NAME, exportName: "Compiler" }),
    },
    // The Durable Object classes that exist now. `state: "deleted"` here would
    // erase a class's storage for good.
    exports: {
      Compiler: exports.durableObject({ storage: "sqlite", container: compiler }),
    },
  },
  containers: [compiler],
});
