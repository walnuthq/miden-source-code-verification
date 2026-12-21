// Copies the registry's records from the Postgres it ran on to its D1
// database, once, for the move (spec/registry-on-d1.md), or checks that the
// two hold the same records. Removed with the Postgres instance.
//
// - Postgres is read in one READ ONLY transaction, so the copy is of one
//   moment. Its connection string comes from `POSTGRES_URL`, and is never
//   printed.
// - D1 is written with bound values, parents before children. It must have
//   the registry's tables (`pnpm db:migrate`) and no record: a target that has
//   any is refused, so a second run can't double anything.
// - Ids are kept. Times are cut to the millisecond, which is what D1 keeps.
//   JSON is copied as Postgres writes it.
// - `--check` writes nothing: it compares the number of rows of each table and
//   a hash of every row, JSON keys sorted, and exits 1 on any difference.
//
// D1 is the database named by `--database-id`, written with Wrangler's login,
// or the local one with `--local`:
//
//   read -rs POSTGRES_URL && export POSTGRES_URL
//   pnpm --filter ./apps/api-registry-cloudflare copy-from-postgres --database-id <id>
//   pnpm --filter ./apps/api-registry-cloudflare copy-from-postgres --database-id <id> --check
//
// A copy that fails partway leaves the target with some records, which the
// next run refuses: empty its four tables first (`DELETE FROM`, children
// first), or start from a new database.

import { createHash } from "node:crypto";

import pg from "pg";

import { d1TargetFrom, openD1, parseScriptArgs } from "./d1.ts";

type Value = string | number | null;
type Row = Record<string, Value>;

// A table's columns, as both databases name them, in the order of the
// migration. `json` ones hold JSON text, `time` ones a time.
type Table = {
  name: string;
  columns: { name: string; kind?: "json" | "time" | "enum" }[];
};

const time = (name: string) => ({ name, kind: "time" as const });
const json = (name: string) => ({ name, kind: "json" as const });

// Parents before children: a row's foreign keys are of rows copied before it.
const TABLES: Table[] = [
  {
    name: "packages",
    columns: [
      { name: "id" },
      { name: "name" },
      { name: "type", kind: "enum" },
      json("files"),
      { name: "commitment" },
      json("manifest"),
      { name: "entrypoint" },
      { name: "built_with" },
      json("read_only"),
      json("parameters"),
      time("created_at"),
      time("updated_at"),
    ],
  },
  {
    name: "verified_accounts_code",
    columns: [
      { name: "id" },
      { name: "network_id" },
      { name: "code" },
      time("created_at"),
      time("updated_at"),
    ],
  },
  {
    name: "verified_account_components",
    columns: [
      { name: "id" },
      { name: "verified_account_id" },
      { name: "package_id" },
      { name: "packageCommitment" },
      { name: "source" },
      time("created_at"),
      time("updated_at"),
    ],
  },
  {
    name: "verified_notes_script",
    columns: [
      { name: "id" },
      { name: "network_id" },
      { name: "script" },
      { name: "source" },
      { name: "package_id" },
      { name: "packageCommitment" },
      time("created_at"),
      time("updated_at"),
    ],
  },
];

const quoted = (name: string) => `"${name}"`;

// How Postgres is asked for a column, so that it answers what D1 stores: a
// time as whole milliseconds since the epoch, JSON and the package type as
// text. The column has no time zone and the registry always read it as UTC, as
// `extract(epoch …)` does, so every answer keeps its time. The time is cut to
// the millisecond before the arithmetic, which is then exact on any Postgres
// (before 14, `extract` answers a double).
const selected = ({ name, kind }: Table["columns"][number]) => {
  const column = quoted(name);
  if (kind === "time") {
    return `round((extract(epoch from date_trunc('milliseconds', ${column})) * 1000)::numeric)::bigint::text as ${column}`;
  }
  return kind === "json" || kind === "enum" ? `${column}::text as ${column}` : column;
};

const readPostgres = async (connectionString: string) => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    // One snapshot for the four tables.
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = new Map<string, Row[]>();
    for (const table of TABLES) {
      const { rows } = await client.query<Record<string, string | null>>(
        `select ${table.columns.map(selected).join(", ")} from ${quoted(table.name)} order by id`,
      );
      tables.set(
        table.name,
        rows.map((row) =>
          Object.fromEntries(
            table.columns.map(({ name, kind }) => {
              const value = row[name] ?? null;
              return [name, kind === "time" && value !== null ? Number(value) : value];
            }),
          ),
        ),
      );
    }
    await client.query("ROLLBACK");
    return tables;
  } finally {
    await client.end();
  }
};

const count = async (d1: D1Database, table: Table) =>
  (await d1.prepare(`select count(*) as rows from ${quoted(table.name)}`).first<{ rows: number }>())
    ?.rows ?? 0;

// A package at a time: together, their sources could pass what one answer may
// hold.
const readD1 = async (d1: D1Database, table: Table): Promise<Row[]> => {
  const columns = table.columns.map(({ name }) => quoted(name)).join(", ");
  const ids = await d1
    .prepare(`select id from ${quoted(table.name)} order by id`)
    .all<{ id: string }>();
  const rows: Row[] = [];
  for (const { id } of ids.results) {
    const row = await d1
      .prepare(`select ${columns} from ${quoted(table.name)} where id = ?`)
      .bind(id)
      .first<Row>();
    if (row) {
      rows.push(row);
    }
  }
  return rows;
};

// The most a batch sends: D1 runs each batch in one transaction, and a request
// has a size of its own to stay under.
const MAX_BATCH_BYTES = 1_000_000;
const MAX_BATCH_STATEMENTS = 50;
// D1 holds 2,000,000 bytes in a row; the registry refuses a package over this.
const MAX_ROW_BYTES = 1_900_000;

const bytesOf = (row: Row) =>
  Object.values(row).reduce<number>(
    (bytes, value) => bytes + (typeof value === "string" ? Buffer.byteLength(value) : 8),
    0,
  );

const copy = async (d1: D1Database, source: Map<string, Row[]>) => {
  for (const table of TABLES) {
    if ((await count(d1, table)) > 0) {
      console.error(`The target isn't empty: ${table.name} has rows. Nothing was copied.`);
      return false;
    }
  }
  // Before the first write: a row D1 would refuse stops the copy with nothing
  // copied, not halfway.
  for (const table of TABLES) {
    for (const row of source.get(table.name) ?? []) {
      if (bytesOf(row) > MAX_ROW_BYTES) {
        console.error(
          `${table.name} ${String(row.id)} is ${bytesOf(row)} bytes, over what a D1 row may hold. Nothing was copied.`,
        );
        return false;
      }
    }
  }
  const started = Date.now();
  for (const table of TABLES) {
    const rows = source.get(table.name) ?? [];
    const insert = d1.prepare(
      `insert into ${quoted(table.name)} (${table.columns.map(({ name }) => quoted(name)).join(", ")}) values (${table.columns.map(() => "?").join(", ")})`,
    );
    let batch: D1PreparedStatement[] = [];
    let bytes = 0;
    const send = async () => {
      if (batch.length > 0) {
        await d1.batch(batch);
        batch = [];
        bytes = 0;
      }
    };
    for (const row of rows) {
      const size = bytesOf(row);
      if (batch.length >= MAX_BATCH_STATEMENTS || bytes + size > MAX_BATCH_BYTES) {
        await send();
      }
      batch.push(insert.bind(...table.columns.map(({ name }) => row[name] ?? null)));
      bytes += size;
    }
    await send();
    console.log(`${table.name}: ${rows.length} rows copied`);
  }
  console.log(`Copied in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  return true;
};

// A value with every object's keys in order, so that two JSON texts of the
// same value compare equal however each database wrote them.
const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, sorted(inner)]),
    );
  }
  return value;
};

const hashOf = (table: Table, row: Row) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        table.columns.map(({ name, kind }) => {
          const value = row[name] ?? null;
          return kind === "json" && typeof value === "string" ? sorted(JSON.parse(value)) : value;
        }),
      ),
    )
    .digest("hex");

const check = async (d1: D1Database, source: Map<string, Row[]>) => {
  let differences = 0;
  for (const table of TABLES) {
    const expected = new Map(
      (source.get(table.name) ?? []).map((row) => [String(row.id), hashOf(table, row)]),
    );
    const actual = new Map(
      (await readD1(d1, table)).map((row) => [String(row.id), hashOf(table, row)]),
    );
    const differing: string[] = [];
    for (const [id, hash] of expected) {
      if (!actual.has(id)) {
        differing.push(`${id}: missing from D1`);
      } else if (actual.get(id) !== hash) {
        differing.push(`${id}: differs`);
      }
    }
    for (const id of actual.keys()) {
      if (!expected.has(id)) {
        differing.push(`${id}: in D1 only`);
      }
    }
    console.log(
      `${table.name}: ${expected.size} rows in Postgres, ${actual.size} in D1, ${differing.length} differences`,
    );
    for (const difference of differing) {
      console.log(`  ${difference}`);
    }
    differences += differing.length;
  }
  if (differences > 0) {
    console.error(`${differences} differences.`);
    return false;
  }
  console.log("No difference.");
  return true;
};

const { values } = parseScriptArgs({ check: { type: "boolean", default: false } });
const target = d1TargetFrom(
  values,
  "copy-from-postgres (--database-id <id> | --local) [--check], with POSTGRES_URL set",
);
const postgresUrl = process.env.POSTGRES_URL;
if (!postgresUrl) {
  console.error("POSTGRES_URL is not set");
  process.exit(2);
}
const source = await readPostgres(postgresUrl);
const { d1, close } = await openD1(target);
try {
  const done = await (values.check ? check(d1, source) : copy(d1, source));
  process.exitCode = done ? 0 : 1;
} finally {
  await close();
}
