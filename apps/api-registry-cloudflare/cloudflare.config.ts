import { bindings, defineConfig, exports } from "cf/config";

const NAME = "miden-source-code-verification-api-registry";

// The custom domain is not declared here, and a deploy leaves it alone. Nor are
// the secrets, ADMIN_TOKEN and VERIFICATIONS_PAUSED: a deploy keeps them, and
// `bindings.secret()` would require VERIFICATIONS_PAUSED, which is only set to
// pause (README "Pausing verifications").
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
      PORT: bindings.text("8081"),
      ALLOWED_ORIGINS: bindings.text(
        "https://miden-verify.walnut.dev,https://miden-source-code-verification-web-verifier.walnut.dev,https://playground.miden.xyz,https://miden-playground.walnut.dev,https://qa-miden-playground.walnuthq.workers.dev,https://qa-miden-playground-web.walnuthq.workers.dev,https://testnet.midenscan.com,https://devnet.midenscan.com,https://explorer.devnet.miden.io,https://explorer.testnet.miden.io",
      ),
      API_COMPILE_URL: bindings.text(
        "https://miden-source-code-verification-api-compile.walnut.dev",
      ),
      // Verifications per client address and window (README "Rate limiting").
      VERIFY_RATE_LIMIT: bindings.text("30"),
      VERIFY_RATE_LIMIT_WINDOW_SECONDS: bindings.text("60"),
      // The same for reads of the lists and the package lookup.
      READ_RATE_LIMIT: bindings.text("60"),
      READ_RATE_LIMIT_WINDOW_SECONDS: bindings.text("60"),
      // The registry's records. The migrations are the registry's own
      // (`apps/api-registry/drizzle`, one `migration.sql` per folder), applied
      // by the deploy workflow before each deploy (`pnpm db:migrate`, which
      // names this id too). `cf dev` and the tests use a local database. Read
      // replication stays off: the registry reads what it just wrote.
      DB: bindings.d1({
        name: "miden-source-code-verification-registry",
        id: "f43aa23d-36fd-4948-948d-7c70453092cd",
      }),
      // Compiled packages (`.masp`), keyed `<commitment>.masp`, served by
      // `GET /v1/:networkId/packages/masp/:file`. `cf dev` uses a local
      // simulated bucket.
      MASP_BUCKET: bindings.r2({ name: "miden-source-code-verification-masp" }),
      // Counts each client address's verifications, against VERIFY_RATE_LIMIT,
      // and, in other objects of the class, its reads of the lists and the
      // package lookup, against READ_RATE_LIMIT. Not a rate limiting binding:
      // one let 77 of 90 requests past a limit of 30
      // (docs/adr/0016-rate-limiting-and-api-keys.md).
      VERIFICATION_COUNTER: bindings.durableObject({
        worker: NAME,
        exportName: "VerificationCounter",
      }),
    },
    // The Durable Object classes that exist now. `state: "deleted"` here would
    // erase a class's storage for good.
    exports: {
      VerificationCounter: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
