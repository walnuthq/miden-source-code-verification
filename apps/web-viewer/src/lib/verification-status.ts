import type { StandardAccountComponent } from "miden-source-code-verification-utils/api-compile";
import { isAccountProcedure } from "miden-source-code-verification-utils/manifest";

import type { PackageManifest } from "@/lib/api-registry.server";

// How many of an account's procedures are accounted for by a known component.
export type VerificationStatus = { verified: number; total: number };

// An account's procedures, counted as verified when a standard component or a
// verified package accounts for them. Digests are compared as a set, so a
// procedure claimed by more than one component still counts once and the count
// never exceeds the total. Of a package's exports only its account procedures
// are installed in an account (`isAccountProcedure`, the rule the verifier's
// `verify_account_component` applies).
export function getVerificationStatus({
  procedures,
  standardAccountComponents,
  manifests,
}: {
  procedures: string[];
  standardAccountComponents: StandardAccountComponent[];
  manifests: PackageManifest[];
}): VerificationStatus {
  const known = new Set(
    [
      ...standardAccountComponents.flatMap((component) => component.procedures),
      ...manifests.flatMap(({ exports }) =>
        exports.flatMap(({ Procedure }) =>
          Procedure && isAccountProcedure(Procedure) ? [Procedure.digest] : [],
        ),
      ),
    ].map((digest) => digest.toLowerCase()),
  );
  const accountProcedures = new Set(procedures.map((digest) => digest.toLowerCase()));
  const verified = [...accountProcedures].filter((digest) => known.has(digest)).length;
  return { verified, total: accountProcedures.size };
}
