import {
  CalendarCheck,
  CircleHelp,
  Download,
  Eye,
  FileBox,
  Fingerprint,
  Library,
  Package,
  SquareFunction,
} from "lucide-react";
import { Badge, buttonVariants, cn } from "miden-source-code-verification-ui";
import { maspDownloadName } from "miden-source-code-verification-utils/api-registry";

import { CopyButton } from "@/components/copy-button";
import { type DetailField, DetailsList } from "@/components/details-card";
import { PackageLink } from "@/components/package-link";
import type { PackageDependency } from "@/lib/api-registry.server";
import type { PackageProcedure } from "@/lib/procedure-signatures";
import { packageMaspUrl } from "@/lib/source-files";

// A verified package's details: its name, commitment, its compiled MASP to
// download, the procedures it installs, the packages it was compiled against
// and when and from where it was verified, laid out like the resource's
// details above it.
export function PackageHeader({
  networkId,
  name,
  commitment,
  procedures,
  dependencies,
  verifiedAt,
  source,
}: {
  networkId: string;
  name: string;
  commitment: string;
  procedures: PackageProcedure[];
  dependencies: PackageDependency[];
  verifiedAt: string;
  source: string;
}) {
  const fields: DetailField[] = [
    {
      label: "Package Name",
      icon: Package,
      value: (
        <PackageLink
          name={name}
          commitment={commitment}
          networkId={networkId}
          className="wrap-anywhere"
        />
      ),
    },
    {
      label: "Package Commitment",
      icon: Fingerprint,
      value: commitment,
      copyable: true,
    },
    {
      label: "Package MASP",
      icon: FileBox,
      value: <code className="font-mono break-all">{maspDownloadName(name, commitment)}</code>,
      action: <MaspDownloadButton href={packageMaspUrl({ networkId, commitment })} />,
    },
  ];
  if (procedures.length > 0) {
    fields.push({
      label: "Package Procedures",
      icon: SquareFunction,
      value: <ProcedureList procedures={procedures} />,
    });
  }
  if (dependencies.length > 0) {
    fields.push({
      label: "Package Dependencies",
      icon: Library,
      value: <DependencyList dependencies={dependencies} />,
    });
  }
  fields.push({
    label: "Verified at",
    icon: CalendarCheck,
    value: (
      <>
        {verifiedAt}{" "}
        {/* Kept on one line so a narrow screen wraps it whole rather than
            at the hyphen of a source like `web-verifier`. A source longer
            than the line still breaks. */}
        <span className="inline-block max-w-full wrap-anywhere text-muted-foreground">
          (source: {source})
        </span>
      </>
    ),
  });
  return <DetailsList fields={fields} />;
}

// Saves the compiled package as `fileName`. A link rather than a button, as
// the file is served by the web-viewer itself.
// A plain link to the registry: its `Content-Disposition` makes the browser
// save the file, under the package's name, rather than navigate to it.
export function MaspDownloadButton({ href }: { href: string }) {
  return (
    <a href={href} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
      <Download data-icon="inline-start" />
      Download MASP
    </a>
  );
}

// Each procedure as its MASM signature; its copy button copies the
// digest, which is what the account's code holds. Whether it is read-only sits
// at the right end, in line with the download buttons above.
function ProcedureList({ procedures }: { procedures: PackageProcedure[] }) {
  return (
    <ul className="flex flex-col">
      {procedures.map(({ name, signature, digest, readOnly }) => (
        <li key={digest} className="flex items-center gap-1">
          <code className="min-w-0 font-mono wrap-break-word">{signature}</code>
          <CopyButton value={digest} label={`Copy ${name} digest`} />
          <ReadOnlyBadge readOnly={readOnly} />
        </li>
      ))}
    </ul>
  );
}

// Only a read-only procedure, or one that can't be told, gets a badge: most
// procedures change state, and a badge on each would say nothing.
function ReadOnlyBadge({ readOnly }: { readOnly: boolean | null }) {
  if (readOnly === false) {
    return null;
  }
  return readOnly ? (
    <Badge
      variant="secondary"
      className="ml-auto"
      title="Nothing this procedure can reach changes state"
    >
      <Eye />
      Read-only
    </Badge>
  ) : (
    <Badge
      variant="outline"
      className="ml-auto text-muted-foreground"
      title="Can't tell whether this procedure changes state: it makes a dynamic call, a direct syscall, or calls a procedure from another package"
    >
      <CircleHelp />
      Unknown
    </Badge>
  );
}

// Each dependency as `name@version`; its copy button copies the digest, which
// is what pins the exact build.
function DependencyList({ dependencies }: { dependencies: PackageDependency[] }) {
  return (
    <ul className="flex flex-col">
      {dependencies.map(({ name, version, digest }) => (
        <li key={digest} className="flex items-center gap-1">
          <span className="font-mono break-all">
            {name}@{version}
          </span>
          <CopyButton value={digest} label={`Copy ${name} digest`} />
        </li>
      ))}
    </ul>
  );
}
