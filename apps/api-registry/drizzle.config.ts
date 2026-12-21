import { defineConfig } from "drizzle-kit";

import { DATABASE_PATH } from "./src/lib/constants.ts";

export default defineConfig({
  out: "./drizzle",
  schema: "./src/db/schema.ts",
  dialect: "sqlite",
  dbCredentials: { url: DATABASE_PATH },
});
