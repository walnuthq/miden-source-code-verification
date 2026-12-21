import { and, eq, notExists } from "drizzle-orm";

import type { Database } from "./index.ts";
import { packagesTable, verifiedAccountComponentTable, verifiedNoteScriptTable } from "./schema.ts";

/** The packages no verified account component or note references. */
export const unreferencedPackage = (db: Database) =>
  and(
    notExists(
      db
        .select({ id: verifiedAccountComponentTable.id })
        .from(verifiedAccountComponentTable)
        .where(eq(verifiedAccountComponentTable.packageId, packagesTable.id)),
    ),
    notExists(
      db
        .select({ id: verifiedNoteScriptTable.id })
        .from(verifiedNoteScriptTable)
        .where(eq(verifiedNoteScriptTable.packageId, packagesTable.id)),
    ),
  );
