import { cn } from "miden-source-code-verification-ui";
import { Link } from "react-router";

import { packagePath } from "@/lib/paths";

// A package's name, linked to its page. A package recorded without a name goes
// by its commitment.
export function PackageLink({
  name,
  commitment,
  networkId,
  className,
}: {
  name: string;
  commitment: string;
  networkId: string;
  className?: string;
}) {
  return (
    <Link
      to={packagePath(networkId, commitment)}
      className={cn("text-primary underline-offset-4 hover:underline", className)}
    >
      {name.trim() || commitment}
    </Link>
  );
}
