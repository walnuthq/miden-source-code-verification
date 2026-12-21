// Lists the verified records the registry holds for standard code, which is
// never verified (GLOSSARY.md, "Standard component" and "Standard note"):
//
// - a verified account whose packages export nothing but procedures of
//   standard components (`standardComponentProcedures`), so none of its
//   packages accounts for custom code. The registry keeps no account's
//   procedures, so this can't tell whether the account has custom code no
//   package covers (a copy of the basic wallet verifying an account that also
//   holds a custom component is such a record, and a sound one): each record
//   listed is to be looked at, not removed as is.
// - a verified note whose script is a standard note's (`standardNotes`).
//
// The roots are those of the `miden-standards` the fixtures were generated
// from (0.18.0 when written): a component's roots change when the crate's MASM
// does, so a record built against another version reads as custom code. Every
// record was built against 0.18 when this was written: the registry took MASM
// projects only after the 0.18 bump (#149, #153), and #159 deleted the Rust
// packages.
//
// Read only: two SELECTs, on the D1 database named by `--database-id`, read
// with Wrangler's login, or on the local one with `--local`. Exits 0 whatever
// it finds, 1 when it can't read the database.
//
//   pnpm --filter ./apps/api-registry-cloudflare find-standard-records --database-id <id>

import {
  standardComponentProcedures,
  standardNotes,
} from "miden-source-code-verification-test-utils";
import { isAccountProcedure, type Manifest } from "miden-source-code-verification-utils/manifest";

import { d1TargetFrom, openD1, parseScriptArgs } from "./d1.ts";

// Each standard procedure root, with the components that hold it.
const componentsOf = new Map<string, string[]>();
for (const [name, roots] of Object.entries(standardComponentProcedures)) {
  for (const root of roots) {
    componentsOf.set(root, [...(componentsOf.get(root) ?? []), name]);
  }
}
const standardNoteOf = new Map(
  Object.entries(standardNotes).map(([name, { root }]) => [root.toLowerCase(), name]),
);

const accountProcedures = (manifest: Manifest) =>
  manifest.exports.flatMap((exported) =>
    // Only these are installed in an account (the verifier's
    // `verify_account_component`).
    "Procedure" in exported && isAccountProcedure(exported.Procedure)
      ? [exported.Procedure.digest.toLowerCase()]
      : [],
  );

type AccountRow = {
  network_id: string;
  code: string;
  name: string;
  commitment: string;
  source: string;
  // As D1 answers a JSON column: its text.
  manifest: string;
};
type NoteRow = { network_id: string; script: string; name: string; commitment: string };

const target = d1TargetFrom(
  parseScriptArgs({}).values,
  "find-standard-records --database-id <id> | --local",
);
const { d1, close } = await openD1(target);
try {
  const accounts = await d1
    .prepare(
      `SELECT a.network_id, a.code, p.name, p.commitment, c.source, p.manifest
         FROM verified_accounts_code a
         JOIN verified_account_components c ON c.verified_account_id = a.id
         JOIN packages p ON p.id = c.package_id
        ORDER BY a.network_id, a.code, p.name`,
    )
    .all<AccountRow>();
  const notes = await d1
    .prepare(
      `SELECT n.network_id, n.script, p.name, p.commitment
         FROM verified_notes_script n
         JOIN packages p ON p.id = n.package_id
        ORDER BY n.network_id, n.script`,
    )
    .all<NoteRow>();

  // Each verified account, with its packages and the standard components
  // their procedures belong to; null for a package with a custom procedure.
  const records = new Map<string, { packages: string[]; standard: Set<string> | null }>();
  for (const row of accounts.results) {
    const key = `${row.network_id} ${row.code}`;
    const record = records.get(key) ?? { packages: [], standard: new Set<string>() };
    records.set(key, record);
    record.packages.push(`${row.name} ${row.commitment} (${row.source})`);
    const procedures = accountProcedures(JSON.parse(row.manifest) as Manifest);
    if (record.standard === null) {
      continue;
    }
    if (procedures.length === 0 || procedures.some((root) => !componentsOf.has(root))) {
      record.standard = null;
      continue;
    }
    for (const root of procedures) {
      for (const name of componentsOf.get(root) ?? []) {
        record.standard.add(name);
      }
    }
  }
  const standardAccounts = [...records].filter(([, { standard }]) => standard !== null);
  const standardNoteRecords = notes.results.filter(({ script }) =>
    standardNoteOf.has(script.toLowerCase()),
  );

  console.log(
    `${records.size} verified accounts, ${standardAccounts.length} whose packages hold standard code only:`,
  );
  for (const [key, { packages, standard }] of standardAccounts) {
    console.log(`- ${key}: ${[...(standard ?? [])].join(", ")}`);
    for (const pkg of packages) {
      console.log(`    ${pkg}`);
    }
  }
  console.log(
    `${notes.results.length} verified notes, ${standardNoteRecords.length} of a standard note's script:`,
  );
  for (const { network_id, script, name, commitment } of standardNoteRecords) {
    console.log(
      `- ${network_id} ${script}: ${standardNoteOf.get(script.toLowerCase())}, by ${name} ${commitment}`,
    );
  }
} finally {
  await close();
}
