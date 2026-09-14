/**
 * Seeds `cost_share_schemes` from `COST_SHARE_SCHEME_DEFAULTS` (`CS-1`, `CS-2`).
 *
 * **`DO NOTHING`, like `config` and `feature_flags`, unlike `event_type_rules`.**
 * A scheme row carries administrator decisions — whether it is offered, where,
 * behind which capability, under what label (feature map §12, "scheme catalog
 * CRUD", "RPS toggle per region/plan"). A seeder that restored the catalogue's
 * values on every deploy would re-enable the RPS Challenge in a region somebody
 * had just switched it off in. It only adds rows that do not exist yet.
 */

import { COST_SHARE_SCHEME_DEFAULTS } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../config/seed/config-defaults.js';

/** How many rows the catalogue produces — asserted by the seeder's test. */
export const COST_SHARE_SCHEME_COUNT = COST_SHARE_SCHEME_DEFAULTS.length;

export async function insertCostShareSchemeDefaults(executor: ParameterisedQuery): Promise<void> {
  await executor.query(
    `INSERT INTO cost_share_schemes (event_type, code, label, position, feature_key)
     SELECT event_type, code, label, position, NULLIF(feature_key, '')
       FROM unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::text[])
            AS t(event_type, code, label, position, feature_key)
     ON CONFLICT (event_type, code) DO NOTHING`,
    [
      COST_SHARE_SCHEME_DEFAULTS.map((row) => row.eventType),
      COST_SHARE_SCHEME_DEFAULTS.map((row) => row.code),
      COST_SHARE_SCHEME_DEFAULTS.map((row) => row.label),
      COST_SHARE_SCHEME_DEFAULTS.map((row) => row.position),
      COST_SHARE_SCHEME_DEFAULTS.map((row) => row.featureKey ?? ''),
    ],
  );
}
