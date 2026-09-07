/**
 * The catalogue as `feature_flags` rows, all off.
 *
 * P08 is explicit — "Seed flags **off**" — and PDD §19 step 1 depends on it:
 * Phase 1 ships with `date_events`, `rps_challenge` and `gift_this` disabled and
 * `masonry_home_v2` waiting to be dialled from 10% to 100%. A flag that arrived
 * enabled by default would release a feature on the deploy that added it, which
 * is the exact thing flags exist to prevent (CLAUDE.md: "new capabilities ship
 * behind flags defaulting off").
 *
 * One function with two callers, as `insertConfigDefaults` has:
 *
 *  - the **migration** that creates the table seeds it, so a freshly migrated
 *    database has all twenty flags visible in the flag manager;
 *  - **`pnpm db:seed`** applies it again, so a flag added to the catalogue after
 *    that migration reaches existing databases without a migration of its own.
 *
 * Both are idempotent through `ON CONFLICT (key) DO NOTHING`. That is
 * `DO NOTHING` rather than an upsert for a reason worth stating plainly: a
 * seeder that "restored defaults" on every deploy would switch off a feature the
 * business had just released, on the next rolling update, silently.
 */

import { FLAG_DEFAULT_RECORD, FLAG_KEYS } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../config/seed/config-defaults.js';

export interface FlagDefaultRow {
  readonly key: string;
  readonly state: string;
  readonly rolloutPct: number;
  readonly targeting: unknown;
}

/** Every catalogued flag, at its shipped default. */
export function flagDefaultRows(): FlagDefaultRow[] {
  return FLAG_KEYS.map((definition) => ({
    key: definition.key,
    state: FLAG_DEFAULT_RECORD.state,
    rolloutPct: FLAG_DEFAULT_RECORD.rolloutPct,
    targeting: FLAG_DEFAULT_RECORD.targeting,
  }));
}

/**
 * Insert the defaults, leaving any existing row alone.
 *
 * One statement with an `unnest`, like the config seeder: twenty round-trips
 * inside a migration's transaction is twenty chances for the pre-deploy job to
 * time out on a slow link, and the catalogue only grows.
 */
export async function insertFlagDefaults(executor: ParameterisedQuery): Promise<void> {
  const rows = flagDefaultRows();
  if (rows.length === 0) return;

  await executor.query(
    `INSERT INTO feature_flags (key, state, rollout_pct, targeting_json, updated_by, updated_at)
     SELECT key, state, rollout_pct, targeting_json::jsonb, NULL, now()
       FROM unnest($1::text[], $2::text[], $3::smallint[], $4::text[])
              AS t(key, state, rollout_pct, targeting_json)
     ON CONFLICT (key) DO NOTHING`,
    [
      rows.map((row) => row.key),
      rows.map((row) => row.state),
      rows.map((row) => row.rolloutPct),
      // Serialised here rather than passed as objects, for the same reason as
      // the config seeder: `text[]` of JSON documents is the one shape that
      // survives `pg`'s type inference for every value a rule can hold.
      rows.map((row) => JSON.stringify(row.targeting)),
    ],
  );
}
