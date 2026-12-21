// A setting that is a count. A typo stops the server: read as `NaN`, it would
// turn a protection off without a word.
const countFrom = (name: string, fallback: number, min = 0) => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    return fallback;
  }
  if (!/^\d+$/.test(value) || Number(value) < min) {
    throw new Error(`${name} must be a whole number from ${min}, not "${value}"`);
  }
  return Number(value);
};

export const PORT = process.env.PORT ?? "8081";
export const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS ?? "*";
export const API_COMPILE_URL = process.env.API_COMPILE_URL ?? "http://localhost:8080";
// A warm import takes about a second, but a cold container takes about 50 s to
// start first. This matches the 120 s the Cloudflare Worker in front of
// api-compile allows imports, so a cold start still answers; past it, a lookup
// answers 504 rather than hang.
export const API_COMPILE_IMPORT_TIMEOUT_MS = 120_000;
// A verification is a build in api-compile's queue. Just over the 120 s the
// Cloudflare Worker in front of api-compile allows one, so its own 504
// normally arrives first; this one is for an api-compile that stops answering
// altogether.
export const API_COMPILE_BUILD_TIMEOUT_MS = 150_000;
// Storing a compiled package takes well under a second. Past this, a
// verification fails rather than wait on a store that hangs.
export const MASP_PUT_TIMEOUT_MS = 30_000;
// The SQLite file of the default database, created with its directory when
// missing. Unused when the deployment supplies its own (see `createApp`).
export const DATABASE_PATH = process.env.DATABASE_PATH ?? ".data/registry.sqlite";
// The migrations the server applies to that file when it starts: the package's
// `drizzle` folder, which is in the directory the server runs from.
export const MIGRATIONS_DIR = "drizzle";
// Directory of the default (filesystem) store for compiled packages. Unused
// when the deployment supplies its own store (see `createApp`).
export const MASP_STORAGE_DIR = process.env.MASP_STORAGE_DIR ?? ".masp";
// The `Cache-Control` of the lists and of the package lookup, which can be a
// minute behind. The lookups by id and by root never are.
export const BRIEF_CACHE_CONTROL = "public, max-age=60";
// Bearer token for the `/admin` routes (the playground cleanup). They answer
// 404 when it's unset, so a deployment without it exposes none of them.
export const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? "";
// Set to anything, the registry records nothing: the verification routes and
// the playground cleanup answer 503 (lib/pause.ts), for the time of a
// maintenance that must find the records unchanged. Reads go on.
export const VERIFICATIONS_PAUSED = (process.env.VERIFICATIONS_PAUSED ?? "") !== "";
// How many verifications one client address may request per window, answered
// with a 429 past it (lib/rate-limit.ts). Unset or 0: no limit.
export const VERIFY_RATE_LIMIT = countFrom("VERIFY_RATE_LIMIT", 0);
export const VERIFY_RATE_LIMIT_WINDOW_SECONDS = countFrom(
  "VERIFY_RATE_LIMIT_WINDOW_SECONDS",
  60,
  1,
);
// The same for the reads that are limited, the lists and the package lookup,
// counted on their own.
export const READ_RATE_LIMIT = countFrom("READ_RATE_LIMIT", 0);
export const READ_RATE_LIMIT_WINDOW_SECONDS = countFrom("READ_RATE_LIMIT_WINDOW_SECONDS", 60, 1);
// How many reverse proxies stand in front of the registry (Express's `trust
// proxy`), which decides the client address. At 0 behind a proxy, every client
// has the proxy's address; set too high, a client can forge its own.
export const TRUST_PROXY_HOPS = countFrom("TRUST_PROXY_HOPS", 0);
