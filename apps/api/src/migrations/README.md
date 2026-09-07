# `apps/api/src/migrations`

Versioned, reversible TypeORM migrations (ADR-001). Each table arrives with the
module that owns it; P05 · TASK-005 shipped the runner, and P07 · TASK-007
shipped the first schema — `config` and `admin_audit`.

| Migration                                        | Tables                                                                                        | Task           |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------- | -------------- |
| `1789000000000-CreateConfigAndAdminAudit`        | `config`, `admin_audit` (append-only triggers, seeded defaults)                               | P07 · TASK-007 |
| `1789000100000-CreateFeatureFlagsAndExperiments` | `feature_flags` (seeded off)                                                                  | P08 · TASK-008 |
| `1789000200000-CreateNotificationTables`         | `notification_templates`, `notification_preferences`, `suppression_list`, `inbox_items`       | P09 · TASK-009 |
| `1789000300000-CreateIdentityTables`             | `users`, `user_credentials`, `user_devices`, `user_sessions`, `refresh_tokens`, `user_tokens` | P10 · TASK-010 |
| `1789000400000-CreatePhoneOauthAndProfiles`      | `users.email_*` nullable under an either-or CHECK; `user_identities`; `profiles`              | P11 · TASK-011 |

Reverts run newest first, and for these two that is a requirement rather than a
convention: `user_identities` and `profiles` reference `users`, so P10's `down()`
cannot precede P11's. P11's own `down()` refuses outright while any account has
no email address — `users.email_index` becomes `NOT NULL` again, and deleting
accounts to make that possible is not a decision a migration may take.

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
