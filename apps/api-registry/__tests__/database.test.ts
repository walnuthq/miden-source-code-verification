import { databaseCases } from "./cases/database.cases.ts";
import { useSqliteDatabase } from "./registry.ts";

// The registry's database on a SQLite file. apps/api-registry-cloudflare
// runs the same cases on its own store.
databaseCases(useSqliteDatabase);
