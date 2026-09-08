/**
 * The RBAC seeder (`CFG-2`).
 *
 * Two things are worth pinning, and both are about the *shape* of the writes
 * rather than their contents — the contents are `@jeiger/contracts`'s catalogue
 * and its own suite asserts them.
 *
 * 1. **It is an upsert, not a `DO NOTHING`.** The config and flag seeders leave
 *    existing rows alone because those rows are administrator decisions. These
 *    rows are not: the catalogue is the truth and the tables exist so an
 *    auditor with psql can read the matrix. A copy that could drift would
 *    answer the auditor's question wrongly.
 *
 * 2. **`role_permissions` is reconciled, never emptied.** A delete-then-insert
 *    of the whole table would pass through a state in which no role grants
 *    anything, which is a state no permission system should ever be in — even
 *    inside a transaction.
 */

import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../../../src/modules/config/seed/config-defaults.js';
import {
  RBAC_MATRIX_CELL_COUNT,
  RBAC_PERMISSION_COUNT,
  RBAC_ROLE_COUNT,
  insertRbacDefaults,
} from '../../../../src/modules/config/rbac/seed/rbac-defaults.js';

interface Recorded {
  readonly sql: string;
  readonly parameters: unknown[];
}

function recorder(): { executor: ParameterisedQuery; statements: Recorded[] } {
  const statements: Recorded[] = [];
  return {
    statements,
    executor: {
      query: async (sql: string, parameters: unknown[] = []) => {
        statements.push({ sql, parameters });
        return undefined;
      },
    },
  };
}

describe('insertRbacDefaults', () => {
  it('writes permissions, roles and the matrix in that order', async () => {
    // Order is load-bearing: `role_permissions` joins `roles` on its key and
    // references `permissions`, so either running first would insert nothing.
    const { executor, statements } = await runSeeder();

    expect(statements).toHaveLength(4);
    expect(statements[0]?.sql).toContain('INSERT INTO permissions');
    expect(statements[1]?.sql).toContain('INSERT INTO roles');
    expect(statements[2]?.sql).toContain('INSERT INTO role_permissions');
    expect(statements[3]?.sql).toContain('DELETE FROM role_permissions');
    void executor;
  });

  it('upserts rather than leaving an existing row alone', async () => {
    const { statements } = await runSeeder();

    expect(statements[0]?.sql).toContain('ON CONFLICT (key) DO UPDATE');
    expect(statements[1]?.sql).toContain('ON CONFLICT (key) DO UPDATE');
  });

  it('sends every catalogued permission with its label, flag and scopes', async () => {
    const { statements } = await runSeeder();
    const [keys, labels, , mutating, scopes] = statementAt(statements, 0).parameters as [
      string[],
      string[],
      string[],
      boolean[],
      string[],
    ];

    expect(keys).toHaveLength(RBAC_PERMISSION_COUNT);
    expect(keys).toHaveLength(PERMISSIONS.length);
    expect(labels[0]).toBe(PERMISSIONS[0]?.label);
    expect(mutating.filter(Boolean).length).toBe(
      PERMISSIONS.filter((entry) => entry.mutating).length,
    );

    // Scopes travel as a comma-joined string and are split in SQL: a `text[][]`
    // parameter cannot express one row with one scope beside another with two.
    expect(scopes.every((entry) => typeof entry === 'string')).toBe(true);
    expect(scopes).toContain('group,network');
  });

  it('sends every catalogued role with its scope', async () => {
    const { statements } = await runSeeder();
    const [keys, scopes] = statementAt(statements, 1).parameters as [string[], string[]];

    expect(keys).toHaveLength(RBAC_ROLE_COUNT);
    expect(keys).toHaveLength(ROLES.length);
    expect(new Set(scopes)).toEqual(new Set(['internal', 'business', 'group', 'network']));
  });

  it('sends one matrix cell per role-permission pair', async () => {
    const { statements } = await runSeeder();
    const [roleKeys, permissionKeys] = statementAt(statements, 2).parameters as [
      string[],
      string[],
    ];

    expect(roleKeys).toHaveLength(RBAC_MATRIX_CELL_COUNT);
    expect(permissionKeys).toHaveLength(RBAC_MATRIX_CELL_COUNT);
    expect(roleKeys.filter((key) => key === 'super_admin')).toHaveLength(PERMISSIONS.length);
  });

  it('reconciles the matrix without ever emptying it', async () => {
    const { statements } = await runSeeder();

    // The delete is scoped by `NOT EXISTS` against the same catalogue arrays,
    // so it removes only the cells the catalogue has dropped.
    expect(statements[3]?.sql).toContain('NOT EXISTS');
    expect(statements[3]?.sql).toContain('r.key = ANY');
    expect(statements[3]?.sql).not.toMatch(/DELETE FROM role_permissions\s*$/u);
  });

  it('leaves `user_roles` untouched', async () => {
    // Who holds a role is the administrator decision here and the one
    // `admin_audit` records; a redeploy must never revert it.
    const { statements } = await runSeeder();
    for (const statement of statements) expect(statement.sql).not.toContain('user_roles');
  });
});

async function runSeeder(): Promise<{ statements: Recorded[]; executor: ParameterisedQuery }> {
  const { executor, statements } = recorder();
  await insertRbacDefaults(executor);
  return { statements, executor };
}

/** The nth recorded statement, or a failure that says which one was missing. */
function statementAt(statements: Recorded[], index: number): Recorded {
  const statement = statements[index];
  if (statement === undefined) throw new Error(`expected a statement at index ${String(index)}`);
  return statement;
}
