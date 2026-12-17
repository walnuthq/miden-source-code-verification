import {
  CalendarPlus,
  FileBox,
  Fingerprint,
  Folder,
  Hammer,
  Package as PackageIcon,
  PackageX,
  Shapes,
} from "lucide-react";
import {
  Card,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "miden-source-code-verification-ui";
import { maspDownloadName } from "miden-source-code-verification-utils/api-registry";
import { getNetworkName } from "miden-source-code-verification-utils/networks";
import { isRouteErrorResponse } from "react-router";

import { type DetailField, DetailsCard } from "@/components/details-card";
import { ErrorPage } from "@/components/error-page";
import { MaspDownloadButton } from "@/components/source-code/package-header";
import { loadPackagePage } from "@/lib/package-page.server";
import { packageMaspUrl } from "@/lib/source-files";
import { formatUtcTimestamp } from "@/lib/timestamps";
import { useNetwork } from "@/lib/use-network";
import { visitorAddressOf } from "@/lib/visitor-address.server";

import type { Route } from "./+types/package";

export const loader = ({ request, params }: Route.LoaderArgs) =>
  loadPackagePage({
    commitment: params.commitment,
    visitorAddress: visitorAddressOf(request),
  });

// From the URL rather than loaderData, so the 404 page keeps the same title.
export const meta: Route.MetaFunction = ({ params }) => [
  { title: `Package ${params.commitment}` },
  { name: "description", content: `View Miden package ${params.commitment}` },
];

const MAIN_CLASS = "mx-auto w-full max-w-7xl px-4 py-6 sm:px-6";

function PackageDetails({ fields }: { fields: DetailField[] }) {
  return (
    <header className="mt-3 mb-2 flex flex-col gap-3">
      <h1 className="text-lg font-semibold md:text-xl">Package</h1>
      <DetailsCard fields={fields} />
    </header>
  );
}

const commitmentField = (commitment: string): DetailField => ({
  label: "Package Commitment",
  icon: Fingerprint,
  value: commitment,
  copyable: true,
});

export default function PackagePage({ loaderData }: Route.ComponentProps) {
  const { name, type, commitment, entrypoint, builtWith, createdAt, usedBy } = loaderData;
  const [networkId] = useNetwork();
  const fields: DetailField[] = [
    {
      label: "Package Name",
      icon: PackageIcon,
      value: <span className="wrap-anywhere">{name.trim() || "None"}</span>,
    },
    { label: "Package Type", icon: Shapes, value: type },
    commitmentField(commitment),
    {
      label: "Package MASP",
      icon: FileBox,
      value: <code className="font-mono break-all">{maspDownloadName(name, commitment)}</code>,
      action: <MaspDownloadButton href={packageMaspUrl({ networkId, commitment })} />,
    },
  ];
  if (entrypoint !== null) {
    fields.push({
      label: "Project Entrypoint",
      icon: Folder,
      value: <code className="font-mono break-all">{entrypoint}</code>,
    });
  }
  if (builtWith !== null) {
    fields.push({ label: "Built with", icon: Hammer, value: builtWith });
  }
  fields.push({ label: "Recorded at", icon: CalendarPlus, value: formatUtcTimestamp(createdAt) });
  return (
    <main className={MAIN_CLASS}>
      <PackageDetails fields={fields} />
      <section className="mt-8 flex flex-col gap-4">
        <h2 className="text-base font-semibold md:text-lg">Where It Is Used</h2>
        {usedBy.length > 0 ? <UsedBy usedBy={usedBy} /> : <NotUsed />}
      </section>
    </main>
  );
}

function UsedBy({ usedBy }: Pick<Route.ComponentProps["loaderData"], "usedBy">) {
  return (
    <Card className="py-0">
      <Table className="text-sm">
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="px-4">
              Network
            </TableHead>
            <TableHead scope="col" className="px-4 text-right">
              Verified accounts
            </TableHead>
            <TableHead scope="col" className="px-4 text-right">
              Verified notes
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {usedBy.map(({ networkId, verifiedAccounts, verifiedNotes }) => (
            <TableRow key={networkId}>
              {/* The registry may hold records of a network no page is served for. */}
              <TableCell className="px-4">{getNetworkName(networkId) ?? networkId}</TableCell>
              <TableCell className="px-4 text-right tabular-nums">{verifiedAccounts}</TableCell>
              <TableCell className="px-4 text-right tabular-nums">{verifiedNotes}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

function NotUsed() {
  return (
    <p className="border p-6 text-center text-sm text-muted-foreground">
      No verified account or note uses this package. The Miden Playground's records aren't counted.
    </p>
  );
}

// A 404 means no package has the commitment in the URL, which may not be one.
// Other errors get the app-wide error page.
export function ErrorBoundary({ error, params }: Route.ErrorBoundaryProps) {
  if (!isRouteErrorResponse(error) || error.status !== 404) {
    return <ErrorPage error={error} />;
  }
  return (
    <main className={MAIN_CLASS}>
      <PackageDetails fields={[commitmentField(params.commitment ?? "")]} />
      <Empty className="mt-6 border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <PackageX />
          </EmptyMedia>
          <EmptyTitle>Package not found</EmptyTitle>
          <EmptyDescription>No package of the registry has this commitment.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </main>
  );
}
