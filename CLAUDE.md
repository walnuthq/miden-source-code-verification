# Area guides

Before working in one of these areas, read its file in `docs/claude/`. Their rules aren't loaded otherwise.

| Working on                                                                                                                   | Read                     |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Skills (`.agents/skills`, `.claude/skills`, `skills-lock.json`), `npx skills`                                                | `skills.md`              |
| `apps/api-registry/src/db/schema.ts`, its `drizzle/` migrations, relational queries, `drizzle-kit` bumps                     | `database-migrations.md` |
| A new per-package registry column that the web-viewer reads, admin routes, `ADMIN_TOKEN`                                     | `registry-backfill.md`   |
| Writing or running the api-compile and api-registry suites, fixtures (`packages/test-utils`), which network a test may touch | `testing.md`             |
| After a merge: checking a deploy or an api-compile container rollout, anything that touches production                       | `deploys.md`             |
| Running api-compile or api-registry on the host, checking UI changes, `cf dev` in `apps/*-cloudflare`                        | `local-development.md`   |
| Bumping dependencies, pnpm or `packageManager`                                                                               | `dependency-bumps.md`    |

# Rules that bite outside their area

- The Node packages run their TypeScript on Node 26 directly, with no tsx, and `tsc` rewrites `.ts` imports to `.js` on build, so their relative imports end in `.ts`, which oxlint requires (`import/extensions`, scoped in `.oxlintrc.json`).
- The api-compile suite tests whatever listens on `localhost:8080`, normally the docker compose stack, and the api-registry suite runs the registry in process but calls that same api-compile: rebuild it (`docker compose up -d --build`) before testing an api-compile change, or they test the old image. No suite reads the compose registry.
- Check web-viewer and web-verifier changes against their dev servers (`pnpm --filter ./apps/<app> dev`), not by rebuilding the compose images: a UI change needs no container rebuild. Rebuild api-compile or api-registry for a server change, as above; for api-compile that includes its Rust crates (`apps/api-compile/crates`).

## Agent skills

Run `/mattpocock-skills:code-review main` (not the built-in `/code-review`) before handing a PR to the user; it reviews against `CODING_STANDARDS.md`. Commit first: the plugin's version (1.3.1) reviews only committed changes.

### Issue tracker

GitHub Issues on `walnuthq/miden-source-code-verification`, via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`. A spec lives in `spec/` while it is being built; once shipped, its decisions move to an ADR and it is deleted.
