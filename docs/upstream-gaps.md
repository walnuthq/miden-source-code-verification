# Upstream Miden gaps this repository works around

Workarounds the helper crates (`apps/api-compile/crates`) carry because of their Miden dependencies, each with what to ask upstream. None of these is filed.

The causes were read from the 0.17 client and 0.35 VM crate sources on 2026-11-11. On 2026-12-15, with the crates on `miden-client` 0.19.1 and the VM crates on 0.36.7, each workaround below was still in the code, but the upstream causes were not read again: check a finding against the current release, and search for a duplicate, before filing it.

## `miden-client`

| Finding                                                                                  | Our workaround                                                                                             | Ask                                                                                 |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A missing or private note is reported by message string only (`NoteImportError(String)`) | `miden-import` and `miden-verifier` match two literal messages to tell "never" (exit 2) from "retry"       | Typed variants, as accounts have                                                    |
| Reading one public account or note needs a full client with a store                      | A SQLite store per network on the server, and the two failure modes below                                  | A documented read-only fetch by id with no store                                    |
| A store used against a second network is rejected by the node, without saying why        | One store directory per network (`network_dir`)                                                            | Record the network in the store and fail the build of the client with a typed error |
| A store from an older schema is refused, with no migration                               | A fresh cache directory on the host (`docs/claude/local-development.md`)                                   | Migrate, or say the store must be recreated                                         |
| No `NetworkId` to `Endpoint` mapping, and no public `mlcl` constant                      | The same string match in `miden-import` and `miden-verifier`                                               | `Endpoint::try_from(&NetworkId)` and a constructor for the local network            |
| Waiting for a transaction or a note exists only behind the `testing` feature             | Polling loops in `generate-fixtures`                                                                       | Public methods that take a timeout                                                  |
| A request can't carry both a custom script and own output notes                          | Fixture accounts carry the standard wallet and pay their fee through a note, which shaped what they deploy | Compose the two, or a way to pay the fee that doesn't take the script slot          |
| The signature types (`FunctionType`, `Type`) aren't re-exported                          | `miden-package-metadata` pins `miden-assembly-syntax` to the version the client resolves                   | Re-export `ast::types` beside the package types                                     |
| `InputNoteRecord` converts to `Note` through `TryInto`, not `TryFrom`                    | An awkward call in `generate-fixtures`                                                                     | Implement `TryFrom`                                                                 |

## `miden-standards` and `miden-protocol`

| Finding                                                                                                 | Our workaround                                                                                          | Ask                                                                           |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Standard component detection doesn't say which procedures it claimed, and knows 14 of the 34 components | Our own list, `crates/standard-components` ([ADR 0008](adr/0008-standard-code-is-never-verified.md))    | A public call returning each detected component with its roots, for every one |
| Component variants have no stable identifier, only display names                                        | A name per variant in that list; the names are stored and shown, so they are part of our API            | A stable `as_str()`                                                           |
| `AccountInterface::new` panics on an account it considers malformed                                     | `miden-verifier` avoids the constructor                                                                 | A fallible constructor                                                        |
| The attribute names that mark account procedures and note scripts are private                           | The strings repeated in `miden-verifier`, `miden-package-metadata` and `packages/utils/src/manifest.ts` | Export them, or a call on `Package` returning the roots it would install      |
| Protocol procedures don't say whether they change state                                                 | Two hand-kept lists of procedure names in `read_only.rs`, with tests that fail on a protocol bump       | An attribute in the protocol library's manifest, or a published table         |

## VM crates

| Finding                                                                       | Our workaround                                                                                      | Ask                                                 |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| The manifest types no longer derive `serde` (since `miden-mast-package` 0.35) | The JSON written by hand in `miden-package-metadata`, mirrored in `packages/utils/src/manifest.ts`  | Bring them back under the `serde` feature           |
| A serialized package or account is readable by one format version only        | Fixtures regenerated on each format change; a stored `.masp` an older toolchain built can't be read | Read the previous version too, and state the policy |

## Faucet

| Finding                                                                                         | Our workaround                                                                             | Ask                          |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------- |
| `miden-faucet-lib` pins its own `miden-client`                                                  | `generate-fixtures` calls the two HTTP endpoints and solves the proof of work by hand      | A types-only client crate    |
| `/get_tokens` answers a note id before the note is on chain, with no way to ask how it is going | Polling with our own timeout, unable to tell a slow funding service from a stalled network | A status endpoint for a mint |

## Suggested order

The standard component findings first, since they shape what counts as verified; then the hand-written manifest JSON and the read-only lists, the most code kept in place of an upstream API; then the package format policy, which needs a decision upstream; then the error-reporting ones, which are cheap to fix.
