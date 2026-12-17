import { Info, ShieldQuestionMark } from "lucide-react";
import {
  Alert,
  AlertDescription,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "miden-source-code-verification-ui";
import { getNetworkName } from "miden-source-code-verification-utils/networks";
import { isRouteErrorResponse } from "react-router";

import { ErrorPage } from "@/components/error-page";
import { RootHeader } from "@/components/resource-header";
import { PackageSections } from "@/components/source-code/package-section";
import { loadRootPage } from "@/lib/root-page.server";

import type { Route } from "./+types/verified-root";

// A verified record by its root, which is what the home page's lists have of it.
// Registered under `/:networkId/verified-accounts/code/:code` and
// `/:networkId/verified-notes/script/:script` (routes.ts), so its params are
// either route's.
type Params = Route.LoaderArgs["params"];

const keyOf = (params: Params) =>
  params.code !== undefined
    ? ({ kind: "account", root: params.code } as const)
    : ({ kind: "note", root: params.script } as const);

export async function loader({ params }: Route.LoaderArgs) {
  const { networkId } = params;
  const { kind, root } = keyOf(params);
  return { networkId, kind, ...(await loadRootPage({ networkId, kind, root })) };
}

// From the URL rather than loaderData, so the 404 page keeps the same title.
export const meta: Route.MetaFunction = ({ params }) => {
  const { kind, root } = keyOf(params);
  const networkName = getNetworkName(params.networkId);
  if (!networkName) {
    return [{ title: "Miden Source Code Verification Web Viewer" }];
  }
  const label = kind === "account" ? "Account code" : "Note script";
  return [
    { title: `${label} ${root} on ${networkName}` },
    { name: "description", content: `View ${label.toLowerCase()} ${root} on Miden ${networkName}` },
  ];
};

export default function VerifiedRoot({ loaderData }: Route.ComponentProps) {
  const { networkId, kind, root, networkName, packages } = loaderData;
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
      <RootHeader kind={kind} root={root} networkName={networkName} verified />
      {kind === "account" && (
        <Alert role="note" className="mt-4">
          <Info />
          <AlertDescription>
            The packages below are verified against this account code, but this page can't tell how
            much of the code they cover. The page of an account that has this code can: enter its ID
            or address on the home page.
          </AlertDescription>
        </Alert>
      )}
      <PackageSections kind={kind} packages={packages} networkId={networkId} recordId={root} />
    </main>
  );
}

// A 404 on a known network means the registry has no verified record for the
// root (which includes a value that isn't one). Unknown networks and other
// errors get the app-wide error page.
export function ErrorBoundary({ error, params }: Route.ErrorBoundaryProps) {
  const { kind, root } = keyOf(params);
  const networkName = getNetworkName(params.networkId);
  if (!networkName || !isRouteErrorResponse(error) || error.status !== 404) {
    return <ErrorPage error={error} />;
  }
  const label = kind === "account" ? "Account code" : "Note script";
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
      <RootHeader kind={kind} root={root} networkName={networkName} />
      {/* No link to the web-verifier, which takes a resource ID. */}
      <Empty className="mt-6 border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldQuestionMark />
          </EmptyMedia>
          <EmptyTitle>{label} not verified</EmptyTitle>
          <EmptyDescription>
            No verified source code was found for this root on {networkName}.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </main>
  );
}
