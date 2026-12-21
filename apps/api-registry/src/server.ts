import { createApp } from "./app.ts";
import { migrateSqliteDatabase, openSqliteDatabase } from "./db/sqlite.ts";
import { DATABASE_PATH, MIGRATIONS_DIR, PORT } from "./lib/constants.ts";

// Before it listens, so no request meets a database behind its code.
const db = openSqliteDatabase(DATABASE_PATH);
migrateSqliteDatabase(DATABASE_PATH, MIGRATIONS_DIR);

const app = createApp({ db });

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
