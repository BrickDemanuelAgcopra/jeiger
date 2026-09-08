/* oxlint-disable no-await-in-loop -- seeders run in registration order because a
   later one may depend on rows an earlier one inserted. */
/**
 * `pnpm --filter api db:seed` — insert reference data.
 *
 * Seed data belongs to the module that owns the table, so the taxonomy catalogs
 * (P16) add their seeder here when they add their schema. Seeding rows for
 * tables that do not exist yet would be inventing requirements.
 *
 * Every seeder must be idempotent — `db:seed` is run repeatedly against the
 * same local database and as a post-deploy step in staging.
 *
 * The `config` seeder deliberately overlaps with the migration that created the
 * table: the migration seeds the catalogue as it stood then, and this re-applies
 * anything added since, so a new `CONFIG_KEYS` entry reaches existing databases
 * without a migration of its own. Both call the same `insertConfigDefaults`, and
 * both leave an administrator's value alone.
 */

import type { DataSource } from 'typeorm';

import { insertConfigDefaults } from '../../../modules/config/seed/config-defaults.js';
import {
  RBAC_PERMISSION_COUNT,
  RBAC_ROLE_COUNT,
  insertRbacDefaults,
} from '../../../modules/config/rbac/seed/rbac-defaults.js';
import {
  PLAN_COUNT,
  insertPlanDefaults,
} from '../../../modules/entitlement/plans/seed/plan-defaults.js';
import { insertFlagDefaults } from '../../../modules/flags/seed/flag-defaults.js';
import {
  insertTemplateDefaults,
  TEMPLATE_COUNT,
} from '../../../modules/notification/seed/notification-template-defaults.js';
import { runDatabaseCli } from './run-cli.js';

export interface Seeder {
  readonly name: string;
  run(dataSource: DataSource): Promise<void>;
}

export const SEEDERS: readonly Seeder[] = [
  {
    name: 'config defaults (CFG-1)',
    run: async (dataSource) => {
      await insertConfigDefaults(dataSource.manager);
    },
  },
  {
    // Unlike the other three, this one is an **upsert**: the catalogue is the
    // truth and the tables exist so an auditor with `psql` can read the matrix.
    // What it never touches is `user_roles` — who holds a role is the
    // administrator decision here, and the one `admin_audit` records.
    name: `RBAC: ${RBAC_ROLE_COUNT} roles, ${RBAC_PERMISSION_COUNT} permissions (CFG-2)`,
    run: async (dataSource) => {
      await insertRbacDefaults(dataSource.manager);
    },
  },
  {
    name: 'feature flags, all off (FLAG-1)',
    run: async (dataSource) => {
      await insertFlagDefaults(dataSource.manager);
    },
  },
  {
    // `DO NOTHING`, like config and flags and unlike RBAC: a plan's price,
    // status and eligibility are commercial decisions, and a seeder that
    // restored the catalogue's blanks on every deploy would un-sell a product.
    // It writes no `entitlements` rows at all — the matrix is an administrator
    // decision (PRD §12 question 33).
    name: `plans, ${PLAN_COUNT} catalogued and unpriced (PLAN-1)`,
    run: async (dataSource) => {
      await insertPlanDefaults(dataSource.manager);
    },
  },
  {
    name: `notification templates, ${TEMPLATE_COUNT} catalogued (NOT-1)`,
    run: async (dataSource) => {
      await insertTemplateDefaults(dataSource.manager);
    },
  },
];

await runDatabaseCli('db:seed', async (dataSource) => {
  if (SEEDERS.length === 0) {
    console.log('db:seed: no seeders registered yet.');
    return;
  }
  for (const seeder of SEEDERS) {
    await seeder.run(dataSource);
    console.log(`db:seed: ran ${seeder.name}`);
  }
});
