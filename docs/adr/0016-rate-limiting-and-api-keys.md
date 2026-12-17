# The registry limits verifications per client address

**Accepted** (2026-12-16). The registry limits its two verification routes, `POST /v1/{networkId}/verified-accounts` and `verified-notes`, to 30 requests per 60 seconds per client address. Past that it answers `429`, `{ "error": "too many verifications, retry later" }` and `Retry-After`, before it reads the body or calls api-compile. The check is a middleware of the Express app behind a `rateLimiter` option of `createApp`: off unless `VERIFY_RATE_LIMIT` is set, it counts in memory, or on Cloudflare in a Durable Object per address. Reads are not limited, but for the two lists and the package lookup added later, which share a limit of their own ([ADR 0017](0017-verified-records-are-listed-by-page.md)), so the web-viewer and the status probe never meet the limit, and api-compile gets no per-address limit, so neither does the registry when it calls it. A Worker of the same zone that verifies for many users, the Miden Playground's API, passes each one's address on as `x-real-ip`. API keys are deferred until a caller needs one.

This builds the rate limit that [ADR 0011](0011-verified-records-are-keyed-by-network-and-root.md) left out. It is consistent with [ADR 0003](0003-the-registry-forwards-api-compile-status.md): the `429` is the registry's own outcome, as its `409` is, and api-compile answers none for it to forward.

## What is protected, and from what

| Protected                                              | Threat                                                                                         | Bound today                                                                                                         | This decision                                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The registry's two `POST` routes                       | Record spam and storage growth                                                                 | api-compile's build queue (4 at once, 16 waiting), a 1 MB body, and the project having to match a resource on chain | Limited                                                                                                     |
| The registry's reads                                   | By id: a flood fills the import queue. By root: a database read. `.masp` downloads: an R2 read | By id: the import queue (4 and 16). The others: nothing                                                             | Not limited, but for the lists and the package lookup ([0017](0017-verified-records-are-listed-by-page.md)) |
| api-compile's builds (`POST /compile`, `POST /verify`) | A flood fills the build queue, and everyone gets its `503`                                     | The queue, 30 s per helper tool, 45 s per request                                                                   | Not limited                                                                                                 |
| api-compile's imports                                  | A flood fills the import queue                                                                 | The queue, 30 s per run                                                                                             | Not limited                                                                                                 |

**The on-chain match bounds spam less than it seems.** A commitment covers the package's name and version, not only its code. A verified account is made of packages, each kept under its commitment, so one account and its source verify again under every new `[package] name`: each request adds a package row with its `files`, a component and a `.masp` object. A verified note has one package, and the same renaming answers `409` and stores nothing.

**What the limit buys is modest.** A verification takes a second or two, mostly the verifier's network call, so one client can have some 120 to 240 recorded a minute today. The limit makes that 30 and leaves the build slots to others. It is still 43,200 a day from one address: it slows record spam and doesn't cap storage. That is accepted for now. Add a daily quota if spam appears, or with records from supplied bytes.

Two features add threats:

- **Records from bytes the caller supplies** (set aside on 2026-12-16) would remove the on-chain match, so a record would cost one request and nothing else. This limit should ship with it or before it.
- **List endpoints** make walking the registry cheap. Since 2026-12-17 they have a limit of their own, which the package lookup shares, 60 requests per 60 seconds, with the same middleware and a separate budget ([ADR 0017](0017-verified-records-are-listed-by-page.md)). A Worker that reads them for its visitors passes each one's address on as `x-real-ip`, as for verifications.

## The key

- **The client address**, never the source, which nothing authenticates. It is Express's `req.ip`.
- **On Cloudflare that is `CF-Connecting-IP`.** `httpServerHandler` gives it as the socket's address. The documentation doesn't say so; a probe on 2026-12-16 showed it.
- **Elsewhere `trust proxy` decides**, set from `TRUST_PROXY_HOPS`: the number of reverse proxies in front, 0 by default. Left at 0 behind a proxy, every client shares the proxy's budget. Set too high, a client can forge its address.
- **An IPv6 address counts as its /64**, since one client usually holds at least that many addresses.
- **Callers behind one address share a budget.** An office behind a NAT gets 30 a minute, against a handful an hour per person. Cloudflare advises against addresses as keys for this reason, but an anonymous caller has nothing better.
- **A Worker's calls all come from one address**, `2a06:98c0:3600::103`, shared by every Worker, unless it says whose they are. Within a zone, a Worker that sets `x-real-ip` on its call sets the `CF-Connecting-IP` the callee gets. The Playground's API is under `walnut.dev` as the registry is, so it can. An `x-real-ip` sent by an outside client is ignored.

The probe was two throwaway Workers on Custom Domains of `walnut.dev`, one calling the other. The documentation reads as if a same-zone call carried the visitor's address by itself. It doesn't: without `x-real-ip` the callee got the shared address.

## What each caller sees

| Caller                                              | Over the limit                                                                                                                                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| web-verifier (browsers)                             | `429`, shown as a message and not resent. A verification and its three busy retries are 4 requests over at least 90 s, so several people behind one address fit                                         |
| Explorers and the Playground's front-end (browsers) | Limited only on the lists and the package lookup, at `429`: the other reads have no limit                                                                                                               |
| web-viewer Worker                                   | Never limited: it reads no list and looks up no package                                                                                                                                                 |
| Registry Worker, calling api-compile                | Never limited: api-compile has no per-address limit. A full queue is still a `503`                                                                                                                      |
| Miden Playground's API                              | `POST /compile` is never limited. A verification is counted under its user's address, and the `429` is passed on to that user. Verifying an account sends one request per package, up to 16, which fits |
| Status probe                                        | Never limited: it doesn't post to the registry                                                                                                                                                          |
| `miden-verify` CLI                                  | `429`, with the `error` string                                                                                                                                                                          |

## API keys, deferred

ADR 0011 also wanted optional API keys. The one server that needed a budget of its own was the Playground's API, and `x-real-ip` gives each of its users one with no secret to hold. A server outside the zone that verifies for many users would need a key, and none is known. The design for that day:

- `API_KEYS`, a list of `name:key` pairs so that one can be revoked alone, a Worker secret on Cloudflare. Unset, nothing changes.
- The key is sent as `Authorization: Bearer <key>` and compared as `requireAdmin` compares `ADMIN_TOKEN`. An unknown one answers `401`, so a mistyped key is noticed.
- It identifies the caller, who is counted under the key's name against a larger budget. It doesn't lift the limit.
- No deployment requires a key for writes: the web-verifier is a browser app and can hold no secret.

## The status

`429`, not the `503` that a full queue answers. A `503` means the service is busy, and `fetchWhileBusy` resends it: a limited client would spend its next budget on retries. `429` says it is the client's own rate, and `fetchWhileBusy` returns it as is. Every `POST` counts, whatever its answer.

`Retry-After` is the time left in the window.

## If api-compile is ever limited

If api-compile is ever limited, at the edge or by itself, its `429` to the registry must not reach the registry's clients, who did nothing wrong. The registry would answer `503` with the `Retry-After`. That contradicts ADR 0003 ("the same status with the same message, whatever the status is") and would need it amended. Nothing here does.

## The count

**A client's window starts with its first verification** and lasts 60 seconds. A client can spend one budget at the end of a window and another at the start of the next.

**On Cloudflare a Durable Object per address counts** (one more per address for the lists and the package lookup, named `read:<address>`), since a Worker's isolates share no memory. An object is a single instance, so all locations share its count. It keeps the window in its storage, and an alarm clears it when the window ends. A verification costs one call to the object and a write or two, against a second or two for the verification itself.

Elsewhere the count is in the server's memory, so several registry processes each keep their own.

**A limiter that fails refuses nobody.** The verification goes ahead and the error is logged: the limit only slows spam, and isn't worth an outage.

**The number is 30 per 60 seconds.** 10 would still fit the web-verifier's retries, but could refuse a single verification of an account made of many packages. A `429` to a real user in Workers Logs is the sign that 30 is too low. The operator sets it with the same variables everywhere.

A self-hosted registry has no limit until its operator sets one. On by default, it would lock users out behind a reverse proxy with `TRUST_PROXY_HOPS` unset, since all of them would share one budget.

## Considered Options

- **A rate limiting rule at Cloudflare's edge (WAF).** Needs no code, and refuses before a Worker runs. Rejected as the limit on verifications:
  - `walnut.dev` is on the Free plan, which has one rule for the whole zone, matching on the path only, over 10 s with a 10 s block. Matching a hostname needs Pro, and a method Business.
  - The configuration is outside the repository (dashboard, API or Terraform, which isn't used here), so no pull request shows it.
  - The refusal is not this API's. By default it is Cloudflare's error 1015: HTML, or Cloudflare's own JSON when `Accept` asks for it. A custom JSON body needs Pro. The documentation doesn't say that a custom response can carry CORS headers, and without them a browser can't read it.
  - Same-zone Worker subrequests are counted too "in some situations". Excluding them takes a field the Free plan can't match on.

  For the same reasons it is only a last resort against a flood of api-compile (`docs/claude/deploys.md`). A counter in api-compile's Worker, like this one, would be the better fix.

- **A Workers rate limiting binding.** The first choice: it needs no class and no migration. Rejected on what it does in production. Two throwaway limiters set to 30 per 60 s each got 90 requests from one address within a minute (2026-12-16):

  | Limiter        | 50 requests, a connection each | 40 more on one connection |
  | -------------- | ------------------------------ | ------------------------- |
  | Binding        | None refused                   | 13 refused                |
  | Durable Object | 20 refused, from the 31st on   | All refused               |

  Cloudflare documents the binding as approximate: each check reads a local count that is updated in the background. The Playground's API has one that let 45 of 45 requests past the same limit in 2026-11, so it doesn't limit its users in practice. Under `wrangler dev` the binding refuses the 31st request, which hides this.

- **The limiter in the `*-cloudflare` wrapper alone.** Rejected: the wrapper would repeat the app's CORS, error shape and route matching, and a self-hosted deployment would have no limit to turn on. Behind the app's option, the Durable Object is an adapter, as R2 is for `maspStore`.
- **The in-memory limiter in the Worker's isolates.** Rejected: an isolate's memory is its own, isolates are evicted, and "there is no guarantee that any two user requests will be routed to the same or a different instance of your Worker".
- **The count in the Durable Object's memory.** Rejected: an object loses its memory after 10 idle seconds. Under `wrangler dev`, a client that paused for 14 seconds got a whole new budget.
- **A daily quota.** Set aside: today's threats don't need one. The same object could keep it.
- **No limit for self-hosted deployments, leaving it to their reverse proxy.** Nearly chosen. The in-memory limiter is some 30 lines, though, and it is what lets the middleware be tested without Cloudflare.
- **A per-address limit on api-compile.** Rejected for now: the registry and the Playground would each need a budget of their own. The threats worth limiting are about what the registry records.
- **A shared secret or a service binding from the registry to api-compile.** Unneeded without a limit there. A service binding calls the Worker without its public URL, but whether edge rules apply to it is not found in the documentation. It says only that WAF custom and managed rules are not evaluated for a same-zone `fetch` to a Custom Domain.
- **`503` for a limited client.** Rejected above: it reads as an outage, and clients resend it.
- **A cap on how many queued builds one caller may hold.** Rejected: it answered a queue of 8 behind one build of 12 to 20 s. With 4 builds of milliseconds at once and 16 waiting, only a flood fills the queue, and api-compile can't tell callers apart: the registry's users arrive through the registry.

## Sources

Cloudflare's documentation, read on 2026-12-16: [rate limiting rules and plans](https://developers.cloudflare.com/waf/rate-limiting-rules/), their [parameters](https://developers.cloudflare.com/waf/rate-limiting-rules/parameters/), [custom responses](https://developers.cloudflare.com/waf/rate-limiting-rules/create-zone-dashboard/) and [troubleshooting](https://developers.cloudflare.com/waf/rate-limiting-rules/troubleshooting/), [error responses](https://developers.cloudflare.com/fundamentals/reference/error-responses/), the [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), [client address headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/), [`node:http` in Workers](https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/), [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), [service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/), the [lifecycle of a Durable Object](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) and [how Workers works](https://developers.cloudflare.com/workers/reference/how-workers-works/).

The Playground's side is [walnuthq/miden-playground#953](https://github.com/walnuthq/miden-playground/pull/953), and its binding's record is `plans/027-api-rate-limit.md` there.
