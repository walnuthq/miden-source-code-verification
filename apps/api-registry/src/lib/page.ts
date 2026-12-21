import { type SQL, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Page } from "miden-source-code-verification-utils/api-registry";

import { parseRoot } from "./roots.ts";

// The pages of the registry's lists: what a request asks for, and where the
// next page starts (docs/adr/0017-verified-records-are-listed-by-page.md).

// The size of a page: unless the client asks for another, and at most.
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

// Where a page ended: the creation time and id of its last record. The time is
// written to the microsecond, as Postgres stored it when the registry was on
// it, so the cursors handed out then still parse. Records are now kept to the
// millisecond: the last three digits are written as `000` and ignored when
// read (docs/adr/0017-verified-records-are-listed-by-page.md).
type Cursor = { createdAt: Date; id: string };

/** What a list is asked for: at most `limit` records, from where `cursor` ended. */
export type PageRequest = {
  limit: number;
  cursor?: Cursor;
  /** Only the records that use this package. */
  packageCommitment?: string;
};

// `undefined` for anything but a whole number in range: a limit over the
// maximum isn't lowered to it, or the client would take a short page for the
// last one.
const parseLimit = (value: unknown) => {
  if (typeof value !== "string" || !/^[1-9]\d{0,2}$/.test(value)) {
    return undefined;
  }
  const limit = Number(value);
  return limit <= MAX_PAGE_SIZE ? limit : undefined;
};

const CURSOR_PATTERN =
  /^([1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})\d{3}_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const encodeCursor = ({ createdAt, id }: Cursor) =>
  Buffer.from(`${createdAt.toISOString().slice(0, -1)}000_${id}`).toString("base64url");

// `undefined` for anything that isn't a page's `nextCursor`, or that names a
// time that doesn't exist.
const parseCursor = (value: unknown): Cursor | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const decoded = Buffer.from(value, "base64url").toString();
  const milliseconds = CURSOR_PATTERN.exec(decoded)?.[1];
  if (milliseconds === undefined) {
    return undefined;
  }
  // `Date` refuses an hour 25, and turns February 30 into March 2.
  const createdAt = new Date(`${milliseconds}Z`);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== `${milliseconds}Z`) {
    return undefined;
  }
  const [written = "", id = ""] = decoded.split("_");
  // Decoding skips characters that aren't base64url.
  return Buffer.from(`${written}_${id}`).toString("base64url") === value
    ? { createdAt, id }
    : undefined;
};

/**
 * Reads a list's query parameters, or says which one is invalid. One sent
 * twice is, as Express then gives an array.
 */
export const parsePageRequest = (
  query: Record<string, unknown>,
): { request: PageRequest } | { error: string } => {
  const limit = query.limit === undefined ? DEFAULT_PAGE_SIZE : parseLimit(query.limit);
  if (limit === undefined) {
    return { error: "invalid limit" };
  }
  const cursor = parseCursor(query.cursor);
  if (query.cursor !== undefined && !cursor) {
    return { error: "invalid cursor" };
  }
  const packageCommitment =
    typeof query.package === "string" ? parseRoot(query.package) : undefined;
  if (query.package !== undefined && packageCommitment === undefined) {
    return { error: "invalid package commitment" };
  }
  return { request: { limit, cursor, packageCommitment } };
};

type ListedTable = { createdAt: SQLiteColumn; id: SQLiteColumn };

/**
 * The records after `cursor`, newest first. Compared as a row, so that an
 * index on both columns finds the page.
 */
export const isAfter =
  (cursor: Cursor) =>
  (table: ListedTable): SQL =>
    sql`(${table.createdAt}, ${table.id}) < (${cursor.createdAt.getTime()}, ${cursor.id})`;

/**
 * The page of at most `limit` items in `rows`, which were read with one more
 * than that, to know whether another page follows.
 */
export const toPage = <Row extends { id: string; createdAt: Date }, Item>(
  rows: Row[],
  limit: number,
  toItem: (row: Row) => Item,
): Page<Item> => {
  const listed = rows.slice(0, limit);
  const last = listed.at(-1);
  return {
    items: listed.map(toItem),
    nextCursor:
      last && rows.length > limit ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
  };
};
