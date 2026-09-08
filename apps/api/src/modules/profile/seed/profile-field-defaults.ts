/**
 * The catalogue as `profile_fields` rows (`PROF-3`).
 *
 * Thirty rows, every one named by feature map §2, carrying `PROF-2`'s four
 * stated limits — intentions 2, prompts 3, Opening Moves 3, Spotify 10 — and
 * the one region rule the feature map states (Opening Moves in `CA`).
 *
 * What it does **not** write is any of the answers those fields offer. The
 * option lists arrive empty, because no design document enumerates a gender, a
 * drinking habit or an ethnicity, and several of those lists are legal
 * decisions in some jurisdictions. `premium` arrives false everywhere, on the
 * `entitlements` precedent (PRD §12 question 33): which fields cost money to
 * filter on is a pricing decision and a seeder that guessed would be a price
 * nobody agreed.
 *
 * One function with two callers, like every other seeder here: the migration
 * that creates the table, and `pnpm db:seed` so a field added to the catalogue
 * later reaches an existing database. `ON CONFLICT (key) DO NOTHING` — an
 * upsert would restore the catalogue's blanks over an administrator's option
 * list on the next deploy.
 */

import { PROFILE_FIELDS } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../config/seed/config-defaults.js';

/** How many fields the seed writes — used in the `db:seed` log line. */
export const PROFILE_FIELD_SEED_COUNT = PROFILE_FIELDS.length;

export async function insertProfileFieldDefaults(executor: ParameterisedQuery): Promise<void> {
  if (PROFILE_FIELDS.length === 0) return;

  await executor.query(
    `INSERT INTO profile_fields (
       key, type, label, section, required, filterable, premium, rec_signal,
       visibility_default, max_selections, unit, options_json, region_rules_json,
       position, status, updated_by, created_at, updated_at
     )
     SELECT key, type, label, section, required, filterable, premium, rec_signal,
            visibility_default, max_selections, unit, options_json::jsonb,
            region_rules_json::jsonb, position, 'active', NULL, now(), now()
       FROM unnest(
              $1::text[], $2::text[], $3::text[], $4::text[],
              $5::boolean[], $6::boolean[], $7::boolean[], $8::boolean[],
              $9::text[], $10::int[], $11::text[], $12::text[], $13::text[], $14::int[]
            ) AS t(key, type, label, section, required, filterable, premium, rec_signal,
                   visibility_default, max_selections, unit, options_json,
                   region_rules_json, position)
     ON CONFLICT (key) DO NOTHING`,
    [
      PROFILE_FIELDS.map((entry) => entry.key),
      PROFILE_FIELDS.map((entry) => entry.type),
      PROFILE_FIELDS.map((entry) => entry.label),
      PROFILE_FIELDS.map((entry) => entry.section),
      PROFILE_FIELDS.map((entry) => entry.required),
      PROFILE_FIELDS.map((entry) => entry.filterable),
      PROFILE_FIELDS.map((entry) => entry.premium),
      PROFILE_FIELDS.map((entry) => entry.recSignal),
      PROFILE_FIELDS.map((entry) => entry.visibilityDefault),
      PROFILE_FIELDS.map((entry) => entry.maxSelections),
      PROFILE_FIELDS.map((entry) => entry.unit),
      // Serialised here rather than passed as objects, for the reason the config
      // seeder states: `text[]` of JSON documents is the one shape that
      // survives `pg`'s type inference for every value these columns hold.
      PROFILE_FIELDS.map((entry) => JSON.stringify(entry.options)),
      PROFILE_FIELDS.map((entry) => JSON.stringify(entry.regionRules)),
      // Position is catalogue order, which is feature-map order, so the field
      // manager reads like §2.
      PROFILE_FIELDS.map((_entry, index) => index),
    ],
  );
}
