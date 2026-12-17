import {
  type PackageUse,
  type Page,
  retryAfterSeconds,
  type StandardResource,
  type VerifiedAccount,
  type VerifiedAccountById,
  type VerifiedAccountSummary,
  type VerifiedNote,
  type VerifiedNoteById,
  type VerifiedNoteSummary,
} from "miden-source-code-verification-utils/api-registry";
import type {
  AttributeSet,
  Dependency,
  FunctionType,
  ProcedureExport,
} from "miden-source-code-verification-utils/manifest";
import type { ResourceId } from "miden-source-code-verification-utils/resource-id";
import { data } from "react-router";

import {
  API_REGISTRY_TIMEOUT_MS,
  API_REGISTRY_URL,
  DATABASE_READ_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
} from "@/lib/constants.server";
import { tooManyRequests } from "@/lib/too-many-requests";

// The records the pages read are the registry's own wire types
// (`miden-source-code-verification-utils/api-registry`). Only the manifest is
// narrowed here, to what the pure functions read of it, so their tests can
// build one without the rest of a `Manifest`.

// Only what the pages read of the shared `Manifest`: each exported procedure's
// path, digest, signature (its types, `null` when the source declares none)
// and attributes (which tell an account procedure), for the verification
// status and the package's procedures, and the packages it was compiled
// against. Picked
// from the shared types so they can't drift from what the registry serves.
export type PackageManifest = {
  // `Procedure` is optional as a manifest also exports constants and types,
  // named so the full `Manifest` assigns to the view.
  exports: {
    Procedure?: Pick<ProcedureExport, "path" | "digest"> & {
      signature: FunctionType | null;
      // Absent from a manifest stored before they were printed.
      attributes?: AttributeSet;
    };
    Constant?: unknown;
    Type?: unknown;
  }[];
  dependencies: PackageDependency[];
};

export type PackageDependency = Pick<Dependency, "name" | "version" | "digest">;

type RegistryRequest = {
  timeoutMs: number;
  // The visitor the page is rendered for (see `visitor-address.server.ts`),
  // given only for the routes the registry limits per client address. The
  // registry's Worker counts the request under it, when the two share a zone,
  // rather than under the address all Workers share (ADR 0016).
  visitorAddress?: string | null;
};

const requestRegistry = (path: string, { timeoutMs, visitorAddress }: RegistryRequest) =>
  fetch(`${API_REGISTRY_URL}${path}`, {
    signal: AbortSignal.timeout(timeoutMs),
    ...(visitorAddress && { headers: { "x-real-ip": visitorAddress } }),
  });

const STATUS_UNAVAILABLE =
  "The verification status could not be checked right now. Please try again in a minute.";
const PACKAGE_UNAVAILABLE =
  "The package could not be looked up right now. Please try again in a minute.";

const unavailable = (status: number, statusText: string) => data(null, { status, statusText });

// A timeout, whether while waiting for the answer or while reading its body,
// is a 504; any other failure to get the answer is a 502.
const unavailableAfter = (error: unknown, statusText: string) =>
  unavailable(error instanceof Error && error.name === "TimeoutError" ? 504 : 502, statusText);

// The registry's JSON answer for `path`, or the body of its 404, null when it
// can't be read. A 502–504 means it couldn't look up what was asked (its
// compiler, or the node, failed), which the error page reports as temporary,
// with `whenUnavailable`, rather than as an unexpected error. A registry that
// can't be reached, takes too long or answers something that isn't JSON is
// reported the same way. A 429 is passed on as one.
async function lookUp<T>(
  path: string,
  { whenUnavailable, ...request }: RegistryRequest & { whenUnavailable: string },
): Promise<{ found: T } | { found: null; body: unknown }> {
  let response: Response;
  try {
    response = await requestRegistry(path, request);
  } catch (error) {
    throw unavailableAfter(error, whenUnavailable);
  }
  if (response.status === 404) {
    // An unreadable body only loses what it would have said.
    return { found: null, body: await response.json().catch(() => null) };
  }
  if (response.status === 429) {
    throw data(null, {
      status: 429,
      statusText: tooManyRequests(retryAfterSeconds(response.headers.get("Retry-After"))),
    });
  }
  if (response.status >= 502 && response.status <= 504) {
    throw unavailable(response.status, whenUnavailable);
  }
  if (!response.ok) {
    throw new Error(`api-registry responded ${response.status} for ${path}`);
  }
  const found = (await response.json().catch((error: unknown) => {
    throw unavailableAfter(error, whenUnavailable);
  })) as T;
  return { found };
}

// What the registry answers for a resource: its verified record, or, when it
// answers 404, that it has none, which includes ids that don't resolve
// on-chain, and whether the resource is standard code, which is never verified.
export type Lookup<T> = { record: T } | { record: null; standard: StandardResource | null };

// What a 404's body says of standard code, when it says anything the page can
// show.
const standardOf = (body: unknown): StandardResource | null => {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { standardAccountComponents, standardNote } = body as Record<string, unknown>;
  if (
    Array.isArray(standardAccountComponents) &&
    standardAccountComponents.every((name) => typeof name === "string")
  ) {
    return { standardAccountComponents };
  }
  return typeof standardNote === "string" ? { standardNote } : null;
};

// The registry's answer for `path`, as a `Lookup`.
async function getVerifiedResource<T>(path: string): Promise<Lookup<T>> {
  const answer = await lookUp<T>(path, {
    timeoutMs: API_REGISTRY_TIMEOUT_MS,
    whenUnavailable: STATUS_UNAVAILABLE,
  });
  return "body" in answer
    ? { record: null, standard: standardOf(answer.body) }
    : { record: answer.found };
}

// The verified record for a resource on a network, by its on-chain id: the
// registry's `GET /v1/{networkId}/verified-accounts/{accountId}` or
// `…/verified-notes/{noteId}`, whose answer the kind decides.
export function getVerifiedRecord(lookup: {
  networkId: string;
  resource: Extract<ResourceId, { kind: "account" }>;
}): Promise<Lookup<VerifiedAccountById>>;
export function getVerifiedRecord(lookup: {
  networkId: string;
  resource: Extract<ResourceId, { kind: "note" }>;
}): Promise<Lookup<VerifiedNoteById>>;
export function getVerifiedRecord({
  networkId,
  resource,
}: {
  networkId: string;
  resource: ResourceId;
}): Promise<Lookup<VerifiedAccountById> | Lookup<VerifiedNoteById>> {
  const collection =
    resource.kind === "account"
      ? `verified-accounts/${encodeURIComponent(resource.accountId)}`
      : `verified-notes/${encodeURIComponent(resource.noteId)}`;
  return getVerifiedResource(`/v1/${encodeURIComponent(networkId)}/${collection}`);
}

// The verified record keyed on a root on a network, or null when there is none:
// `GET /v1/{networkId}/verified-accounts/code/{code}` or
// `…/verified-notes/script/{script}`.
export const getVerifiedAccountByCode = async (networkId: string, code: string) =>
  (
    await lookUp<VerifiedAccount>(
      `/v1/${encodeURIComponent(networkId)}/verified-accounts/code/${encodeURIComponent(code)}`,
      { timeoutMs: DATABASE_READ_TIMEOUT_MS, whenUnavailable: STATUS_UNAVAILABLE },
    )
  ).found;

export const getVerifiedNoteByScript = async (networkId: string, script: string) =>
  (
    await lookUp<VerifiedNote>(
      `/v1/${encodeURIComponent(networkId)}/verified-notes/script/${encodeURIComponent(script)}`,
      { timeoutMs: DATABASE_READ_TIMEOUT_MS, whenUnavailable: STATUS_UNAVAILABLE },
    )
  ).found;

// A package and where it is used, or null when no package has this commitment:
// `GET /v1/packages/{commitment}`.
export const getPackageUse = async (commitment: string, visitorAddress: string | null) =>
  (
    await lookUp<PackageUse>(`/v1/packages/${encodeURIComponent(commitment)}`, {
      timeoutMs: DATABASE_READ_TIMEOUT_MS,
      visitorAddress,
      whenUnavailable: PACKAGE_UNAVAILABLE,
    })
  ).found;

// A page of a list, or why there is none. A value rather than a thrown
// response: the home page shows the rest of itself either way.
export type ListOutcome<T> = { page: Page<T> } | { failure: ListFailure };

export type ListFailure =
  | { reason: "invalid cursor" }
  | { reason: "too many requests"; retryAfterSeconds: number }
  | { reason: "unavailable" };

type ListRequest = {
  networkId: string;
  // A page's `nextCursor`, as the URL gives it back, or null for the first
  // page.
  cursor: string | null;
  visitorAddress: string | null;
};

const LIST_PAGE_SIZE = 10;

async function readList<T>(
  collection: "verified-accounts" | "verified-notes",
  { networkId, cursor, visitorAddress }: ListRequest,
): Promise<ListOutcome<T>> {
  const query = new URLSearchParams({ limit: String(LIST_PAGE_SIZE), ...(cursor && { cursor }) });
  const path = `/v1/${encodeURIComponent(networkId)}/${collection}?${query}`;
  try {
    const response = await requestRegistry(path, { timeoutMs: LIST_TIMEOUT_MS, visitorAddress });
    if (response.ok) {
      return { page: (await response.json()) as Page<T> };
    }
    if (response.status === 429) {
      return {
        failure: {
          reason: "too many requests",
          retryAfterSeconds: retryAfterSeconds(response.headers.get("Retry-After")),
        },
      };
    }
    // The cursor is the one parameter a visitor can edit.
    if (response.status === 400 && cursor) {
      return { failure: { reason: "invalid cursor" } };
    }
    console.error(`api-registry responded ${response.status} for ${path}`);
  } catch (error) {
    console.error(`api-registry didn't answer ${path}:`, error);
  }
  return { failure: { reason: "unavailable" } };
}

// A page of a network's verified accounts or notes, newest first:
// `GET /v1/{networkId}/verified-accounts` and `…/verified-notes`. Neither
// rejects.
export const listVerifiedAccounts = (request: ListRequest) =>
  readList<VerifiedAccountSummary>("verified-accounts", request);

export const listVerifiedNotes = (request: ListRequest) =>
  readList<VerifiedNoteSummary>("verified-notes", request);
