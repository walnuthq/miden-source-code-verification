import { VISITOR_ADDRESS_HEADER } from "@/lib/constants.server";

// The address of the visitor who sent `request`, or null where the platform
// doesn't say it in a header a visitor can't forge.
export const visitorAddressOf = (request: Request): string | null =>
  (VISITOR_ADDRESS_HEADER && request.headers.get(VISITOR_ADDRESS_HEADER)) || null;
