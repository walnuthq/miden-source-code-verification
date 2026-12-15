# Projects are MASM projects; Rust projects are refused

**Accepted** (2026-11-24 and 11-25), done on 2026-11-27 (#149 to #161).

Miden is phasing out its Rust compiler (`cargo-miden`, `midenc`): accounts, notes and transaction scripts are written in MASM again, as `miden-project.toml` projects that `miden-assembly` builds into packages. This repository builds, stores and shows MASM projects only. The decisions taken with the Miden Playground's team, which made the same move:

- **The assembler is a fourth helper tool.** `miden-assemble` is a Rust program like the other three, since the assembler is a Rust library. It links the core library, the protocol library, the transaction kernel and the standards library, and a project resolves its dependencies against those and its own path dependencies.
- **One package, with debug info.** A dev and a release assembly have the same procedure roots and the same commitment ([0010](0010-a-package-is-identified-by-its-dependency-commitment.md)), so the dev package is the one that verifies and the one to debug with. `POST /compile-debug`, the debug commitment and the `.debug.masp` route are gone.
- **No storage schemas.** A MASM package has no storage schema and no note storage schema. api-compile returns neither and the registry's `schemas` column was dropped.
- **Parameter names come from the source.** The manifest has a signature's types only, so `miden-package-metadata` reads the names from the project's MASM ([0013](0013-procedure-analyses-are-read-from-the-package.md)).
- **Rust-built records were deleted**, on every network, Mainnet included, when cargo left api-compile. There is no column telling a Rust package from a MASM one. The debug-build columns went with them.
- **A Rust project is refused with a message for its sender.** A project with a `Cargo.toml` at its entrypoint answers `400`, from api-compile and the registry alike, with the `RUST_PROJECT_ERROR` string in `packages/utils/src/project.ts`. It names `miden verify` 0.8.0, the first release of the CLI that uploads MASM projects: earlier ones upload Rust projects and print the answer as is.

## What the spike established

Run on 2026-11-24 with `miden-assembly` 0.36.4, and still what the design rests on:

- An assembly takes 15 to 18 ms and gives the same package whatever directory it runs in.
- The assembler reads the project from disk, so the server writes it to a temporary directory first.
- Diagnostics are miette reports whose labels can be walked in code, which is where `diagnostics` gets a file, line, column and label. Their paths are absolute: the project directory is cut off. One error per build is the norm, since later phases don't run after a failed one.
- Warnings print as one summary line unless they are turned into errors.
- The `readOnly`, `callsForeign` and `accountProcedures` analyses read the MAST, so they needed no change for MASM packages.
- A dependency's version in a manifest names the package, not the crate that ships it: `miden-protocol` 0.18.0 shipped packages versioned 0.17.2. `"*"` resolves.
- A helper tool reads the package format of its own VM version only (`unsupported debug_info version: 4, expected 3`), which is why the debug builds of Rust packages stopped before the rest.

## What api-compile answers

`CompileResponse` and `VerifyResponse` in `packages/utils/src/api-compile.ts` are the definition, and the README's "Compiling" section describes them. What was decided about their shape:

- `masp` is the dev package. There is no second build: `debug`, `masm` and `warmLockfile` in a request are accepted and ignored, so clients written for Rust projects keep working.
- `files` is the project as sent. There is no lockfile to add.
- The assembler's report comes twice: `diagnostics`, structured, on both outcomes, a list of `{ severity, message, file?, line?, column?, length?, label?, help? }` where `file` is relative to the project root and `line` and `column` start at 1; and `stderr`, as the assembler renders it, for clients that show text ([0001](0001-a-failed-build-is-a-200.md)). `stdout` is empty.
- `builtWith` names the versions the assembler was built with. It replaces `cargoMidenVersion`.
- `GET /lockfile` is gone.

## Considered Options

- **Keep building Rust projects beside MASM ones.** Done for the rollout only: both paths lived in api-compile until the Playground had switched, then cargo was removed, and with it a 3.3 GB image, a 50 s cold start and the build isolation of [0006](0006-build-isolation.md).
- **Keep the Rust-built records, marked as such.** Rejected: nothing could rebuild or read them once the tools moved on, and the registry would have served records it could no longer check.
