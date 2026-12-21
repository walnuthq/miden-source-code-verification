# Verified records are listed newest first, by page, without the Playground's

**Accepted** (2026-12-17, #186).

The registry only answered point lookups: nobody could ask what was verified recently on a network, or which verified records use a package. `GET /v1/{networkId}/verified-accounts` and `GET /v1/{networkId}/verified-notes` list them, with a `package` filter. They are database reads, as the lookups by root are ([0011](0011-verified-records-are-keyed-by-network-and-root.md)).

- **Playground records are never listed**, and no parameter asks for them. They are throwaway deploys that cleanup deletes after a day. For an account this is per component: a Playground component is neither shown nor counted, and the account is listed while another source's component remains. With `package`, that same component must use the package. The source is what the client says it is, so this keeps noise out and protects nothing. The lookups by id and by root still answer these records.
- **Both lists are ordered by the record's creation time, then its id.** A takeover ([0012](0012-another-source-takes-over-a-playground-record.md)) rewrites a note's date or a component's, not the account's. So a note taken over enters its list at the top, and an account that only had Playground components enters at its old place, possibly behind a client already paging. The write path doesn't change for that.
- **A page ends with a cursor**, the creation time and id of its last record in base64url. The time is written to the microsecond, the format of when the records were in Postgres, but since the move to SQLite and D1 (2026-12) a record's time is to the millisecond: the registry writes the last three digits as `000` and ignores them in a cursor it reads, and records of the same millisecond are told apart by id. The move cut each time to the millisecond, so a cursor made before it may skip or repeat records of its last record's millisecond, once; accepted, since a page is cached for a minute at most and no client keeps a cursor. It isn't signed, since an edited one only moves the starting point.
- **An invalid parameter is a `400`**, never corrected. A `limit` over 100 lowered to 100 would let the client take a short page for the last one. A network or a package with no verified record is an empty page, since the registry doesn't check networks.
- **An item is a summary**: the record's key, source and date, and each package's name, type and commitment. The queries name their columns, so a package's sources and manifest are never read. An account shows its first 16 components and how many it has, because it can gain one for every new package name ([0016](0016-rate-limiting-and-api-keys.md)). 16 is the most packages the Playground sends for one account.
- **A page may be cached for a minute** (`Cache-Control: public, max-age=60`). The lookups by id and by root stay immediate.
- **The lists have a rate limit of their own**, shared by the two and the package lookup: 60 requests per 60 seconds per client address on Cloudflare, and none elsewhere until `READ_RATE_LIMIT` is set. It uses the middleware and the Durable Object class of the limit on verifications, with a separate count, and answers `429` `too many requests, retry later`. 60 is a starting point, not a measured number.
- **`GET /v1/packages/{commitment}` counts a package's records, and doesn't list them** (#187): their number has no bound, so they come from the lists, with `package`. It has no network, since a package is the same on all of them, and counts per network what the lists answer, so without the Playground's. A package that only the Playground uses still answers, with no use. It may be cached for a minute too.

Each list has an index on the network, the creation time and the id, so a page of the whole list costs the same however many records there are. An index on the package of a note and of a component serves the `package` filter and the package lookup, whose cost grows with how much the package is used, and the playground cleanup.

## Considered Options

- **Offset and limit.** Rejected: a record added while a client pages shifts every later page, and a deep page reads everything before it.
- **An opt-in for Playground records.** Rejected for now: no known caller needs one, and it can be added without breaking anyone.
- **Ordering accounts by their latest component.** Rejected: no index can do it without a new column kept up to date.
- **The number of components alone.** Rejected: it leaves a page nothing to name the account by.
- **An index without the Playground's records.** Rejected: the source is a query parameter, so the database can't always tell that the index applies.
- **Search by package name.** Left out: anyone can give a package any name, so it invites lookalikes.
- **A query cache in front of the database instead of the header** (Hyperdrive's, when the records were in Postgres). Rejected: it applies to every query of the registry and breaks reading a record just written.
