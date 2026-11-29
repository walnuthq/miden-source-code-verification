import { describe, expect, it } from "vitest";

import {
  type Attribute,
  type CallConv,
  isAccountProcedure,
  isInterfaceProcedure,
  type Manifest,
  procedureExportPaths,
} from "../src/manifest.ts";

const procedure = (path: string) => ({
  Procedure: {
    path,
    node: 0,
    source_node: null,
    digest: "0x00",
    signature: null,
    attributes: { attrs: [] },
  },
});

describe("procedureExportPaths", () => {
  it("lists the paths of exported procedures only", () => {
    const manifest = {
      exports: [
        procedure("miden:counter/counter@0.1.0#get-count"),
        { Constant: { path: "miden:counter/counter@0.1.0#KEY", value: 1 } },
        procedure("miden:counter/counter@0.1.0#increment-count"),
      ],
      dependencies: [],
    } as unknown as Manifest;
    expect(procedureExportPaths(manifest)).toEqual([
      "miden:counter/counter@0.1.0#get-count",
      "miden:counter/counter@0.1.0#increment-count",
    ]);
  });

  it("is empty for a manifest with no exports", () => {
    expect(procedureExportPaths({ exports: [], dependencies: [] })).toEqual([]);
  });
});

// An export marked with `attributes`, with a signature of the calling
// convention `abi`, or none.
const marked = (attributes: Attribute[], abi?: CallConv) => ({
  signature: abi === undefined ? null : { abi, params: [], results: [] },
  attributes: { attrs: attributes },
});

describe("isAccountProcedure", () => {
  it("goes by the attribute, whatever the signature", () => {
    expect(isAccountProcedure(marked([{ Marker: "account_procedure" }], 3))).toBe(true);
    // `pub proc receive`: no signature in the source, none in the manifest.
    expect(isAccountProcedure(marked([{ Marker: "account_procedure" }]))).toBe(true);
    expect(isAccountProcedure(marked([{ Marker: "auth_script" }]))).toBe(true);
  });

  it("isn't an export without the attribute", () => {
    // A helper with a signature is exported with the Fast convention (0).
    expect(isAccountProcedure(marked([], 0))).toBe(false);
    expect(isAccountProcedure(marked([]))).toBe(false);
    expect(isAccountProcedure(marked([{ Marker: "note_script" }]))).toBe(false);
    // A signed script entry gets the ComponentModel convention (3) too.
    expect(isAccountProcedure(marked([{ Marker: "note_script" }], 3))).toBe(false);
    expect(isAccountProcedure(marked([], 3))).toBe(false);
    expect(isAccountProcedure(marked([{ List: { name: "locals", items: [] } }]))).toBe(false);
  });

  it("falls back on the calling convention for a manifest without attributes", () => {
    const signature = (abi: CallConv) => ({ abi, params: [], results: [] });
    expect(isAccountProcedure({ signature: signature(3) })).toBe(true);
    expect(isAccountProcedure({ signature: signature(0) })).toBe(false);
    expect(isAccountProcedure({ signature: null })).toBe(false);
  });
});

describe("isInterfaceProcedure", () => {
  it("is an account procedure or a script's entry procedure", () => {
    expect(isInterfaceProcedure(marked([{ Marker: "account_procedure" }]))).toBe(true);
    expect(isInterfaceProcedure(marked([{ Marker: "note_script" }]))).toBe(true);
    expect(isInterfaceProcedure(marked([{ Marker: "transaction_script" }]))).toBe(true);
    expect(isInterfaceProcedure(marked([], 0))).toBe(false);
    expect(isInterfaceProcedure(marked([]))).toBe(false);
  });
});
