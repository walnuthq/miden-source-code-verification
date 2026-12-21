import { verifiedListsCases } from "./cases/verified-lists.cases.ts";
import { useSqliteDatabase } from "./registry.ts";

// The lists and the package lookup on a SQLite file. apps/api-registry-cloudflare
// runs the same cases on its own store.
verifiedListsCases(useSqliteDatabase);
