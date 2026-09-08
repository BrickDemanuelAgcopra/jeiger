/**
 * The role and permission catalogue, as rows (`CFG-2`).
 *
 * One function with two callers, exactly as `insertConfigDefaults` and
 * `insertFlagDefaults` have:
 *
 *  - the **migration** that creates the tables seeds them, so a freshly migrated
 *    database has all thirty roles and the full matrix;
 *  - **`pnpm db:seed`** applies it again, so a role or permission added to the
 *    catalogue after that migration reaches existing databases without a
 *    migration of its own.
 *
 * **Unlike the config and flag seeders, this one is an upsert — and that
 * inversion is the point.** Those two use `DO NOTHING` because their rows are
 * *administrator* decisions a redeploy must never revert. These rows are not:
 * the catalogue in `@jeiger/contracts` is the truth, `/admin/roles` offers no
 * write, and the tables exist so that an auditor with `psql` and no TypeScript
 * can answer "what does Trust & Safety let somebody do". A copy that could
 * drift from the catalogue would answer that question wrongly, which is worse
 * than not having it. So every deploy restates the matrix.
 *
 * What a redeploy never touches is `user_roles` — *who* holds a role, which is
 * the administrator decision here, and the one `admin_audit` records.
 */

import { PERMISSIONS, ROLES } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../seed/config-defaults.js';

/** How many rows the catalogue produces — asserted by the seeder's test. */
export const RBAC_ROLE_COUNT = ROLES.length;
export const RBAC_PERMISSION_COUNT = PERMISSIONS.length;
export const RBAC_MATRIX_CELL_COUNT = ROLES.reduce(
  (total, role) => total + role.permissions.length,
  0,
);

/**
 * Write the catalogue.
 *
 * Three statements and no loop: a migration's transaction on a slow link is not
 * the place for four hundred round-trips, and the matrix only grows.
 */
export async function insertRbacDefaults(executor: ParameterisedQuery): Promise<void> {
  await insertPermissions(executor);
  await insertRoles(executor);
  await syncMatrix(executor);
}

async function insertPermissions(executor: ParameterisedQuery): Promise<void> {
  await executor.query(
    // `scopes` arrives as a comma-joined string and is split in SQL. A
    // `text[][]` parameter cannot express one row with one scope beside another
    // with two — PostgreSQL's multidimensional arrays are rectangular, and
    // `unnest` would flatten them into a single list besides.
    `INSERT INTO permissions (key, label, description, mutating, scopes, created_at)
     SELECT key, label, description, mutating, string_to_array(scopes, ','), now()
       FROM unnest($1::text[], $2::text[], $3::text[], $4::boolean[], $5::text[])
              AS t(key, label, description, mutating, scopes)
     ON CONFLICT (key) DO UPDATE
        SET label = EXCLUDED.label,
            description = EXCLUDED.description,
            mutating = EXCLUDED.mutating,
            scopes = EXCLUDED.scopes`,
    [
      PERMISSIONS.map((entry) => entry.key),
      PERMISSIONS.map((entry) => entry.label),
      PERMISSIONS.map((entry) => entry.description),
      PERMISSIONS.map((entry) => entry.mutating),
      PERMISSIONS.map((entry) => entry.scopes.join(',')),
    ],
  );
}

async function insertRoles(executor: ParameterisedQuery): Promise<void> {
  await executor.query(
    `INSERT INTO roles (key, scope, label, description, created_at, updated_at)
     SELECT key, scope, label, description, now(), now()
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
              AS t(key, scope, label, description)
     ON CONFLICT (key) DO UPDATE
        SET scope = EXCLUDED.scope,
            label = EXCLUDED.label,
            description = EXCLUDED.description,
            updated_at = now()`,
    [
      ROLES.map((entry) => entry.key),
      ROLES.map((entry) => entry.scope),
      ROLES.map((entry) => entry.label),
      ROLES.map((entry) => entry.description),
    ],
  );
}

/**
 * Make `role_permissions` say exactly what the catalogue says.
 *
 * Two statements rather than a delete-then-insert of the whole table: removing
 * every row first would leave a window — inside the transaction, but visible to
 * a `REPEATABLE READ` reader that started before it — in which no role grants
 * anything. Deleting only the cells the catalogue no longer contains, and
 * inserting only the ones it has gained, never passes through a state where a
 * role is empty.
 */
async function syncMatrix(executor: ParameterisedQuery): Promise<void> {
  const roleKeys: string[] = [];
  const permissionKeys: string[] = [];
  for (const role of ROLES) {
    for (const permission of role.permissions) {
      roleKeys.push(role.key);
      permissionKeys.push(permission);
    }
  }

  await executor.query(
    `INSERT INTO role_permissions (role_id, permission_key, created_at)
     SELECT r.id, t.permission_key, now()
       FROM unnest($1::text[], $2::text[]) AS t(role_key, permission_key)
       JOIN roles r ON r.key = t.role_key
     ON CONFLICT (role_id, permission_key) DO NOTHING`,
    [roleKeys, permissionKeys],
  );

  // Anything the catalogue has dropped. Scoped to the seeded roles by the join,
  // so a row for a role this catalogue does not know about is left alone rather
  // than deleted by a deploy running an older build.
  await executor.query(
    `DELETE FROM role_permissions rp
      USING roles r
      WHERE r.id = rp.role_id
        AND r.key = ANY($1::text[])
        AND NOT EXISTS (
          SELECT 1
            FROM unnest($1::text[], $2::text[]) AS t(role_key, permission_key)
           WHERE t.role_key = r.key
             AND t.permission_key = rp.permission_key
        )`,
    [roleKeys, permissionKeys],
  );
}
