// A compiled package's manifest as api-compile returns it and the registry
// stores and serves it: the JSON that api-compile's `miden-package-metadata`
// crate prints. Each type below mirrors the Rust type of the same name, from
// the crate versions that crate locks: `miden-mast-package`,
// `miden-assembly-syntax`, `miden-field` (0.36.5) and `midenc-hir-type`
// (0.18.0), so a bump of those needs this file re-checked. Those types no
// longer derive `serde`, so the crate's `main.rs` writes the JSON by hand, in
// the shape their derives used to produce: Rust enums are externally tagged
// unless noted, a unit variant being its name and any other
// `{ Variant: payload }`. An `Option` is `null` when absent, as none of these
// skip it.

// `miden-mast-package` `TargetType`, by its canonical name (`as_str`): the
// kind of a package. A value rather than only a type so the registry can build
// its `package_type` database enum from the same list.
export const TARGET_TYPES = [
  "library",
  "executable",
  "kernel",
  "account-component",
  "note",
  "transaction-script",
] as const;

export type TargetType = (typeof TARGET_TYPES)[number];

// `miden-field` `Felt`: its canonical `u64`. Values above 2^53 lose precision
// once parsed into a JavaScript number.
export type Felt = number;

// `miden-field` `Word`: its 32 bytes, `0x`-prefixed hex.
export type Word = `0x${string}`;

// ─── midenc-hir-type ────────────────────────────────────────────────────────

// `CallConv`, the conventions predating `Extern` by discriminant, as
// `serde_repr` wrote them: `0` = `Fast`, `1` = `C`, `2` = `Wasm`,
// `3` = `ComponentModel`. `Extern` is a convention a language frontend defines,
// by name, so it is tagged instead.
export type CallConv = 0 | 1 | 2 | 3 | { Extern: string };

export type AddressSpace = "Byte" | "Element";

export type TypeRepr = "Default" | { Align: number } | { Packed: number } | "Transparent";

export type PointerType = { addrspace: AddressSpace; pointee: Type };

export type StructField = {
  name: string | null;
  index: number;
  align: number;
  offset: number;
  ty: Type;
};

export type StructType = {
  name: string | null;
  repr: TypeRepr;
  size: number;
  fields: StructField[];
};

export type Variant = {
  name: string;
  discriminant_value: number | null;
  value: Type | null;
};

export type EnumType = {
  name: string;
  discriminant: Type;
  variants: Variant[];
  offsets: number[];
  size: number;
  align: number;
};

export type ArrayType = { ty: Type; len: number };

export type FunctionType = { abi: CallConv; params: Type[]; results: Type[] };

// A recursive struct or enum is written out in full where it is first reached,
// and as `{ Rec: name }` wherever it recurs inside its own definition; a `Rec`
// therefore always refers to an enclosing `Struct` or `Enum` of that name.
// `Rec` is not a Rust variant but how `miden-package-metadata` breaks the cycle.
export type Type =
  | "Unknown"
  | "Never"
  | "Variadic"
  | "I1"
  | "I8"
  | "U8"
  | "I16"
  | "U16"
  | "I32"
  | "U32"
  | "I64"
  | "U64"
  | "I128"
  | "U128"
  | "U256"
  | "F64"
  | "Felt"
  | { Ptr: PointerType }
  | { Struct: StructType }
  | { Enum: EnumType }
  | { Array: ArrayType }
  | { List: Type }
  | { Function: FunctionType }
  | { Rec: string | null };

// ─── miden-assembly-syntax ──────────────────────────────────────────────────

// `IntValue`, untagged: a `u8`, `u16`, `u32` or `Felt`, all plain numbers.
export type IntValue = number;

// `WordValue`, transparent over `[Felt; 4]`.
export type WordValue = [Felt, Felt, Felt, Felt];

export type HashKind = "Word" | "Event";

// A `Span<T>` serializes as its `T`, so the spans here leave no trace.
export type ConstantValue =
  | { Int: IntValue }
  | { String: string }
  | { Word: WordValue }
  | { Hash: [HashKind, string] };

// `MetaExpr` tags its variants in lowercase (`rename_all = "lowercase"`).
export type MetaExpr =
  | { ident: string }
  | { int: IntValue }
  | { word: WordValue }
  | { string: string };

export type MetaList = { name: string; items: MetaExpr[] };

export type MetaKeyValue = { name: string; items: Record<string, MetaExpr> };

export type Attribute = { Marker: string } | { List: MetaList } | { KeyValue: MetaKeyValue };

export type AttributeSet = { attrs: Attribute[] };

// ─── miden-mast-package ─────────────────────────────────────────────────────

export type ProcedureExport = {
  path: string;
  node: number | null;
  source_node: number | null;
  digest: Word;
  signature: FunctionType | null;
  attributes: AttributeSet;
};

export type ConstantExport = { path: string; value: ConstantValue };

export type TypeExport = { path: string; ty: Type };

export type PackageExport =
  | { Procedure: ProcedureExport }
  | { Constant: ConstantExport }
  | { Type: TypeExport };

export type Dependency = {
  name: string;
  kind: TargetType;
  version: string;
  digest: Word;
};

// What tells an account procedure and a script's entry procedure among a
// package's exports: the attribute its source marks it with, which is the
// protocol's own rule (`AccountComponentCode::exports`,
// `NoteScript::from_package`, `TransactionScript::from_package`).
const ACCOUNT_PROCEDURE_ATTRIBUTES = ["account_procedure", "auth_script"];
const ENTRY_PROCEDURE_ATTRIBUTES = ["note_script", "transaction_script"];

// What the checks below read of a `ProcedureExport`. `attributes` is optional
// for a manifest stored before they were printed.
type MarkedProcedure = Pick<ProcedureExport, "signature"> & { attributes?: AttributeSet };

const attributeName = (attribute: Attribute) =>
  "Marker" in attribute
    ? attribute.Marker
    : "List" in attribute
      ? attribute.List.name
      : attribute.KeyValue.name;

const hasAttribute = ({ attributes }: MarkedProcedure, names: string[]) =>
  attributes?.attrs.some((attribute) => names.includes(attributeName(attribute))) ?? false;

// Whether an account built from the package has the procedure: it is marked
// `@account_procedure` or `@auth_script`. Not whether it has a signature: one
// the source declares without (`pub proc receive`) is exported with `null`,
// and is an account procedure all the same. Only in a manifest without
// attributes does the ComponentModel calling convention (abi 3) stand in for
// them: the assembler gives it to a signed script entry too, so it can't be
// read next to them.
export const isAccountProcedure = (procedure: MarkedProcedure) =>
  procedure.attributes
    ? hasAttribute(procedure, ACCOUNT_PROCEDURE_ATTRIBUTES)
    : procedure.signature?.abi === 3;

// Whether the procedure is one the package is for: an account procedure, or a
// note or transaction script's entry procedure (`@note_script`,
// `@transaction_script`). The rest of its exports are helpers.
export const isInterfaceProcedure = (procedure: MarkedProcedure) =>
  isAccountProcedure(procedure) || hasAttribute(procedure, ENTRY_PROCEDURE_ATTRIBUTES);

// Not the whole `PackageManifest`: `miden-package-metadata` prints only its
// exports and dependencies.
export type Manifest = {
  exports: PackageExport[];
  dependencies: Dependency[];
};

// Whether each procedure a package exports is read-only, by export path: what
// `miden-package-metadata` prints next to the manifest, read from the MAST
// (`read_only.rs`), since the toolchain doesn't record it. `true` when nothing
// the procedure can reach changes state (account storage, vault, nonce or code,
// output notes...), `false` when something can, `null` when it can't be told
// (a dynamic call, a direct syscall, or a procedure from a package other than
// the core, protocol and standards libraries).
export type ReadOnlyProcedures = Record<string, boolean | null>;

// Whether each procedure a package exports can make a foreign procedure
// invocation (FPI), by export path: what `miden-package-metadata` prints as
// `callsForeign`, for every package kind, read from the MAST
// (`foreign_calls.rs`). `true` when `miden::protocol::tx::execute_foreign_procedure`
// is reachable, `false` when it isn't and everything reachable could be
// followed, `null` when it wasn't found but something couldn't be followed (a
// dynamic call, a procedure from a package other than the core, protocol and
// standards libraries, or an export whose root isn't in the package's forest). Which
// account or procedure is called isn't recoverable. Act on `true` only, and
// treat an absent key (an older api-compile) as `null`.
export type ForeignCallingProcedures = Record<string, boolean | null>;

// One parameter of an exported procedure: its name and type as the MASM
// source spells them (`amount`, `felt`, `word`, `AccountId`).
export type ProcedureParameter = { name: string; type: string };

// Each exported procedure's parameters, in order, by export path: what
// `miden-package-metadata` prints as `parameters`, for every package kind, from
// the project's source (`source_parameters.rs`). The manifest's signature has
// the parameters' types but not their names. An export is listed only when its
// procedure was found with as many named parameters as its signature, so the
// two pair by index. No names is one case however it happens: an absent export,
// or an absent key (a source that couldn't be read). Fall back to the
// signature's types.
export type ProcedureParameters = Record<string, ProcedureParameter[]>;

// The account procedures a note or transaction script calls: the digests (hex)
// of the procedures it `call`s on the account it runs against, sorted and
// deduplicated, which that account's code must have. `miden-package-metadata`
// prints them as `accountProcedures` for those two kinds only, read from the
// MAST (`account_procedures.rs`). `null` when they can't be told: a dynamic
// call (`dynexec`, `dyncall`) is reachable, or an entry procedure's body isn't
// in the package. Treat `null` and an absent key (an older api-compile,
// another kind of package) alike: no constraint.
export type AccountProcedures = string[] | null;

// The paths of the procedures a manifest exports, e.g.
// `::counter_contract::increment_count`.
export const procedureExportPaths = (manifest: Manifest) =>
  manifest.exports.flatMap((packageExport) =>
    "Procedure" in packageExport ? [packageExport.Procedure.path] : [],
  );
