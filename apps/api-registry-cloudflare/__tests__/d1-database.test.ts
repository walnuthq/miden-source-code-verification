import { databaseCases } from "../../api-registry/__tests__/cases/database.cases.ts";
import { useD1Database } from "./d1";

// The registry's own cases, which it runs on a SQLite file, on D1.
databaseCases(useD1Database);
