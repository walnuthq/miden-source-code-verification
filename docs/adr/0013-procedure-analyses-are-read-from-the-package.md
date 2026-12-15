# What a procedure does is read from the package, and "can't tell" is an answer

**Accepted** (read-only procedures 2026-11-04, #84; account procedures 2026-11-13, #140; foreign calls 2026-11-16, #142; parameter names 2026-11-17, #143, read from the package then and from the MASM source since [0009](0009-projects-are-masm-projects.md)).

`miden-package-metadata` reports four things about a package that its manifest doesn't record: whether each export is read-only (`readOnly`), whether it can make a foreign call (`callsForeign`), which account procedures a note or transaction script calls (`accountProcedures`), and the names of each export's parameters (`parameters`). The README's "Read-only procedures" and "Account procedures" sections describe each value. The rules they share:

- **They are read from the compiled package**, by walking each export's MAST through the core, protocol and standards libraries. Only the package says what the code reaches. Parameter names are the exception: the manifest has the types only, so they are read from the project's MASM source, parsed as the assembler parses it.
- **`null` means it can't be told**, and it is a normal answer: a dynamic call is reachable, or a procedure of some other library can't be followed. A consumer acts on a definite value only, and reads an absent key (an older api-compile) as `null`. For foreign calls `true` wins over `null`: one reachable foreign call is enough.
- **An analysis never fails a build.** A source the tool can't parse leaves `parameters` out. An export is listed there only when its procedure names as many parameters as its signature has, so the two lists pair by index.
- **A protocol bump must break a test, not an answer.** `read_only.rs` classifies every protocol procedure by name, and its tests fail when a release adds or removes one. `foreign_calls.rs` panics when the protocol library no longer exports `tx::execute_foreign_procedure`.
- **The registry stores only what the web-viewer reads**: `readOnly` and `parameters`. `callsForeign` and `accountProcedures` serve the Playground, which gets them from `POST /compile`. A stored value isn't recomputed when its analysis changes: that takes a backfill (`docs/claude/registry-backfill.md`).

## Considered Options

- **Tell a script's account procedures from its package dependencies.** Rejected: a dependency isn't a call, and an account can have the procedures without the Playground knowing the package.
- **Answer foreign calls from the read-only walk.** Rejected: that walk stops at the first state-changing procedure, so it can't also say whether a foreign call is reachable. A foreign call stays read-only, since a foreign procedure can't change the foreign account's state.
- **Find parameter names by searching the source with regular expressions**, as the web-viewer first did. Rejected once the tool could read them: a procedure without names is shown with its types alone.
- **Report which foreign account or procedure is called.** Not possible: the code computes both at run time.
