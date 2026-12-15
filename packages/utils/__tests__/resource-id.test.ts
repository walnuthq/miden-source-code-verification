import { bech32, bech32m, hex } from "@scure/base";
import { describe, expect, it } from "vitest";

import {
  addressNetwork,
  decodeAddress,
  encodeAddress,
  hasValidId,
  parseResourceId,
  RESOURCE_ID_PATTERN,
  resourceIdError,
} from "../src/resource-id.ts";

// Example from miden-protocol's `AccountId::to_bech32` docs.
const PROTOCOL_ACCOUNT_ID = "0x6d449e4034fadca075d1976fef7e38";
const PROTOCOL_ADDRESS = "mm1apk5f8jqxnadegr46xtklmm78qhdgkwc";

const ACCOUNT_ID = "0xdef0e93b672a39117a3af1520c6047";
const NOTE_ID = `0x${"ab".repeat(32)}`;

const accountIdBytes = (accountId: string) => hex.decode(accountId.slice(2));
const encodeBytes = (networkId: string, bytes: Uint8Array) =>
  bech32m.encodeFromBytes(networkId, bytes);
const accountAddress = (networkId: string, accountId: string) =>
  encodeBytes(networkId, Uint8Array.from([232, ...accountIdBytes(accountId)]));

describe("decodeAddress", () => {
  it("decodes miden-protocol's example address", () => {
    expect(decodeAddress(PROTOCOL_ADDRESS)).toEqual({
      networkId: "mm",
      accountId: PROTOCOL_ACCOUNT_ID,
    });
  });

  it("ignores routing parameters and surrounding whitespace", () => {
    expect(decodeAddress(`  ${PROTOCOL_ADDRESS}_qruqqypuyph `)).toEqual({
      networkId: "mm",
      accountId: PROTOCOL_ACCOUNT_ID,
    });
  });

  it("rejects a bad checksum", () => {
    const corrupted = `${PROTOCOL_ADDRESS.slice(0, -1)}q`;
    expect(decodeAddress(corrupted)).toBeNull();
  });

  it("rejects bech32 (only bech32m is valid)", () => {
    const bytes = Uint8Array.from([232, ...accountIdBytes(ACCOUNT_ID)]);
    expect(decodeAddress(bech32.encodeFromBytes("mtst", bytes))).toBeNull();
  });

  it("rejects other address types and lengths", () => {
    const id = accountIdBytes(ACCOUNT_ID);
    expect(decodeAddress(encodeBytes("mtst", Uint8Array.from([0, ...id])))).toBeNull();
    expect(decodeAddress(encodeBytes("mtst", Uint8Array.from([232, ...id.slice(1)])))).toBeNull();
  });

  it("rejects hex IDs and empty input", () => {
    expect(decodeAddress(ACCOUNT_ID)).toBeNull();
    expect(decodeAddress(NOTE_ID)).toBeNull();
    expect(decodeAddress("")).toBeNull();
  });
});

describe("encodeAddress", () => {
  it("encodes miden-protocol's example account ID", () => {
    expect(encodeAddress("mm", PROTOCOL_ACCOUNT_ID)).toBe(PROTOCOL_ADDRESS);
  });

  it("encodes a testnet account ID", () => {
    expect(encodeAddress("mtst", "0xad41ad8e6776a19173668f043fc081")).toBe(
      "mtst1azk5rtvwvam2rytnv68sg07qsy44y4ed",
    );
  });

  it("accepts uppercase hex", () => {
    expect(encodeAddress("mm", PROTOCOL_ACCOUNT_ID.toUpperCase().replace("0X", "0x"))).toBe(
      PROTOCOL_ADDRESS,
    );
  });

  it("round-trips with decodeAddress", () => {
    const address = encodeAddress("mdev", ACCOUNT_ID);
    expect(address && decodeAddress(address)).toEqual({
      networkId: "mdev",
      accountId: ACCOUNT_ID,
    });
  });

  it("returns null for anything but a hex account ID", () => {
    expect(encodeAddress("mtst", NOTE_ID)).toBeNull();
    expect(encodeAddress("mtst", PROTOCOL_ADDRESS)).toBeNull();
    expect(encodeAddress("mtst", "")).toBeNull();
  });
});

describe("addressNetwork", () => {
  it("returns the served network of an address on another network", () => {
    expect(addressNetwork(accountAddress("mdev", ACCOUNT_ID), "mtst")).toBe("mdev");
    expect(addressNetwork(PROTOCOL_ADDRESS, "mtst")).toBe("mm");
    expect(addressNetwork(accountAddress("mtst", ACCOUNT_ID), "mdev")).toBe("mtst");
  });

  it("returns null for the selected network, unserved networks and non-addresses", () => {
    expect(addressNetwork(accountAddress("mtst", ACCOUNT_ID), "mtst")).toBeNull();
    expect(addressNetwork(accountAddress("mxx", ACCOUNT_ID), "mtst")).toBeNull();
    expect(addressNetwork(ACCOUNT_ID, "mtst")).toBeNull();
    expect(addressNetwork("mdev1", "mtst")).toBeNull();
  });
});

describe("resourceIdError", () => {
  it("accepts empty values and valid IDs on the selected network", () => {
    expect(resourceIdError("", "mtst")).toBeNull();
    expect(resourceIdError("  ", "mtst")).toBeNull();
    expect(resourceIdError(ACCOUNT_ID, "mdev")).toBeNull();
    expect(resourceIdError(NOTE_ID, "mdev")).toBeNull();
    expect(resourceIdError(accountAddress("mtst", ACCOUNT_ID), "mtst")).toBeNull();
  });

  it("names the network of an address on a served network", () => {
    expect(resourceIdError(accountAddress("mdev", ACCOUNT_ID), "mtst")).toEqual({
      message: "This is a Devnet address.",
      isWrongNetwork: true,
    });
  });

  it("names Mainnet for a Mainnet address", () => {
    expect(resourceIdError(PROTOCOL_ADDRESS, "mtst")).toEqual({
      message: "This is a Mainnet address.",
      isWrongNetwork: true,
    });
  });

  it("gives the prefix of an address on an unserved network", () => {
    expect(resourceIdError(accountAddress("mxx", ACCOUNT_ID), "mtst")).toEqual({
      message: "This address is for another network (mxx).",
      isWrongNetwork: true,
    });
  });

  it("rejects malformed values", () => {
    for (const value of ["0x1234", "mtst1", "not an id"]) {
      expect(resourceIdError(value, "mtst")).toEqual({
        message: "Not a valid account ID, account address or note ID.",
        isWrongNetwork: false,
      });
    }
  });
});

describe("parseResourceId", () => {
  it("parses note IDs", () => {
    expect(parseResourceId(NOTE_ID)).toEqual({ kind: "note", noteId: NOTE_ID });
  });

  it("parses hex account IDs", () => {
    expect(parseResourceId(` ${ACCOUNT_ID} `)).toEqual({
      kind: "account",
      accountId: ACCOUNT_ID,
    });
  });

  it("resolves addresses to their hex account ID", () => {
    expect(parseResourceId(`${accountAddress("mtst", ACCOUNT_ID)}_qruqqypuyph`)).toEqual({
      kind: "account",
      accountId: ACCOUNT_ID,
    });
  });

  it("returns null for empty or malformed input", () => {
    expect(parseResourceId("")).toBeNull();
    expect(parseResourceId("garbage")).toBeNull();
    expect(parseResourceId(ACCOUNT_ID.slice(0, -1))).toBeNull();
  });
});

describe("hasValidId", () => {
  const account = (accountId: string) => hasValidId({ kind: "account", accountId });
  const note = (noteId: string) => hasValidId({ kind: "note", noteId });

  it("accepts every form of its kind's ID that miden-import reads", () => {
    const address = accountAddress("mtst", ACCOUNT_ID);
    const digits = ACCOUNT_ID.slice(2);
    for (const id of [ACCOUNT_ID, `0x${digits.toUpperCase()}`, `0X${digits}`]) {
      expect(account(id)).toBe(true);
    }
    expect(account(address)).toBe(true);
    expect(account(`${address}_qruqqypuyph`)).toBe(true);
    expect(note(NOTE_ID)).toBe(true);
    expect(note(`0x${NOTE_ID.slice(2).toUpperCase()}`)).toBe(true);
  });

  it("rejects the other kind's ID", () => {
    expect(account(NOTE_ID)).toBe(false);
    expect(note(ACCOUNT_ID)).toBe(false);
    expect(note(accountAddress("mtst", ACCOUNT_ID))).toBe(false);
  });

  it("rejects a note ID with an upper-case prefix, as miden-import does", () => {
    expect(note(NOTE_ID.replace("0x", "0X"))).toBe(false);
  });

  it("rejects malformed input and surrounding whitespace", () => {
    for (const id of ["", "garbage", ACCOUNT_ID.slice(2), ` ${ACCOUNT_ID}`, `${ACCOUNT_ID}\n`]) {
      expect(account(id)).toBe(false);
    }
    expect(note(`${NOTE_ID} `)).toBe(false);
  });
});

describe("RESOURCE_ID_PATTERN", () => {
  // How browsers compile an input's `pattern` attribute.
  const pattern = new RegExp(`^(?:${RESOURCE_ID_PATTERN})$`, "v");

  it("matches every kind of Resource ID", () => {
    const address = accountAddress("mtst", ACCOUNT_ID);
    for (const value of [ACCOUNT_ID, NOTE_ID, address, `${address}_qruqqypuyph`]) {
      expect(pattern.test(value)).toBe(true);
    }
  });

  it("rejects malformed input", () => {
    for (const value of ["garbage", ACCOUNT_ID.slice(0, -1), "mtst1", "0x"]) {
      expect(pattern.test(value)).toBe(false);
    }
  });
});
