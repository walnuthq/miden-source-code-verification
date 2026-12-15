# Mainnet is served like any network, without fixtures

**Accepted** (2026-11-04, #80). One question is open, below.

Mainnet (`mm`) is Miden's Partner Mainnet: invite-only, and to be reset before the public mainnet. Accounts and notes on it are verified, stored and shown as on Testnet.

- **The helper tools decide which networks exist.** `miden-import` and `miden-verifier` map a network id to its endpoint and refuse any other (a `404` on import, a `400` on verify). The TypeScript services pass the id through unchecked, and the registry's schema needed no change. Each network has its own client store, since a store is bound to the first genesis it synced with.
- **No fixtures on Mainnet.** Creating an account there needs an invite code and real fees, so `generate-fixtures` refuses `mm`. Mainnet tests only read the public USDCx fee faucet, and the status page probes Testnet alone: a Mainnet outage or version drift doesn't show there.
- **Mainnet is listed for everyone**, as "Mainnet", in the network select. Testnet stays the default. The README says that it is Partner Mainnet and will be reset.
- **One pinned client talks to every network.** Miden's docs say not to assume Mainnet and Testnet run the same version, and a verifier older than a node has failed against it: check both networks on a client bump.

## Open: the Partner Mainnet reset

After the reset, the account and note ids verified on `mm` no longer exist on chain. A root, and a package kept by its commitment, stay meaningful, but a lookup by id will answer `404` at the import step. Whether `mm` records are then deleted, marked stale or kept is not decided; they are kept as they are today. The Playground's saved Mainnet projects are invalidated by the same reset, so the answer is one to agree with its team.
