/**
 * The eleven attribute families as `attribute_groups` rows (`TAX-3`).
 *
 * `TAX-3` enumerates them — "amenities, services, payment methods,
 * accessibility, parking, Wi-Fi, pet, tipping, ambience, dietary, price level"
 * — so the groups are seeded. Their **attributes and options are not**, because
 * no document names one: "Amenities" is a requirement, "Outdoor seating" is
 * product copy, and a seeder that invented the second would ship an answer to a
 * question nobody asked. An administrator writes them through
 * `/admin/attribute-groups`, the same way notification copy is written.
 *
 * One function with two callers, as `insertConfigDefaults` has:
 *
 *  - the **migration** that creates the table seeds it, so a freshly migrated
 *    database opens the attribute manager with eleven groups rather than a
 *    blank page;
 *  - **`pnpm db:seed`** applies it again, so a family added to the catalogue
 *    later reaches existing databases without a migration of its own.
 *
 * `ON CONFLICT (key) DO NOTHING` rather than an upsert, for the reason the flag
 * seeder states: a seeder that restored defaults on every deploy would undo an
 * administrator's relabelling on the next rolling update, silently.
 */

import { ATTRIBUTE_GROUP_SEED } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../config/seed/config-defaults.js';

/** How many groups the seed writes — used in the `db:seed` log line. */
export const ATTRIBUTE_GROUP_COUNT = ATTRIBUTE_GROUP_SEED.length;

export async function insertAttributeGroupDefaults(executor: ParameterisedQuery): Promise<void> {
  await executor.query(
    `INSERT INTO attribute_groups (key, label, description, position, status, created_at, updated_at)
     SELECT key, label, NULL, position, 'active', now(), now()
       FROM unnest($1::text[], $2::text[], $3::int[]) AS t(key, label, position)
     ON CONFLICT (key) DO NOTHING`,
    [
      ATTRIBUTE_GROUP_SEED.map((group) => group.key),
      ATTRIBUTE_GROUP_SEED.map((group) => group.label),
      // Position is the order `TAX-3` lists them in, so the console reads like
      // the requirement.
      ATTRIBUTE_GROUP_SEED.map((_group, index) => index),
    ],
  );
}
