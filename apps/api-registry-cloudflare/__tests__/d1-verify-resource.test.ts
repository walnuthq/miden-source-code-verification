import { verifyResourceCases } from "../../api-registry/__tests__/cases/verify-resource.cases.ts";
import { useD1Database } from "./d1";

// The registry's own cases, which it runs on a SQLite file, on D1.
verifyResourceCases(useD1Database);
