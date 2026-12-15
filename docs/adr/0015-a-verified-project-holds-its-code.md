# A verified project holds the code of every procedure it invokes

**Accepted** (2026-12-15).

A verified record says that a resource's code is made of a package, and the web-viewer shows the package's project as the source of that code. So the project has to hold that code. MASM can also invoke a procedure by its MAST root, which names code without defining it. `POST /verify` answers `verified: true` only when every procedure body reachable from the package's exported procedures is in the project (its own code or a source path dependency's) or in one of the four packages built into `miden-assemble`. A package that matches without it is a `400` that names the roots. One that doesn't match is still `verified: false`.

The check is in `miden-assemble`, which lists such roots as `unresolved` beside a package that built, because only the assembler's registry holds the packages of the project's path dependencies. It walks the MAST through them. A built-in package is recognised by its commitment, since a project can give its own dependency any name, and isn't walked. A syscall's callee is walked like any other, since a project can bring its own kernel. A compiled package (`.masp`) named as a path dependency is refused: it has no source to show.

## Considered options

- **Refuse every external node.** Rejected: a path dependency links dynamically by default, so a note that calls its account's component holds one, and so does a component that re-exports a standard procedure.
- **Check in `miden-verifier`**, which compares the digests. Rejected: it reads one package, and can't tell a root that a path dependency defines from one that nothing does.
- **Fail the build.** Rejected: such a project is valid MASM, and `POST /compile` makes no claim about a resource.
- **Verify, and show a warning.** Rejected: a record is read as "this is the source", by API clients too, and a note has one record per root.

## Consequences

- A project that calls another team's account by root needs that account's project as a path dependency to verify.
- A callee chosen at run time (`dynexec`, `dyncall`, a foreign procedure invocation) is not covered: it is no part of the caller's MAST, and the procedure's own digest comes from its own source.
- `unresolved` is internal to api-compile: neither route answers it. `POST /verify` fails with a `500` when the tool doesn't print it, so an out-of-date `miden-assemble` verifies nothing.
- Records made before this rule are not removed. `pnpm --filter ./apps/api-registry find-unresolved-records` lists the ones whose project doesn't hold its code, for review.
