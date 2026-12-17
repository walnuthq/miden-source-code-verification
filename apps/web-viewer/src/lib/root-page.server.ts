import type { Package } from "miden-source-code-verification-utils/api-registry";
import { getNetworkName } from "miden-source-code-verification-utils/networks";
import { data } from "react-router";

import { getVerifiedAccountByCode, getVerifiedNoteByScript } from "@/lib/api-registry.server";
import { loadPackageSources } from "@/lib/package-sources.server";
import { parseRoot } from "@/lib/roots";
import type { PackageSources } from "@/lib/source-files";

// What the page of a verified record shows when it is looked up by its root: no
// verification status, as an account's takes the procedures that only the
// import by ID reads on chain.
export type RootPage = {
  networkName: string;
  root: string;
  packages: PackageSources[];
};

type Component = { package: Package; createdAt: string; source: string };

// Throws a 404 for a network the registry doesn't serve, for a value that isn't
// a root, both without a lookup, and for a root it has no verified record of.
export async function loadRootPage({
  networkId,
  kind,
  root: value,
}: {
  networkId: string;
  kind: "account" | "note";
  root: string;
}): Promise<RootPage> {
  const networkName = getNetworkName(networkId);
  const root = parseRoot(value);
  if (!networkName || !root) {
    throw data(null, { status: 404 });
  }
  const components = await (kind === "account"
    ? accountComponents(networkId, root)
    : noteComponents(networkId, root));
  if (!components) {
    throw data(null, { status: 404 });
  }
  return {
    networkName,
    root,
    packages: await Promise.all(
      components.map((component) => loadPackageSources(component.package, component)),
    ),
  };
}

const accountComponents = async (networkId: string, code: string): Promise<Component[] | null> =>
  (await getVerifiedAccountByCode(networkId, code))?.verifiedAccountComponents ?? null;

const noteComponents = async (networkId: string, script: string): Promise<Component[] | null> => {
  const note = await getVerifiedNoteByScript(networkId, script);
  return note && [note];
};
