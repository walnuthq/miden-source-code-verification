# A package is identified by its dependency commitment

**Accepted** (2026-10-07, migration `20261007104015_rename_digest_to_commitment`).

A package's commitment, everywhere in this repository (api-compile's answers, the registry's `packages.commitment`, the `.masp` file's key in the store, the download route), is `Package::dependency_commitment()`. It covers the package's code (its exported interface and MAST forest), name, version, kind, manifest and account component metadata. It is also the `digest` a dependent package records for it in its own manifest.

The two other values the package type offers were tried or considered:

- **`commitment()`** also covers the source provenance section. For packages `cargo-miden` built, that section hashed the compiled `.wasm` under its absolute path, with crate hashes that depend on the host: the same project gave another value on arm64 than on amd64, and in another target directory on the same machine (filed as 0xMiden/compiler#1505). A registry keyed on it would have held a different package per build machine.
- **`mast_forest_commitment()`** covers the code alone. Two packages with the same code and another name, version or manifest would be one package.

## Consequences

- Anyone who builds the same project gets the same commitment, which is what lets a reader check a verified package against their own build.
- The stored `.masp` bytes are not part of the promise: compare a download with a local build by commitment, not by checksum. For a MASM package the bytes do match today, since its debug info names each source by its path in the project.
- A dev and a release assembly of a MASM project have the same commitment ([0009](0009-projects-are-masm-projects.md)).
