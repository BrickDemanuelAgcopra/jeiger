# @jeiger/admin

Super Admin console (Next.js).

**Status:** placeholder. Scaffolded empty by **P01 · TASK-001** so the workspace graph installs and lints.
**Implemented by:** **P31 · TASK-031** — see `docs/IMPLEMENTATION_PLAN.md`.

## Scripts

| Script                                  | What it does                                         |
| --------------------------------------- | ---------------------------------------------------- |
| `pnpm --filter @jeiger/admin lint`      | oxlint over `src` (ADR-008)                          |
| `pnpm --filter @jeiger/admin typecheck` | `tsc --noEmit` against `tsconfig.base.json`          |
| `pnpm --filter @jeiger/admin test`      | Placeholder — no tests until the implementing prompt |
