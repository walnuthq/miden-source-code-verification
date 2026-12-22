# Agent skills

Only skills tied to this repo's code live here: `shadcn` (patched) and `drizzle` (follows the installed version). General ones live at user level, so don't vendor them here again: agent-browser, cf-cli, find-skills, improve and wrangler in `~/.claude/skills`, and mattpocock/skills as the `mattpocock-skills@claude-plugins-official` plugin, whose skills are named `mattpocock-skills:<name>`.

Project skills are vendored in `.agents/skills/` and pinned by `skills-lock.json`, managed with the `skills` CLI (`npx skills add|update|remove`); `.claude/skills/` links to them. The `drizzle` skill comes with `node_modules` and isn't committed: pnpm links it and lists the link in a `# pnpm` block of the tracked `.claude/skills/.gitignore`, so commit that file if an install changes it. Personal settings go in `.claude/settings.local.json` or `CLAUDE.local.md`, both ignored.

- Add skills with `npx skills add <source> -s <name> -y` and no `-a`: that puts one copy in `.agents/skills` (read by Codex and Copilot) and links it from `.claude/skills`. `-a claude-code` copies it into `.claude/skills` instead.
- When adding a skill from a new source, add its license to `.agents/THIRD_PARTY_LICENSES/`.
- The shadcn skill is patched: its `SKILL.md` runs `npx shadcn@latest info --json -c packages/ui`, with a note to always pass `-c packages/ui`. From the repo root the CLI fails with `monorepo_root` and the skill won't load. `npx skills update` reverts the patch: re-apply it, and don't add a root `components.json` instead.
