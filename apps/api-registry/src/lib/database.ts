import type { Request } from "express";

import type { Database } from "../db/index.ts";

/** The database `createApp` attached to the app handling `req`. */
export const getDb = (req: Request): Database => req.app.locals.db;
