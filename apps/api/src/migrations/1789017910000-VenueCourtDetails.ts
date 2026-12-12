/**
 * TASK-279 (`BIZ-11`, `TAX-5`; PRD §12 q1497) — court details and the
 * cancellation policy.
 *
 * - `business_venue_types.cancellation_policy`: `cutoff` (as before, every
 *   existing offer — no venue's promise changes silently) or `final_resale`.
 * - The court types gain the facility fields court owners list (OpenCourt.ph,
 *   2026-12-12): surface, house rules and the most players per court. Each is
 *   appended only where the type has no field of that key, so a field an
 *   administrator already added (or renamed) is left as it is.
 *
 * **Backward-compatible.** A column with a default; the appended fields are
 * ordinary `VenueFieldDef`s the release before already parses.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_CANCELLATION_POLICIES, VENUE_COURT_DETAIL_FIELDS } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueCourtDetails1789017910000 implements MigrationInterface {
  name = 'VenueCourtDetails1789017910000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         ADD COLUMN cancellation_policy text NOT NULL DEFAULT 'cutoff'`,
    );
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         ADD CONSTRAINT business_venue_types_policy_check
         CHECK (cancellation_policy IN (${list(VENUE_CANCELLATION_POLICIES)}))`,
    );
    for (const [typeKey, fields] of Object.entries(VENUE_COURT_DETAIL_FIELDS)) {
      for (const field of fields) {
        // oxlint-disable-next-line no-await-in-loop -- a dozen one-row updates, once
        await queryRunner.query(
          `UPDATE venue_types
              SET facility_fields = facility_fields || jsonb_build_array($2::jsonb)
            WHERE key = $1
              AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(facility_fields) AS existing
                 WHERE existing->>'key' = $3)`,
          [typeKey, JSON.stringify(field), field.key],
        );
      }
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const [typeKey, fields] of Object.entries(VENUE_COURT_DETAIL_FIELDS)) {
      for (const field of fields) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await queryRunner.query(
          `UPDATE venue_types
              SET facility_fields = COALESCE((
                SELECT jsonb_agg(existing ORDER BY position)
                  FROM jsonb_array_elements(facility_fields) WITH ORDINALITY AS item(existing, position)
                 WHERE existing->>'key' <> $2 OR existing <> $3::jsonb), '[]'::jsonb)
            WHERE key = $1`,
          [typeKey, field.key, JSON.stringify(field)],
        );
      }
    }
    await queryRunner.query(
      `ALTER TABLE business_venue_types DROP COLUMN IF EXISTS cancellation_policy`,
    );
  }
}
