import { index, type RouteConfig, route } from "@react-router/dev/routes";

// Both verified resource kinds are one page, so one route file serves both
// URLs; each registration needs its own id. The same goes for the pages by root,
// whose URLs have one segment more than those by ID.
export default [
  index("routes/home.tsx"),
  route(":networkId/verified-accounts/:accountId", "routes/verified-resource.tsx", {
    id: "verified-account",
  }),
  route(":networkId/verified-notes/:noteId", "routes/verified-resource.tsx", {
    id: "verified-note",
  }),
  route(":networkId/verified-accounts/code/:code", "routes/verified-root.tsx", {
    id: "verified-account-code",
  }),
  route(":networkId/verified-notes/script/:script", "routes/verified-root.tsx", {
    id: "verified-note-script",
  }),
  route("packages/:commitment", "routes/package.tsx"),
] satisfies RouteConfig;
