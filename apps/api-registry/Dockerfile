# syntax=docker/dockerfile:1

# api-registry is a pnpm workspace package, so the build context is the monorepo
# root (it needs pnpm-lock.yaml + the workspace manifests). See the root
# .dockerignore for what is excluded from the context.

FROM node:26-slim AS base
ENV PNPM_HOME="/pnpm" \
    PATH="/pnpm:$PATH" \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Node 25+ no longer bundles corepack, so install it from npm (pinned). It
# pins pnpm via the root package.json "packageManager" field and checks its hash.
RUN npm install -g corepack@0.36.0 && corepack enable
WORKDIR /repo

# --- Build stage: install workspace deps, compile TS, prune to prod ---
FROM base AS build
COPY . .
# Install only what api-registry needs (and its workspace deps), with a cached store.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter=miden-source-code-verification-api-registry...
# Compile TypeScript -> dist/ (tsc rewrites the .ts import extensions to .js).
# The trailing `...` also builds api-registry's workspace deps (e.g. the utils
# package) first, so their JS exists in dist/. Production runs on plain `node`,
# which cannot type-strip the raw .ts these packages ship for dev (that is the
# ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING error); the built JS is what the
# package's default export condition resolves to at runtime.
RUN pnpm --filter=miden-source-code-verification-api-registry... build
# Produce a self-contained, production-only bundle (no workspace symlinks).
# No --legacy: pnpm 12's legacy deploy stages paths through /repo/node_modules,
# and renaming a directory that lives in a lower image layer fails on overlayfs
# with EXDEV ("Invalid cross-device link"). The modern deploy reads the shared
# workspace lockfile and writes only to /prod, so it is unaffected.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm deploy --filter=miden-source-code-verification-api-registry --prod /prod/api-registry

# --- Runtime stage: minimal image with just the built app + prod deps ---
FROM base AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /prod/api-registry .
# The migrations (MIGRATIONS_DIR defaults to ./drizzle), which the server
# applies to its SQLite file as it starts.
COPY --from=build --chown=node:node /repo/apps/api-registry/drizzle ./drizzle
# The database's directory (see DATABASE_PATH) and the default MASP store (see
# MASP_STORAGE_DIR). Created here, owned by `node`, so a fresh named volume
# mounted over either inherits a writable directory.
ENV DATABASE_PATH=/data/db/registry.sqlite
RUN mkdir -p /data/db /data/masp && chown node:node /data/db /data/masp
USER node
EXPOSE 8081
CMD ["node", "dist/src/server.js"]
