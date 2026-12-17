import type { PackageUse } from "miden-source-code-verification-utils/api-registry";
import { data } from "react-router";

import { getPackageUse } from "@/lib/api-registry.server";
import { parseRoot } from "@/lib/roots";

// The package a page is for, and where it is used. Throws a 404 for a value that
// isn't a commitment, without a lookup, and for one no package has.
export async function loadPackagePage({
  commitment: value,
  visitorAddress,
}: {
  commitment: string;
  visitorAddress: string | null;
}): Promise<PackageUse> {
  const commitment = parseRoot(value);
  const packageUse = commitment && (await getPackageUse(commitment, visitorAddress));
  if (!packageUse) {
    throw data(null, { status: 404 });
  }
  return packageUse;
}
