import { parseNetwork } from "miden-source-code-verification-utils/networks";

import { networkSearch } from "@/lib/use-network";

// The page of the verified record keyed on `root`.
export const rootPath = (networkId: string, kind: "account" | "note", root: string) =>
  kind === "account"
    ? `/${networkId}/verified-accounts/code/${root}`
    : `/${networkId}/verified-notes/script/${root}`;

// A package's page. A package is the same on every network: the query only keeps
// the one selected.
export const packagePath = (networkId: string, commitment: string) =>
  `/packages/${commitment}${networkSearch(parseNetwork(networkId))}`;
