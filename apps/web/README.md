# @jeiger/web

Consumer web app (Next.js).

**Status:** placeholder. Scaffolded empty by **P01 · TASK-001** so the workspace graph installs and lints.
**Implemented by:** **P28 · TASK-028** — see `docs/IMPLEMENTATION_PLAN.md`.

## Scripts

| Script                                | What it does                                         |
| ------------------------------------- | ---------------------------------------------------- |
| `pnpm --filter @jeiger/web lint`      | oxlint over `src` (ADR-008)                          |
| `pnpm --filter @jeiger/web typecheck` | `tsc --noEmit` against `tsconfig.base.json`          |
| `pnpm --filter @jeiger/web test`      | Placeholder — no tests until the implementing prompt |
