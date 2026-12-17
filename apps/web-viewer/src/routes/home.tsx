import { cn } from "miden-source-code-verification-ui";
import { useNavigation } from "react-router";

import { BrowseForm } from "@/components/browse-form";
import { VerifiedAccountList, VerifiedNoteList } from "@/components/record-list";
import { loadHomePage } from "@/lib/home-page.server";
import { visitorAddressOf } from "@/lib/visitor-address.server";

import type { Route } from "./+types/home";

// Not awaited: the lists are streamed in after the form.
export const loader = ({ request, url }: Route.LoaderArgs) =>
  loadHomePage({ url, visitorAddress: visitorAddressOf(request) });

export default function Home({ loaderData }: Route.ComponentProps) {
  const { networkId, cursors, accounts, notes } = loaderData;
  // Going to another page of a list, or to another network, keeps the lists in
  // place until the new ones are there.
  const isLoading = useNavigation().state === "loading";
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col items-center gap-10 px-4 py-10 sm:px-6">
      <BrowseForm />
      <div
        aria-busy={isLoading}
        className={cn(
          "grid w-full items-start gap-6 transition-opacity lg:grid-cols-2",
          isLoading && "opacity-50",
        )}
      >
        <VerifiedAccountList networkId={networkId} cursor={cursors.account} outcome={accounts} />
        <VerifiedNoteList networkId={networkId} cursor={cursors.note} outcome={notes} />
      </div>
    </main>
  );
}

// The lists report their own failures. What gets here is a page whose loader
// didn't answer, such as a switch of network while the viewer can't be reached:
// the form needs nothing from it.
export function ErrorBoundary() {
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col items-center gap-10 px-4 py-10 sm:px-6">
      <BrowseForm />
      <p role="alert" className="text-center text-sm text-muted-foreground">
        The recently verified accounts and notes could not be loaded right now. Please try again in
        a minute.
      </p>
    </main>
  );
}
