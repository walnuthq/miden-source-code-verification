// Read at runtime on the server (loaders), never baked into the client bundle:
// the server fetches the pages' data. The browser only follows the Download
// MASP links, to PUBLIC_API_REGISTRY_URL (constants.ts).
export const API_REGISTRY_URL = process.env.API_REGISTRY_URL ?? "http://localhost:8081";

// The registry's lookup by id waits on api-compile for up to 120 s (a cold
// container takes about 50 s to start) before answering 504 itself. Just past
// that, so its own answer normally arrives first. Follows
// `API_COMPILE_IMPORT_TIMEOUT_MS` (apps/api-registry/src/lib/constants.ts, used
// by apps/api-registry/src/lib/api-compile.ts).
export const API_REGISTRY_TIMEOUT_MS = 125_000;

// The registry's lookups by root and by commitment only read its database.
export const DATABASE_READ_TIMEOUT_MS = 10_000;

// The home page streams its lists after the ID form. Under the `streamTimeout`
// of entry.server.tsx, past which React Router rejects what is still pending, so
// that a slow list is reported like any other failure.
export const LIST_TIMEOUT_MS = 4_000;

// The request header that holds the visitor's address, where the platform sets
// it and a visitor can't: `cf-connecting-ip` on Cloudflare (cloudflare.config.ts).
// Unset by default: a server reached directly gets whatever headers its visitor
// sends.
export const VISITOR_ADDRESS_HEADER = process.env.VISITOR_ADDRESS_HEADER;
