// Lists the verified records whose project doesn't hold the code of every
// procedure its package invokes, which `/verify` refuses
// (docs/adr/0015-a-verified-project-holds-its-code.md). It assembles each
// stored project again and prints:
//
// - the packages with unresolved roots, with their records. Invoking a
//   procedure by root proves no bad intent: each is to be looked at, not
//   removed as is.
// - the packages it can't tell about: the project doesn't build, or builds into
//   another package than the stored one, as after a Miden upgrade. They are not
//   cleared: look at them too.
// - the totals.
//
// Needs `miden-assemble` and `miden-package-metadata` on PATH, both built from
// this branch or later (docs/claude/local-development.md): an older
// `miden-assemble` doesn't print the unresolved roots, and stops the script.
//
// Read only: SELECTs alone, on the D1 database named by `--database-id`, read
// with Wrangler's login, or on the local one with `--local`. The
// projects are written to temporary directories, deleted after each build, and
// none of their code runs (docs/adr/0007-masm-builds-run-no-project-code.md).
// Exits 0 whatever it finds, 1 when it can't read the database or run the
// tools.
//
//   pnpm --filter ./apps/api-registry-cloudflare find-unresolved-records --database-id <id>

import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { openProject } from "miden-source-code-verification-utils/project";

import { type D1Target, d1TargetFrom, openD1, parseScriptArgs } from "./d1.ts";

const execFile = promisify(execFileCallback);

type PackageRow = {
  id: string;
  name: string;
  commitment: string;
  files: unknown;
  entrypoint: string | null;
};
// As D1 answers the row: a JSON column as its text.
type StoredPackageRow = Omit<PackageRow, "files"> & { files: string };
type RecordRow = {
  package_id: string;
  kind: "account" | "note";
  network_id: string;
  root: string;
  source: string;
  // Milliseconds since the epoch.
  created_at: number;
};

// What a stored package's project says about it.
type Finding = { unresolved: string[] } | { cantTell: string };

// A tool that isn't there or is too old: nothing it says can be used.
class ToolError extends Error {}

// Runs a tool and reads the JSON it prints. A failed run is the project's
// (`failed`), unless the tool isn't installed. The tools get PATH alone, not
// the database's URL.
const runTool = async (
  name: string,
  args: string[],
): Promise<{ output: Record<string, unknown> } | { failed: string }> => {
  try {
    const { stdout } = await execFile(name, args, {
      // PATH alone. The cast is for this package's generated types, which
      // say every process has the Worker's variables.
      env: { PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv,
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { output: JSON.parse(stdout) as Record<string, unknown> };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new ToolError(`${name} is not on PATH`, { cause: error });
    }
    return { failed: `${name} failed: ${error instanceof Error ? error.message : String(error)}` };
  }
};

const inspect = async (row: PackageRow): Promise<Finding> => {
  // Checks every path: what is stored came from a client.
  const opened = openProject(row.files, row.entrypoint ?? undefined);
  if ("error" in opened) {
    return { cantTell: `not a project: ${opened.error}` };
  }
  const { files, entrypoint } = opened.project;
  const dir = await mkdtemp(join(tmpdir(), "find-unresolved-"));
  try {
    const projectRoot = join(dir, "project");
    for (const [path, content] of Object.entries(files)) {
      const file = join(projectRoot, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    const maspPath = join(dir, "package.masp");
    const assembled = await runTool("miden-assemble", [projectRoot, entrypoint, maspPath]);
    if ("failed" in assembled) {
      return { cantTell: assembled.failed };
    }
    const { built, rendered, unresolved } = assembled.output;
    if (built !== true) {
      return { cantTell: `doesn't build: ${String(rendered).trim()}` };
    }
    if (!Array.isArray(unresolved)) {
      throw new ToolError("miden-assemble is out of date: it printed no `unresolved`");
    }
    const metadata = await runTool("miden-package-metadata", [maspPath]);
    if ("failed" in metadata) {
      return { cantTell: metadata.failed };
    }
    const { commitment } = metadata.output;
    if (commitment !== row.commitment) {
      const roots = unresolved.length > 0 ? `, with unresolved ${unresolved.join(", ")}` : "";
      return { cantTell: `builds into another package, ${String(commitment)}${roots}` };
    }
    return { unresolved: unresolved.map(String) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const readDatabase = async (target: D1Target) => {
  const { d1, close } = await openD1(target);
  try {
    const ids = await d1
      .prepare("SELECT id FROM packages ORDER BY created_at, id")
      .all<{ id: string }>();
    // A package at a time: together, their sources could pass what one answer
    // may hold.
    const packages: PackageRow[] = [];
    for (const { id } of ids.results) {
      const row = await d1
        .prepare("SELECT id, name, commitment, files, entrypoint FROM packages WHERE id = ?")
        .bind(id)
        .first<StoredPackageRow>();
      if (row) {
        packages.push({ ...row, files: JSON.parse(row.files) });
      }
    }
    const records = await d1
      .prepare(
        `SELECT c.package_id, 'account' AS kind, a.network_id, a.code AS root, c.source, c.created_at
           FROM verified_account_components c
           JOIN verified_accounts_code a ON a.id = c.verified_account_id
         UNION ALL
         SELECT n.package_id, 'note' AS kind, n.network_id, n.script AS root, n.source, n.created_at
           FROM verified_notes_script n
          ORDER BY created_at, root`,
      )
      .all<RecordRow>();
    return { packages, records: records.results };
  } finally {
    await close();
  }
};

const { packages, records } = await readDatabase(
  d1TargetFrom(parseScriptArgs({}).values, "find-unresolved-records --database-id <id> | --local"),
);

const affected: { row: PackageRow; unresolved: string[] }[] = [];
const untold: { row: PackageRow; reason: string }[] = [];
try {
  for (const row of packages) {
    const finding = await inspect(row);
    if ("cantTell" in finding) {
      untold.push({ row, reason: finding.cantTell });
    } else if (finding.unresolved.length > 0) {
      affected.push({ row, unresolved: finding.unresolved });
    }
  }
} catch (error) {
  if (!(error instanceof ToolError)) {
    throw error;
  }
  console.error(error.message);
  process.exit(1);
}

const recordsOf = ({ id }: PackageRow) => records.filter(({ package_id }) => package_id === id);

// What clients sent (names, sources, the reports that quote their files) is
// printed as JSON strings, so it can't write control characters to the
// terminal.
const printPackage = (row: PackageRow) => {
  console.log(`- ${JSON.stringify(row.name)} ${row.commitment}`);
  for (const { kind, network_id, root, source, created_at } of recordsOf(row)) {
    console.log(
      `    ${kind} ${JSON.stringify(network_id)} ${root}, from ${JSON.stringify(source)}, ${new Date(created_at).toISOString()}`,
    );
  }
};

const countRecords = (rows: { row: PackageRow }[]) =>
  rows.reduce((count, { row }) => count + recordsOf(row).length, 0);

console.log(`Packages with unresolved roots (${affected.length}):`);
for (const { row, unresolved } of affected) {
  printPackage(row);
  console.log(`    unresolved: ${unresolved.join(", ")}`);
}
console.log(`Packages it can't tell about (${untold.length}):`);
for (const { row, reason } of untold) {
  printPackage(row);
  console.log(`    ${JSON.stringify(reason)}`);
}
console.log(
  `${packages.length} packages, ${records.length} records: ${affected.length} packages with unresolved roots (${countRecords(affected)} records), ${untold.length} it can't tell about (${countRecords(untold)} records), ${packages.length - affected.length - untold.length} that hold their code.`,
);
