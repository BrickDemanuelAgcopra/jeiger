/**
 * `EVENT_TYPE_RULES` as `event_type_rules` rows — an **upsert**, like RBAC's.
 *
 * `config`, `feature_flags` and `plans` are seeded `DO NOTHING`, because their
 * rows are administrator decisions a redeploy must not overwrite. This table is
 * the other kind: the catalogue in `@jeiger/contracts` *is* the rule, and the
 * table exists so an auditor with `psql` reads the same matrix the code
 * enforces — the argument `insertRbacDefaults` makes for `roles`. So every
 * deploy rewrites it from the catalogue, and a kind removed from the catalogue
 * is removed from the table.
 *
 * Two callers, as the other seeders have: the migration that creates the table,
 * and `pnpm db:seed`, so a kind added after that migration reaches an existing
 * database without another one.
 */

import { EVENT_TYPE_RULES } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../config/seed/config-defaults.js';

/** How many rows the catalogue produces — asserted by the seeder's test. */
export const EVENT_TYPE_RULE_COUNT = EVENT_TYPE_RULES.length;

export async function upsertEventTypeRules(executor: ParameterisedQuery): Promise<void> {
  await executor.query(
    `INSERT INTO event_type_rules (type, feature_key, flag_key, updated_at)
     SELECT type, feature_key, NULLIF(flag_key, ''), now()
       FROM unnest($1::text[], $2::text[], $3::text[]) AS t(type, feature_key, flag_key)
     ON CONFLICT (type) DO UPDATE
        SET feature_key = EXCLUDED.feature_key,
            flag_key = EXCLUDED.flag_key,
            updated_at = now()`,
    [
      EVENT_TYPE_RULES.map((rule) => rule.type),
      EVENT_TYPE_RULES.map((rule) => rule.featureKey),
      // `''` rather than `null` in the array: a `text[]` parameter with nulls is
      // legal, but `NULLIF` keeps the one statement readable in either driver.
      EVENT_TYPE_RULES.map((rule) => rule.flagKey ?? ''),
    ],
  );

  await executor.query(`DELETE FROM event_type_rules WHERE NOT (type = ANY($1::text[]))`, [
    EVENT_TYPE_RULES.map((rule) => rule.type),
  ]);
}
