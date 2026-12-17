import { DEFAULT_NETWORK, type NetworkId } from "miden-source-code-verification-utils/networks";

// The home page's two lists, each paged by a query param of its own that holds
// the cursor of the page shown, and headed by an element with its id, which the
// links between pages point at.
export const LISTS = {
  account: { cursorParam: "accounts", headingId: "verified-accounts" },
  note: { cursorParam: "notes", headingId: "verified-notes" },
} as const;

export type ListKind = keyof typeof LISTS;

// The link to the page of a list that starts at `cursor`, or to its first page
// with null. The other list stays where it is.
export function listPageLink(params: URLSearchParams, kind: ListKind, cursor: string | null) {
  const { cursorParam, headingId } = LISTS[kind];
  const next = new URLSearchParams(params);
  if (cursor === null) {
    next.delete(cursorParam);
  } else {
    next.set(cursorParam, cursor);
  }
  return { search: next.toString(), hash: headingId };
}

// The query params once the network is switched to `networkId`: a cursor is a
// place in one network's list, so neither is kept.
export function searchOnNetwork(params: URLSearchParams, networkId: NetworkId) {
  const next = new URLSearchParams(params);
  for (const { cursorParam } of Object.values(LISTS)) {
    next.delete(cursorParam);
  }
  if (networkId === DEFAULT_NETWORK) {
    next.delete("network");
  } else {
    next.set("network", networkId);
  }
  return next;
}
