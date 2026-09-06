# @jeiger/api

JEIGER REST/WebSocket API (NestJS modular monolith).

**Status:** placeholder. Scaffolded empty by **P01 · TASK-001** so the workspace graph installs and lints.
**Implemented by:** **P04 · TASK-004** — see `docs/IMPLEMENTATION_PLAN.md`.

## Scripts

| Script                                | What it does                                         |
| ------------------------------------- | ---------------------------------------------------- |
| `pnpm --filter @jeiger/api lint`      | oxlint over `src` (ADR-008)                          |
| `pnpm --filter @jeiger/api typecheck` | `tsc --noEmit` against `tsconfig.base.json`          |
| `pnpm --filter @jeiger/api test`      | Placeholder — no tests until the implementing prompt |
