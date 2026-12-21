import { Router } from "express";
import { openProject } from "miden-source-code-verification-utils/project";
import { hasValidId } from "miden-source-code-verification-utils/resource-id";

import { abortOnClose } from "../../lib/abort-on-close.ts";
import { getApiCompile } from "../../lib/api-compile.ts";
import { BRIEF_CACHE_CONTROL } from "../../lib/constants.ts";
import { getDb } from "../../lib/database.ts";
import { parsePageRequest } from "../../lib/page.ts";
import { parseRoot } from "../../lib/roots.ts";
import {
  findVerifiedRecord,
  findVerifiedRecordByRoot,
  listVerifiedAccounts,
} from "../../lib/verified-record.ts";
import { verifyResource } from "../../lib/verify-resource.ts";
import { getMaspStore } from "../../storage/masp-store.ts";

const router: Router = Router();

type VerifyAccountRequestBody = {
  accountId?: unknown;
  files?: unknown;
  entrypoint?: unknown;
  source?: string;
};

/**
 * @openapi
 * /v1/{networkId}/verified-accounts:
 *   post:
 *     tags: [verified-accounts]
 *     summary: Verify an account component
 *     description: >
 *       Verifies an account component against its on-chain account on the given
 *       network and records it in the registry when it matches.
 *     parameters:
 *       - in: path
 *         name: networkId
 *         required: true
 *         schema:
 *           type: string
 *         description: Network identifier (e.g. `mtst`, `mdev`, `mm`).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [accountId, files]
 *             properties:
 *               accountId:
 *                 type: string
 *                 description: On-chain account identifier to verify against.
 *               files:
 *                 type: object
 *                 description: >
 *                   Map of project-relative file paths to their UTF-8 contents:
 *                   a MASM project, with a `miden-project.toml` at the project
 *                   root (or under `entrypoint` when set), and its path
 *                   dependencies anywhere in the map. A Rust project, with a
 *                   `Cargo.toml` there, is refused.
 *                 additionalProperties:
 *                   type: string
 *               entrypoint:
 *                 type: string
 *                 description: >
 *                   Optional subdirectory containing the project to compile.
 *                   When set, `miden-project.toml` is read from
 *                   `<entrypoint>/`. Defaults to the project root (`.`).
 *               source:
 *                 type: string
 *                 description: >
 *                   Optional identifier of the client that originated the
 *                   verification request (e.g. `miden-verify`, `web-verifier`).
 *                   Recorded on the verified account component. Defaults to
 *                   `unknown`.
 *     responses:
 *       "200":
 *         description: Verification result.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/VerificationResponse'
 *       "400":
 *         description: >
 *           Invalid request: a body that isn't valid JSON; a missing `accountId`
 *           or `files`; an `accountId` that isn't an account id or address; a
 *           file path that isn't project-relative (`..`, a leading `/`), or a
 *           file whose content isn't a string; an
 *           `entrypoint` that isn't a relative directory; a `Cargo.toml` at the
 *           entrypoint (a Rust project, no longer verified); no
 *           `miden-project.toml` there, or one that isn't valid TOML or has
 *           no `[package]` (a workspace root). Also a
 *           project the compilation service couldn't build, an account it
 *           couldn't find on `networkId`, or a project that matches but
 *           invokes procedures by MAST root without holding their code, with
 *           its message as the error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "409":
 *         description: >
 *           The account's code root on `networkId` is already verified by this
 *           very package: nothing to record.
 *           A record verified by the Miden Playground (`source:
 *           miden-playground`) is not a conflict for another source: that
 *           verification replaces it and answers `verified: true`.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "413":
 *         description: The request body is larger than 1 MB, or the project builds
 *           into a package too large to record (`project too large to record`).
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "429":
 *         $ref: '#/components/responses/RateLimited'
 *       "500":
 *         description: Verification failed.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "502":
 *         $ref: '#/components/responses/CompilerUnavailable'
 *       "503":
 *         $ref: '#/components/responses/Busy'
 *       "504":
 *         $ref: '#/components/responses/CompilerUnavailable'
 */
router.post("/:networkId/verified-accounts", async (req, res) => {
  const { accountId, files, entrypoint, source } = req.body as VerifyAccountRequestBody;
  if (!accountId) {
    res.status(400).json({ error: "missing accountId" });
    return;
  }
  // api-compile verifies against whichever kind of resource the id names, so
  // the other kind's would be recorded here under its root.
  if (typeof accountId !== "string" || !hasValidId({ kind: "account", accountId })) {
    res.status(400).json({ error: "invalid accountId" });
    return;
  }
  const opened = openProject(files, entrypoint);
  if ("error" in opened) {
    res.status(400).json({ error: opened.error });
    return;
  }
  const verified = await verifyResource({
    db: getDb(req),
    networkId: req.params.networkId,
    resource: { kind: "account", accountId },
    project: opened.project,
    source: typeof source === "string" ? source : "unknown",
    maspStore: getMaspStore(req),
    apiCompile: getApiCompile(req),
    signal: abortOnClose(res),
  });
  res.json({ verified });
});

/**
 * @openapi
 * /v1/{networkId}/verified-accounts:
 *   get:
 *     tags: [verified-accounts]
 *     summary: List the recently verified accounts
 *     description: >
 *       Returns the accounts verified on the given network, newest first, a page
 *       at a time. A verified account is keyed on its code root, not on an
 *       account, so an item has no `accountId`. Its packages' sources and
 *       manifests are not in the list: read them from
 *       `/v1/{networkId}/verified-accounts/code/{code}`. The components the
 *       Miden Playground verified (`source: miden-playground`), deleted after a
 *       day, are never listed, nor is an account that has no other.
 *       A network or a package with no verified account answers an empty page.
 *     parameters:
 *       - in: path
 *         name: networkId
 *         required: true
 *         schema:
 *           type: string
 *         description: Network identifier (e.g. `mtst`, `mdev`, `mm`).
 *       - $ref: '#/components/parameters/PageLimit'
 *       - $ref: '#/components/parameters/PageCursor'
 *       - $ref: '#/components/parameters/PagePackage'
 *     responses:
 *       "200":
 *         description: >
 *           A page of verified accounts, which may be cached for a minute.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/VerifiedAccountPage'
 *       "400":
 *         description: >
 *           `invalid limit` (not a whole number from 1 to 100), `invalid cursor`
 *           (not a page's `nextCursor`) or `invalid package commitment`. A
 *           parameter sent twice is invalid.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "429":
 *         $ref: '#/components/responses/ReadRateLimited'
 *       "500":
 *         description: Retrieval failed.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 */
router.get("/:networkId/verified-accounts", async (req, res) => {
  const parsed = parsePageRequest(req.query);
  if ("error" in parsed) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const page = await listVerifiedAccounts(getDb(req), req.params.networkId, parsed.request);
  res.set("Cache-Control", BRIEF_CACHE_CONTROL).json(page);
});

/**
 * @openapi
 * /v1/{networkId}/verified-accounts/code/{code}:
 *   get:
 *     tags: [verified-accounts]
 *     summary: Get a verified account by code
 *     description: >
 *       Returns the verified account record keyed on the given network and
 *       account code root. Records are stored per `(networkId, code)` pair —
 *       not per account — so this is the registry's canonical account lookup:
 *       unlike `/v1/{networkId}/verified-accounts/{accountId}` it is a pure
 *       database read and never fetches the account on-chain. Prefer it
 *       whenever the caller already knows the code.
 *     parameters:
 *       - in: path
 *         name: networkId
 *         required: true
 *         schema:
 *           type: string
 *         description: Network identifier (e.g. `mtst`, `mdev`, `mm`).
 *       - in: path
 *         name: code
 *         required: true
 *         schema:
 *           type: string
 *           pattern: '^0x[0-9a-fA-F]{64}$'
 *         description: >
 *           Account code root — `0x` followed by 64 hex characters (32 bytes),
 *           matched case-insensitively. Note this is the account's *code*, not
 *           its (shorter) on-chain id.
 *     responses:
 *       "200":
 *         description: >
 *           The verified account record for `networkId` and `code`, including
 *           every verified account component and its compiled package. No
 *           account took part in the lookup, so there is no `accountId` to echo
 *           back.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/VerifiedAccount'
 *       "400":
 *         description: Invalid `code` (not a 32-byte hex root).
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "404":
 *         description: No verified account found for the given network and code.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "500":
 *         description: Retrieval failed.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 */
router.get("/:networkId/verified-accounts/code/:code", async (req, res) => {
  const { networkId } = req.params;
  const code = parseRoot(req.params.code);
  if (!code) {
    res.status(400).json({ error: "invalid code" });
    return;
  }
  res.json(
    await findVerifiedRecordByRoot({ db: getDb(req), networkId, kind: "account", root: code }),
  );
});

/**
 * @openapi
 * /v1/{networkId}/verified-accounts/{accountId}:
 *   get:
 *     tags: [verified-accounts]
 *     summary: Get a verified account by on-chain id
 *     description: >
 *       Resolves the account's code root on the given network, then returns the
 *       record keyed on it — the same one
 *       `/v1/{networkId}/verified-accounts/code/{code}` serves, plus the
 *       queried `accountId` echoed back. Resolving costs a call to the internal
 *       compilation API, so callers that already know the code should use the
 *       code-keyed endpoint instead.
 *     parameters:
 *       - in: path
 *         name: networkId
 *         required: true
 *         schema:
 *           type: string
 *         description: Network identifier (e.g. `mtst`, `mdev`, `mm`).
 *       - in: path
 *         name: accountId
 *         required: true
 *         schema:
 *           type: string
 *         description: On-chain account identifier.
 *     responses:
 *       "200":
 *         description: >
 *           The verified account record whose code matches the on-chain account
 *           at `accountId` on `networkId`, including every verified account
 *           component and its compiled package. The match is by account code,
 *           so the record may have originated from a different account on the
 *           same network sharing the same code. The queried `accountId` is
 *           echoed back.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/VerifiedAccountById'
 *       "404":
 *         description: >
 *           No verified account found for the given parameters, or no account
 *           with this id on `networkId`. An account whose every procedure
 *           belongs to a standard component is never verified: its 404 names
 *           the components in `standardAccountComponents`. An `accountId`
 *           that is not an account id or address is answered the same way,
 *           without a lookup on chain.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - type: object
 *                   properties:
 *                     error:
 *                       type: string
 *                 - $ref: '#/components/schemas/StandardResource'
 *       "500":
 *         description: Retrieval failed.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       "502":
 *         $ref: '#/components/responses/CompilerUnavailable'
 *       "503":
 *         $ref: '#/components/responses/CompilerUnavailable'
 *       "504":
 *         $ref: '#/components/responses/CompilerUnavailable'
 */
router.get("/:networkId/verified-accounts/:accountId", async (req, res) => {
  const { networkId, accountId } = req.params;
  res.json(
    await findVerifiedRecord({
      db: getDb(req),
      networkId,
      resource: { kind: "account", accountId },
      apiCompile: getApiCompile(req),
    }),
  );
});

export default router;
