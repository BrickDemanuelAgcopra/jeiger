/**
 * Golf courses and bowling centers — TASK-243a (`RST-6`, `RST-7`, `TAX-5`;
 * PRD §12 q1350, ADR-181 §2).
 *
 * - `venue_types.booking_model`: how a type's inventory is sold — `exclusive`
 *   (a court, a lane, a room for an interval; every type before this one) or
 *   `places` (participant places at a scheduled start: a golf tee time).
 * - Two business categories under the sports root: Golf Courses, Bowling Alleys.
 * - The two types from `VENUE_TYPE_SEED_GOLF_BOWLING`, linked to them.
 *
 * **Backward-compatible.** A column with a default every existing row already
 * means, two category rows and two type rows; the release before reads none of
 * them (its venue-type reader selects named columns), so a `helm rollback`
 * serves on. Idempotent: categories and types are `ON CONFLICT DO NOTHING`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_BOOKING_MODELS, VENUE_TYPE_SEED_GOLF_BOWLING } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const SPORTS_ROOT = 'sports-recreation';
const CATEGORIES = [
  { slug: 'golf-courses', name: 'Golf Courses' },
  { slug: 'bowling-alleys', name: 'Bowling Alleys' },
] as const;
/** After the TASK-195b sports children (positions 0–4). */
const FIRST_POSITION = 10;
/** After the twelve TASK-240 types (positions 0–110). */
const FIRST_TYPE_POSITION = 200;

export class GolfBowlingVenueTypes1789013080000 implements MigrationInterface {
  name = 'GolfBowlingVenueTypes1789013080000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_types
         ADD COLUMN booking_model text NOT NULL DEFAULT 'exclusive',
         ADD CONSTRAINT venue_types_booking_model_check
           CHECK (booking_model IN (${list(VENUE_BOOKING_MODELS)}))`,
    );

    for (const [index, category] of CATEGORIES.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- two rows, one runner.
      await queryRunner.query(
        `INSERT INTO categories (kind, parent_id, name, slug, status, position)
         SELECT 'business', parent.id, $1, $2, 'active', $3
           FROM categories parent
          WHERE parent.kind = 'business' AND parent.parent_id IS NULL AND parent.slug = $4
         ON CONFLICT DO NOTHING`,
        [category.name, category.slug, FIRST_POSITION + index, SPORTS_ROOT],
      );
    }

    for (const [index, seed] of VENUE_TYPE_SEED_GOLF_BOWLING.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- two rows, in order.
      await queryRunner.query(
        `INSERT INTO venue_types
           (key, kind, name, description, unit_noun, booking_model, position, category_ids,
            facility_fields, event_fields)
         SELECT $1, $2, $3, $4, $5, $6, $7,
                COALESCE((SELECT array_agg(c.id ORDER BY c.id)
                            FROM categories c
                            JOIN categories parent ON parent.id = c.parent_id
                           WHERE c.kind = 'business' AND parent.slug = $8
                             AND c.slug = ANY($9::text[])), '{}'),
                $10::jsonb, $11::jsonb
         ON CONFLICT (key) DO NOTHING`,
        [
          seed.key,
          seed.kind,
          seed.name,
          seed.description,
          seed.unitNoun,
          seed.bookingModel ?? 'exclusive',
          FIRST_TYPE_POSITION + index * 10,
          SPORTS_ROOT,
          [...seed.categorySlugs],
          JSON.stringify(seed.facilityFields),
          JSON.stringify(seed.eventFields),
        ],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const keys = VENUE_TYPE_SEED_GOLF_BOWLING.map((seed) => seed.key);
    // A type a venue offers is kept (offers name it); only an unused one goes.
    await queryRunner.query(
      `DELETE FROM venue_types t
        WHERE t.key = ANY($1::text[])
          AND NOT EXISTS (SELECT 1 FROM business_venue_types o WHERE o.venue_type_id = t.id)`,
      [keys],
    );
    await queryRunner.query(
      `DELETE FROM categories c
        USING categories parent
        WHERE parent.id = c.parent_id AND parent.slug = $1 AND c.slug = ANY($2::text[])
          AND NOT EXISTS (SELECT 1 FROM business_categories bc WHERE bc.category_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id)`,
      [SPORTS_ROOT, CATEGORIES.map((category) => category.slug)],
    );
    await queryRunner.query(
      `ALTER TABLE venue_types
         DROP CONSTRAINT IF EXISTS venue_types_booking_model_check,
         DROP COLUMN IF EXISTS booking_model`,
    );
  }
}
