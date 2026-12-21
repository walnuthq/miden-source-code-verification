import { cleanupPlaygroundCases } from "./cases/cleanup-playground.cases.ts";
import { useSqliteDatabase } from "./registry.ts";

// The playground cleanup on a SQLite file. apps/api-registry-cloudflare
// runs the same cases on its own store.
cleanupPlaygroundCases(useSqliteDatabase);
