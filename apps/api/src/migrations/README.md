# `apps/api/src/migrations`

Versioned, reversible TypeORM migrations (ADR-001). Empty by design after
P05 · TASK-005: the data layer ships the runner, not the schema. Each table
arrives with the module that owns it, starting with `config` and `admin_audit`
in P07 · TASK-007.

- Generate: `pnpm --filter api db:migrate:generate src/migrations/<Name>`
- Apply: `pnpm --filter api db:migrate`
- Revert the last one: `pnpm --filter api db:migrate:revert`

`synchronize` is forbidden in every environment, so a schema change that is not
in this folder does not exist. Migrations refuse to run against a non-local
`DATABASE_URL` unless `ALLOW_REMOTE_MIGRATIONS=true`
(`src/infra/database/migration-target.guard.ts`).
