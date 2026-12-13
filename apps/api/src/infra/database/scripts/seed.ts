/* oxlint-disable no-await-in-loop -- seeders run in registration order because a
   later one may depend on rows an earlier one inserted. */
/**
 * `pnpm --filter api db:seed` — insert reference data.
 *
 * Seed data belongs to the module that owns the table. P16 added the two the
 * requirements actually enumerate — `TAX-3`'s eleven attribute families and
 * `PROF-3`'s thirty profile fields — and deliberately did **not** add the nine
 * content catalogs, because no design document names a single prompt, interest
 * or report reason and seeding one would be shipping product copy as behaviour.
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
  PROFILE_FIELD_SEED_COUNT,
  insertProfileFieldDefaults,
} from '../../../modules/profile/seed/profile-field-defaults.js';
import {
  ATTRIBUTE_GROUP_COUNT,
  insertAttributeGroupDefaults,
} from '../../../modules/taxonomy/seed/attribute-group-defaults.js';
import {
  YELP_ATTRIBUTE_COUNT,
  insertYelpAttributeDefaults,
} from '../../../modules/taxonomy/seed/yelp-attribute-defaults.js';
import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
  TEMPLATE_COUNT,
} from '../../../modules/notification/seed/notification-template-defaults.js';
import {
  EVENT_TYPE_RULE_COUNT,
  upsertEventTypeRules,
} from '../../../modules/event/seed/event-type-rule-defaults.js';
import {
  COST_SHARE_SCHEME_COUNT,
  insertCostShareSchemeDefaults,
} from '../../../modules/costshare/schemes/scheme-defaults.js';
import {
  PRODUCT_TYPE_COUNT,
  insertProductTypeDefaults,
} from '../../../modules/business/products/seed/product-type-defaults.js';
import {
  PRODUCT_TYPE_PERMIT_COUNT,
  insertProductTypePermitDefaults,
} from '../../../modules/business/products/seed/product-type-permit-defaults.js';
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
    // P43 · `EVT-1`. An upsert, for the reason RBAC's is: the catalogue is the
    // rule and the table is its read model for an auditor and P55's console.
    name: `event type rules, ${EVENT_TYPE_RULE_COUNT} kinds (EVT-1)`,
    run: async (dataSource) => {
      await upsertEventTypeRules(dataSource.manager);
    },
  },
  {
    // P45 · `CS-1`, `CS-2`. `DO NOTHING`, like config and flags: whether a
    // scheme is offered, where and behind what is an administrator's decision.
    name: `cost-share schemes, ${COST_SHARE_SCHEME_COUNT} catalogued (CS-1, CS-2)`,
    run: async (dataSource) => {
      await insertCostShareSchemeDefaults(dataSource.manager);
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
      // A row seeded before its prompt wrote the copy, and never edited since.
      await fillTemplatePlaceholders(dataSource.manager);
    },
  },
  {
    // The eleven families TAX-3 enumerates.
    name: `attribute groups, ${ATTRIBUTE_GROUP_COUNT} families (TAX-3)`,
    run: async (dataSource) => {
      await insertAttributeGroupDefaults(dataSource.manager);
    },
  },
  {
    // TASK-291 · Yelp's amenities and services, scoped to the business tree.
    // After the groups, which it joins on. Options and links are written only
    // for attributes this run created, so an administrator's edit survives.
    name: `Yelp attributes, ${YELP_ATTRIBUTE_COUNT} amenities and service lists (TAX-3)`,
    run: async (dataSource) => {
      await insertYelpAttributeDefaults(dataSource.manager);
    },
  },
  {
    // TASK-292 · `BIZ-12`: Lazada's product leaves and their fields, linked to
    // the product tree. `DO NOTHING`: an administrator's relabelling survives.
    name: `product types, ${PRODUCT_TYPE_COUNT} with their specification fields (BIZ-12)`,
    run: async (dataSource) => {
      await insertProductTypeDefaults(dataSource.manager);
    },
  },
  {
    // TASK-295 · `BIZ-12` D: which permits each seeded type lists, and whether
    // publishing needs each. After the types, which it joins on. `DO NOTHING`:
    // an administrator's change to `required` survives.
    name: `product type permits, ${PRODUCT_TYPE_PERMIT_COUNT} rows (BIZ-12)`,
    run: async (dataSource) => {
      await insertProductTypePermitDefaults(dataSource.manager);
    },
  },
  {
    // Thirty rows carrying PROF-2's four stated limits. Their option lists
    // arrive empty, for the reason in the file header.
    name: `profile fields, ${PROFILE_FIELD_SEED_COUNT} catalogued (PROF-3)`,
    run: async (dataSource) => {
      await insertProfileFieldDefaults(dataSource.manager);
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
