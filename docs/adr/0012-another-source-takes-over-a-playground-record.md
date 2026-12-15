# A verification from another source takes over a playground record

**Accepted** (2026-11-11, #124).

The Miden Playground verifies its users' throwaway deploys with the source `miden-playground`, and cleanup deletes those records after 24 hours. Records are keyed by root, not by who verified it ([0011](0011-verified-records-are-keyed-by-network-and-root.md)). So a root the Playground had verified answered `409` to anyone else for a day, and then the record was deleted: the lasting verification was refused and nothing was left.

A verification from any other source now replaces a playground record: the record takes the new source and dates, the answer is `verified: true`, and cleanup leaves it alone. Everything else still answers `409` and changes nothing: the Playground verifying a root it already verified, any source verifying a root another source verified, and the Playground verifying a root another source verified.

The source is what the client says it is. Nothing authenticates it, so a client can name the Playground to make its record expire, or any other name to make a playground deploy last. That was true before this decision, which doesn't close it.

## Considered Options

- **Keep the `409`.** Rejected: it refuses the one verification meant to last.
- **A separate column that makes cleanup skip the record.** Rejected: it keeps the source as first written, at the price of a migration and a second notion of who verified a record.
