# @jeiger/contracts

Shared zod schemas, FeatureKey enum, domain-event envelopes.

**Status:** placeholder. Scaffolded empty by **P01 · TASK-001** so the workspace graph installs and lints.
**Implemented by:** **P03 · TASK-003** — see `docs/IMPLEMENTATION_PLAN.md`.

## Scripts

| Script                                      | What it does                                         |
| ------------------------------------------- | ---------------------------------------------------- |
| `pnpm --filter @jeiger/contracts lint`      | oxlint over `src` (ADR-008)                          |
| `pnpm --filter @jeiger/contracts typecheck` | `tsc --noEmit` against `tsconfig.base.json`          |
| `pnpm --filter @jeiger/contracts test`      | Placeholder — no tests until the implementing prompt |
