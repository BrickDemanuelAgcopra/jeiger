# @jeiger/config

Shared tsconfig, oxlint, prettier and tailwind presets; env schema.

**Status:** placeholder. Scaffolded empty by **P01 · TASK-001** so the workspace graph installs and lints.
**Implemented by:** **P02 · TASK-002** — see `docs/IMPLEMENTATION_PLAN.md`.

## Scripts

| Script                                   | What it does                                         |
| ---------------------------------------- | ---------------------------------------------------- |
| `pnpm --filter @jeiger/config lint`      | oxlint over `src` (ADR-008)                          |
| `pnpm --filter @jeiger/config typecheck` | `tsc --noEmit` against `tsconfig.base.json`          |
| `pnpm --filter @jeiger/config test`      | Placeholder — no tests until the implementing prompt |
