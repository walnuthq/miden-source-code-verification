import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { experimental_readRawConfig, getPlatformProxy } from "wrangler";

// The registry's D1 database, for the scripts of this directory, which run in
// Node on the operator's machine. Wrangler serves the binding: the real
// database through its remote bindings, with the login of whoever runs the
// script (`wrangler login`, or `CLOUDFLARE_API_TOKEN`), or the local one that
// `wrangler dev` uses.

// This package's database, as its Wrangler configuration names it: the local
// one is kept under the same id, so `--local` reads what `wrangler dev` and
// `pnpm db:migrate:local` wrote.
const configured = () => {
  const { rawConfig } = experimental_readRawConfig({
    config: path.resolve(import.meta.dirname, "../wrangler.jsonc"),
  });
  const database = rawConfig.d1_databases?.find(({ binding }) => binding === "DB");
  if (!database?.database_id || !database.database_name) {
    throw new Error("wrangler.jsonc has no D1 database bound as DB");
  }
  return { name: database.database_name, id: database.preview_database_id ?? database.database_id };
};

/** Which database a script was asked for: `--database-id <id>`, or `--local`. */
export type D1Target = { databaseId: string } | { local: true };

/** The options every script here takes to name its database. */
export const d1Options = {
  "database-id": { type: "string" },
  local: { type: "boolean", default: false },
} as const;

/** Reads the target from a script's parsed options, or stops with its usage. */
export const d1TargetFrom = (
  values: { "database-id"?: string; local?: boolean },
  usage: string,
): D1Target => {
  if (values.local && values["database-id"] === undefined) {
    return { local: true };
  }
  if (!values.local && values["database-id"]) {
    return { databaseId: values["database-id"] };
  }
  console.error(`Give either --database-id <id> or --local.\n\n${usage}`);
  process.exit(2);
};

/** Parses a script's arguments, with the database options. */
export const parseScriptArgs = <
  Options extends NonNullable<Parameters<typeof parseArgs>[0]>["options"],
>(
  options: Options,
) => parseArgs({ options: { ...d1Options, ...options }, strict: true });

/**
 * Opens the database, and gives what closes it. The local one is where
 * `wrangler dev` keeps it, under this package's `.wrangler`.
 */
export const openD1 = async (target: D1Target) => {
  const local = "local" in target;
  const database = configured();
  // A configuration of the script's own, with the one binding: this package's
  // names the production database, and has bindings a script doesn't need.
  const dir = mkdtempSync(path.join(tmpdir(), "registry-d1-"));
  const configPath = path.join(dir, "wrangler.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      name: "registry-script",
      compatibility_date: "2026-09-25",
      d1_databases: [
        {
          binding: "DB",
          database_name: database.name,
          database_id: local ? database.id : target.databaseId,
          remote: !local,
        },
      ],
    }),
  );
  const removeConfig = () => rmSync(dir, { recursive: true, force: true });
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath,
    remoteBindings: !local,
    persist: local ? { path: path.resolve(import.meta.dirname, "../.wrangler/state/v3") } : false,
  }).catch((error: unknown) => {
    removeConfig();
    throw error;
  });
  return {
    d1: proxy.env.DB,
    close: async () => {
      await proxy.dispose();
      removeConfig();
    },
  };
};
