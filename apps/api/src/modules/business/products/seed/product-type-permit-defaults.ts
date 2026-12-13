/**
 * The permits each seeded product type lists — TASK-295 (`BIZ-12` D, PDD §8.15
 * D, PRD §12 q1500), from Shopee PH's rules in research §7.
 *
 * | type                    | seller          | product              |
 * | ----------------------- | --------------- | -------------------- |
 * | Canned Fish & Seafood   | FDA LTO         | FDA CPR              |
 * | Prepared food           | FDA LTO (opt.)  | FDA CPR (opt.)       |
 * | Hair care, Bath & body  | FDA LTO         | FDA CPN              |
 * | Fresh meat              | —               | NMIS                 |
 * | Passenger car tires     | —               | DTI PS/ICC           |
 * | Smartphones             | —               | NTC (not required)   |
 * | Fresh fruit, Dresses, Barber & salon services | none            |
 *
 * **Prepared food is listed, not required — a working default.** Shopee's CPR
 * rule is about *packaged* food; a restaurant's plated dish or a bakery's
 * counter goods carry no CPR, so requiring one would refuse every restaurant's
 * menu product. A business that sells packaged prepared food can still file
 * both, and an administrator can mark them required per type.
 *
 * **Smartphones list NTC, not required** (q1500): Shopee prohibits unregistered
 * phones but shows no listing field for the number.
 *
 * Inserted `ON CONFLICT DO NOTHING`, by the migration and again by
 * `pnpm db:seed`, so an administrator's change to `required` survives a re-run.
 */

import type { PermitKind } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../../config/seed/config-defaults.js';

export interface SeedTypePermit {
  readonly typeKey: string;
  readonly permitKind: PermitKind;
  readonly required: boolean;
}

export const PRODUCT_TYPE_PERMIT_SEED: readonly SeedTypePermit[] = [
  { typeKey: 'canned_fish_seafood', permitKind: 'fda_lto', required: true },
  { typeKey: 'canned_fish_seafood', permitKind: 'fda_cpr', required: true },
  { typeKey: 'prepared_food', permitKind: 'fda_lto', required: false },
  { typeKey: 'prepared_food', permitKind: 'fda_cpr', required: false },
  { typeKey: 'hair_care', permitKind: 'fda_lto', required: true },
  { typeKey: 'hair_care', permitKind: 'fda_cpn', required: true },
  { typeKey: 'bath_body', permitKind: 'fda_lto', required: true },
  { typeKey: 'bath_body', permitKind: 'fda_cpn', required: true },
  { typeKey: 'fresh_meat', permitKind: 'nmis_meat', required: true },
  { typeKey: 'passenger_car_tires', permitKind: 'dti_ps_icc', required: true },
  { typeKey: 'smartphones', permitKind: 'ntc_registration', required: false },
];

/** How many type–permit rows the seed writes — used in the `db:seed` log line. */
export const PRODUCT_TYPE_PERMIT_COUNT = PRODUCT_TYPE_PERMIT_SEED.length;

/**
 * Link the seeded types to their permits, leaving every existing row alone. A
 * type the database does not have (deleted by an administrator) is skipped by
 * the join.
 */
export async function insertProductTypePermitDefaults(executor: ParameterisedQuery): Promise<void> {
  await executor.query(
    `INSERT INTO product_type_permits (product_type_id, permit_kind, required)
     SELECT t.id, s.permit_kind, s.required
       FROM jsonb_to_recordset($1::jsonb)
            AS s(type_key text, permit_kind text, required boolean)
       JOIN product_types t ON t.key = s.type_key
     ON CONFLICT (product_type_id, permit_kind) DO NOTHING`,
    [
      JSON.stringify(
        PRODUCT_TYPE_PERMIT_SEED.map((row) => ({
          type_key: row.typeKey,
          permit_kind: row.permitKind,
          required: row.required,
        })),
      ),
    ],
  );
}
