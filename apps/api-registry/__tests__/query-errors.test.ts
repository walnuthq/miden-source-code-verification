import { DrizzleQueryError, sql } from "drizzle-orm";
import express from "express";
import { request } from "miden-source-code-verification-test-utils";
import { errorHandler, HttpError } from "miden-source-code-verification-utils/http-errors";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DatabaseBatchError } from "../src/db/index.ts";
import { packagesTable } from "../src/db/schema.ts";
import { hideQueryErrors } from "../src/lib/query-errors.ts";
import { useSqliteDatabase } from "./registry.ts";

const queryError = new DrizzleQueryError(
  "select * from packages where id = ?",
  ["secret-param"],
  new Error("connection refused"),
);

const app = express();
app.get("/query", () => {
  throw queryError;
});
app.get("/plain", () => {
  throw new Error("masp store unavailable");
});
app.get("/http", () => {
  throw new HttpError(409, "note already verified");
});
app.use(hideQueryErrors);
app.use(errorHandler);

describe("hideQueryErrors", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers a failed query without its SQL and parameters, and logs it", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app).get("/query");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "database query failed" });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain("select");
    expect(text).not.toContain("secret-param");
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ cause: queryError }));
  });

  it("keeps the message of any other error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app).get("/plain");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "masp store unavailable" });
  });

  it("keeps the status of an HttpError", async () => {
    const res = await request(app).get("/http");

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "note already verified" });
  });
});

// What the SQLite file really throws, so that nothing of it reaches a client:
// the SQL, a value, or the driver's own message.
describe("a query or a batch the database refuses", () => {
  const database = useSqliteDatabase();
  const SECRET = `0x${"5e".repeat(32)}`;
  const failing = express();
  failing.get("/query", async () => {
    await database().run(sql`select ${SECRET} from no_such_table`);
  });
  failing.get("/insert", async () => {
    // The commitment is unique.
    for (let times = 0; times < 2; times++) {
      await database()
        .insert(packagesTable)
        .values({ commitment: SECRET, readOnly: {}, parameters: {} });
    }
  });
  failing.get("/batch", async () => {
    const insert = () =>
      database().insert(packagesTable).values({ commitment: SECRET, readOnly: {}, parameters: {} });
    await database().batch([insert(), insert()]);
  });
  failing.use(hideQueryErrors);
  failing.use(errorHandler);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["/query", "/insert", "/batch"])("hides it: %s", async (route) => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(failing).get(route);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "database query failed" });
    // The original is logged, for the operator.
    const [logged] = consoleError.mock.calls[0] ?? [];
    expect((logged as Error).cause).toBeInstanceOf(
      route === "/batch" ? DatabaseBatchError : DrizzleQueryError,
    );
  });

  it("changes nothing in a batch that fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await request(failing).get("/batch");
    expect(await database().$count(packagesTable)).toBe(0);
  });
});
