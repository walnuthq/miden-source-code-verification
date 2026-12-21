import { cleanupPlaygroundCases } from "../../api-registry/__tests__/cases/cleanup-playground.cases.ts";
import { useD1Database } from "./d1";

// The registry's own cases, which it runs on a SQLite file, on D1.
cleanupPlaygroundCases(useD1Database);
