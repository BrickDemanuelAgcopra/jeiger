# `apps/api/src/migrations`

Versioned, reversible TypeORM migrations (ADR-001). Each table arrives with the
module that owns it; P05 · TASK-005 shipped the runner, and P07 · TASK-007
shipped the first schema — `config` and `admin_audit`.

| Migration                                 | Tables                                                          | Task           |
| ----------------------------------------- | --------------------------------------------------------------- | -------------- |
| `1789000000000-CreateConfigAndAdminAudit` | `config`, `admin_audit` (append-only triggers, seeded defaults) | P07 · TASK-007 |

Entities must be listed in `src/infra/database/entity-registry.ts` before
`db:migrate:generate` can see them: TypeORM builds metadata from
`options.entities`, and a missing entry generates a migration against half a
schema.

- Generate: `pnpm --filter api db:migrate:generate src/migrations/<Name>`
- Apply: `pnpm --filter api db:migrate`
- Revert the last one: `pnpm --filter api db:migrate:revert`

`synchronize` is forbidden in every environment, so a schema change that is not
in this folder does not exist. Migrations refuse to run against a non-local
`DATABASE_URL` unless `ALLOW_REMOTE_MIGRATIONS=true`
(`src/infra/database/migration-target.guard.ts`).
