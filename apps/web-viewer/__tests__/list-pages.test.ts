import { describe, expect, it } from "vitest";

import { listPageLink, searchOnNetwork } from "@/lib/list-pages";

const params = (search: string) => new URLSearchParams(search);

describe("listPageLink", () => {
  it("moves one list, and leaves the network and the other list alone", () => {
    expect(listPageLink(params("network=mdev&notes=n"), "account", "a&b=/+")).toEqual({
      search: "network=mdev&notes=n&accounts=a%26b%3D%2F%2B",
      hash: "verified-accounts",
    });
  });

  it("goes back to the first page without a cursor", () => {
    expect(listPageLink(params("accounts=a&notes=n"), "note", null)).toEqual({
      search: "accounts=a",
      hash: "verified-notes",
    });
  });
});

describe("searchOnNetwork", () => {
  it("drops both cursors, which belong to the network left", () => {
    expect(searchOnNetwork(params("accounts=a&notes=n"), "mdev").toString()).toBe("network=mdev");
    expect(searchOnNetwork(params("network=mdev&notes=n"), "mtst").toString()).toBe("");
  });
});
