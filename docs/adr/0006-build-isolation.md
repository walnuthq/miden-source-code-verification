# Rust builds ran as an unprivileged user, from a read-only warm cache

**Superseded.** Accepted on 2026-11-11, superseded for MASM projects by [0007](0007-masm-builds-run-no-project-code.md) on 2026-11-25, and removed from the code and the image on 2026-11-26, when cargo left api-compile (#157, [0009](0009-projects-are-masm-projects.md)). Kept as the record of what running a project's code costs, should api-compile ever build something that does again.

Compiling a Rust project runs that project's code (`build.rs`, procedural macros). Until this decision it ran as root in the one container every later request uses, with write access to the helper tools, the toolchain, the shared cargo target directory and the client stores. One request could change what later builds linked, or make `POST /verify` answer `verified: true` for a package that wasn't the resource's, an answer the registry records for good.

What was built, in two steps (#128, then #129 to #133):

- **Unix users.** The server stayed root, started cargo as `builder` and the helper tools as `api`. Build code could write its own project directory, the target directory and `CARGO_HOME`, and nothing else. No `builder` process outlived its build, and the server read a build's output only when it was `builder`'s plain file under the build's own directory.
- **A read-only warm cache.** The image's warm cache moved to a root-owned directory, and each build got a throwaway view of it, deleted afterwards. All of it rested on one build at a time.

No option changed what a build's code can do to its own result: a `build.rs` can emit any package, so a verification only ever showed that these sources, built, produce the resource's package.

## What it cost

The isolation itself was cheap. The per-build view was not, and five more changes went into getting its latency back:

| Change (all 2026-11-13 to 11-16)                                                        | Warm `POST /compile` in production  |
| --------------------------------------------------------------------------------------- | ----------------------------------- |
| Before isolation                                                                        | about 2 s                           |
| Full copy of the 1.8 GB cache per build                                                 | 11.2 s (the copy alone about 9 s)   |
| Hard links for what a build only reads, copies for the rest                             | 5.0 s                               |
| One symbolic link per crate source directory                                            | 3.8 to 4.7 s                        |
| The next build's view prepared after the answer, off the response path                  | 2.0 to 2.4 s (3.1 s back to back)   |
| The first view shipped in the image; the toolchain read into the page cache at start-up | cold start 12 s, 2.7 to 3.4 s woken |

A MASM assembly takes some 20 ms.

## What was learned about the platform

- The container can't `mount` (no `CAP_SYS_ADMIN`), and user namespaces are refused, so an overlayfs view or a sandbox per build (gVisor, nsjail, bubblewrap) was not available. That was measured under Docker's default profile and not verified on Cloudflare.
- A copy that looked free locally (0.16 s) cost 9 s on the production disk: measure there. The container's log can't be read from the CLI, so `POST /compile` answers a `Server-Timing` header, which is still how timings are read.
- Cargo's dependency fingerprints record the `CARGO_HOME` path, so a cache copied to another path recompiles everything.
- A hard link to a file in a lower image layer copies that file up to the writable layer on overlayfs.
- A cold start is mostly the first read of a cold disk: reading the files ahead of the first build made a woken container nearly as fast as a warm one.

## Considered Options

- **A fresh container per request.** The strongest option, since nothing survives a request. Rejected on cost: the image's cold start was about 50 s and `max_instances` is 1. It remains the upgrade path if the container ever holds secrets.
- **Harden `/verify` only**, building it against a pristine cache. Rejected: it left every `/compile` answer exposed, and a per-build view covers both.
- **Detect instead of prevent**, by checksumming the cache and the tools. Rejected as the main defence: it misses a file changed and restored within a request, and hashes 1.6 GB per verification.
- **One unprivileged user for everything.** Rejected: build code could then write the helper tools' client stores.
- **Rely on the container's 5-minute sleep.** Rejected: traffic keeps it awake.
