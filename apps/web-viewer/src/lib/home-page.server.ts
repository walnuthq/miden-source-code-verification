import { type NetworkId, parseNetwork } from "miden-source-code-verification-utils/networks";

import { listVerifiedAccounts, listVerifiedNotes } from "@/lib/api-registry.server";
import { LISTS, type ListKind } from "@/lib/list-pages";

// What the home page shows under the ID form: a page of each list, for the
// network and the cursors in its URL. The lists are promises, which never
// reject, so that the page is sent without waiting for the registry.
export function loadHomePage({ url, visitorAddress }: { url: URL; visitorAddress: string | null }) {
  const networkId: NetworkId = parseNetwork(url.searchParams.get("network"));
  const cursorOf = (kind: ListKind) => url.searchParams.get(LISTS[kind].cursorParam) || null;
  const cursors = { account: cursorOf("account"), note: cursorOf("note") };
  return {
    networkId,
    cursors,
    accounts: listVerifiedAccounts({ networkId, cursor: cursors.account, visitorAddress }),
    notes: listVerifiedNotes({ networkId, cursor: cursors.note, visitorAddress }),
  };
}
