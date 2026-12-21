import { existsSync } from "node:fs";

// Like the dev scripts' --env-file-if-exists=.env: shell variables win. The
// tests that verify for real read `API_COMPILE_URL` from it.
if (existsSync(".env")) process.loadEnvFile();
