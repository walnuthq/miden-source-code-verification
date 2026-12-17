import { type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Page } from "miden-source-code-verification-utils/api-registry";

import { parseRoot } from "./roots.ts";

// The pages of the registry's lists: what a request asks for, and where the
// next page starts (docs/adr/0017-verified-records-are-listed-by-page.md).

// The size of a page: unless the client asks for another, and at most.
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

/** A page can be a minute behind: the lookups by id and by root never are. */
export const LIST_CACHE_CONTROL = "public, max-age=60";

// Where a page ended: the creation time and id of its last record. The time is
// to the microsecond, as Postgres stores it. A `Date` holds milliseconds, so a
// cursor made from one would skip the records created earlier in the same
// millisecond.
type Cursor = { createdAt: string; id: string };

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
  Buffer.from(`${createdAt}_${id}`).toString("base64url");

// `undefined` for anything that isn't a page's `nextCursor`, or that names a
// time that doesn't exist, which Postgres would refuse.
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
  const time = new Date(`${milliseconds}Z`);
  if (Number.isNaN(time.getTime()) || time.toISOString() !== `${milliseconds}Z`) {
    return undefined;
  }
  const [createdAt = "", id = ""] = decoded.split("_");
  const cursor = { createdAt, id };
  // Decoding skips characters that aren't base64url.
  return encodeCursor(cursor) === value ? cursor : undefined;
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

type ListedTable = { createdAt: PgColumn; id: PgColumn };

/** The `cursorCreatedAt` that {@link toPage} needs of each row. */
export const cursorCreatedAt = (table: ListedTable): SQL<string> =>
  sql<string>`to_char(${table.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`;

/**
 * The records after `cursor`, newest first. Compared as a row, so that an
 * index on both columns finds the page.
 */
export const isAfter =
  (cursor: Cursor) =>
  (table: ListedTable): SQL =>
    sql`(${table.createdAt}, ${table.id}) < (${cursor.createdAt}::timestamp, ${cursor.id}::uuid)`;

/**
 * The page of at most `limit` items in `rows`, which were read with one more
 * than that, to know whether another page follows.
 */
export const toPage = <Row extends { id: string; cursorCreatedAt: string }, Item>(
  rows: Row[],
  limit: number,
  toItem: (row: Row) => Item,
): Page<Item> => {
  const listed = rows.slice(0, limit);
  const last = listed.at(-1);
  return {
    items: listed.map(toItem),
    nextCursor:
      last && rows.length > limit
        ? encodeCursor({ createdAt: last.cursorCreatedAt, id: last.id })
        : null,
  };
};
