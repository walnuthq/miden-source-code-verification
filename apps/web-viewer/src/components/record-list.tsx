import {
  buttonVariants,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
} from "miden-source-code-verification-ui";
import type {
  PackageSummary,
  Page,
  VerifiedAccountSummary,
  VerifiedNoteSummary,
} from "miden-source-code-verification-utils/api-registry";
import { getNetwork, type NetworkId } from "miden-source-code-verification-utils/networks";
import { type ReactNode, Suspense } from "react";
import { Await, Link, useSearchParams } from "react-router";

import { PackageLink } from "@/components/package-link";
import type { ListFailure, ListOutcome } from "@/lib/api-registry.server";
import { type ListKind, listPageLink, LISTS } from "@/lib/list-pages";
import { rootPath } from "@/lib/paths";
import { formatUtcTimestamp } from "@/lib/timestamps";
import { tooManyRequests } from "@/lib/too-many-requests";

type ListProps<T> = {
  networkId: NetworkId;
  cursor: string | null;
  outcome: Promise<ListOutcome<T>>;
};

// The recently verified accounts of a network, a page at a time. An account has
// no source of its own: each of its components does.
export function VerifiedAccountList(props: ListProps<VerifiedAccountSummary>) {
  return (
    <RecordList
      {...props}
      kind="account"
      renderItem={({ networkId, code, createdAt, componentCount, components }) => (
        <RecordItem
          key={code}
          path={rootPath(networkId, "account", code)}
          root={code}
          createdAt={createdAt}
          networkId={networkId}
          packages={components}
          hiddenCount={componentCount - components.length}
        />
      )}
    />
  );
}

export function VerifiedNoteList(props: ListProps<VerifiedNoteSummary>) {
  return (
    <RecordList
      {...props}
      kind="note"
      renderItem={({ networkId, script, createdAt, source, package: pkg }) => (
        <RecordItem
          key={script}
          path={rootPath(networkId, "note", script)}
          root={script}
          createdAt={createdAt}
          networkId={networkId}
          packages={[{ source, package: pkg }]}
        />
      )}
    />
  );
}

const PLURALS = { account: "accounts", note: "notes" } as const;

// A list in its card, which shows while the registry answers. The key makes
// each page a list of its own, rather than an update of the last one.
function RecordList<T>({
  kind,
  networkId,
  cursor,
  outcome,
  renderItem,
}: ListProps<T> & { kind: ListKind; renderItem: (item: T) => ReactNode }) {
  const { headingId } = LISTS[kind];
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <Card className="gap-0 py-0">
        <CardHeader className="border-b pt-(--card-spacing)">
          <CardTitle>
            <h2 id={headingId} className="scroll-mt-8 text-sm md:text-base">
              Recently Verified {kind === "account" ? "Accounts" : "Notes"}
            </h2>
          </CardTitle>
        </CardHeader>
        <Suspense
          key={`${networkId} ${cursor}`}
          fallback={<Message>Loading the verified {PLURALS[kind]}…</Message>}
        >
          <Await
            resolve={outcome}
            // Only the connection to the viewer can break it off.
            errorElement={
              <Failure kind={kind} cursor={cursor} failure={{ reason: "unavailable" }} />
            }
          >
            {(settled) =>
              "failure" in settled ? (
                <Failure kind={kind} cursor={cursor} failure={settled.failure} />
              ) : (
                <RecordPage
                  kind={kind}
                  networkId={networkId}
                  cursor={cursor}
                  page={settled.page}
                  renderItem={renderItem}
                />
              )
            }
          </Await>
        </Suspense>
      </Card>
    </section>
  );
}

function RecordPage<T>({
  kind,
  networkId,
  cursor,
  page: { items, nextCursor },
  renderItem,
}: {
  kind: ListKind;
  networkId: NetworkId;
  cursor: string | null;
  page: Page<T>;
  renderItem: (item: T) => ReactNode;
}) {
  return (
    <>
      {items.length > 0 ? (
        <ul className="divide-y">{items.map(renderItem)}</ul>
      ) : (
        <Message>
          {cursor
            ? `No older verified ${PLURALS[kind]}.`
            : `No verified ${PLURALS[kind]} on ${getNetwork(networkId).label} yet.`}
        </Message>
      )}
      <PageLinks kind={kind} cursor={cursor} nextCursor={nextCursor} />
    </>
  );
}

function Failure({
  kind,
  cursor,
  failure,
}: {
  kind: ListKind;
  cursor: string | null;
  failure: ListFailure;
}) {
  const text =
    failure.reason === "invalid cursor"
      ? "This link to an older page isn't valid."
      : failure.reason === "too many requests"
        ? tooManyRequests(failure.retryAfterSeconds)
        : `The verified ${PLURALS[kind]} could not be loaded right now. Please try again in a minute.`;
  return (
    <>
      <Message>{text}</Message>
      <PageLinks kind={kind} cursor={cursor} nextCursor={null} />
    </>
  );
}

function Message({ children }: { children: ReactNode }) {
  return (
    <CardContent className="py-6">
      <p className="text-center text-sm text-muted-foreground">{children}</p>
    </CardContent>
  );
}

// The registry's pages only lead to older ones, so the way back is the browser's
// back button or the first page.
function PageLinks({
  kind,
  cursor,
  nextCursor,
}: {
  kind: ListKind;
  cursor: string | null;
  nextCursor: string | null;
}) {
  const [searchParams] = useSearchParams();
  if (cursor === null && nextCursor === null) {
    return null;
  }
  const className = cn(buttonVariants({ variant: "outline", size: "sm" }));
  return (
    <nav
      aria-label={`Pages of verified ${PLURALS[kind]}`}
      className="flex justify-between gap-2 border-t px-4 py-3"
    >
      {cursor !== null && (
        <Link to={listPageLink(searchParams, kind, null)} className={className}>
          Newest {PLURALS[kind]}
        </Link>
      )}
      {nextCursor !== null && (
        <Link
          to={listPageLink(searchParams, kind, nextCursor)}
          className={cn(className, "ml-auto")}
        >
          Older {PLURALS[kind]}
        </Link>
      )}
    </nav>
  );
}

// One verified record: its root, which links to its page, its packages, each
// with who verified it, and its date. Names and sources are as long as whoever
// verified the record made them, so each keeps to one line.
function RecordItem({
  path,
  root,
  createdAt,
  networkId,
  packages,
  hiddenCount = 0,
}: {
  path: string;
  root: string;
  createdAt: string;
  networkId: string;
  packages: { source: string; package: PackageSummary }[];
  hiddenCount?: number;
}) {
  return (
    <li className="flex flex-col gap-1 px-4 py-3 text-sm">
      <Link
        to={path}
        className="truncate font-mono text-primary underline-offset-4 hover:underline"
      >
        {root}
      </Link>
      <ul className="flex flex-col gap-1">
        {packages.map(({ source, package: { name, commitment } }) => (
          <li key={commitment} className="flex items-baseline gap-2">
            <PackageLink
              name={name}
              commitment={commitment}
              networkId={networkId}
              className="min-w-0 truncate"
            />
            <span className="max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
              (source: {source})
            </span>
          </li>
        ))}
        {hiddenCount > 0 && (
          <li className="text-xs text-muted-foreground">
            and {hiddenCount} more {hiddenCount === 1 ? "package" : "packages"}
          </li>
        )}
      </ul>
      <p className="text-xs text-muted-foreground">
        Verified at <time dateTime={createdAt}>{formatUtcTimestamp(createdAt)}</time>
      </p>
    </li>
  );
}
