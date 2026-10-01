/**
 * P100e · `NET-1`, `NOT-1` — saved segments and campaigns addressed to one
 * (feature map §27 row 3 "member segmentation & campaigns", §32; PRD §12 q690,
 * q930–q935; ADR-140).
 *
 * `broadcast_segments` is a saved rule over one group's or one network's
 * members: a name and the rules as JSON, each validated by
 * `SegmentRulesSchema` before it is written. It belongs to the subject, not
 * to whoever saved it, so erasing that person clears `created_by` and
 * `updated_by` and keeps the segment.
 *
 * `organizer_broadcasts` gains the campaign's segment: `segment_id` (set null
 * when the segment is deleted — the campaign happened) and `segment_rules`,
 * the rules **as sent**, which the fan-out reads so an edit cannot change a
 * campaign already in flight. `organizer_broadcasts_audience_kind_check` is
 * re-created from `BROADCAST_AUDIENCE_KINDS`, which gains `segment` (the P75
 * rule).
 *
 * **Backward-compatible with the release before it:** two nullable columns and
 * a wider CHECK; that release never writes `segment` and never reads the new
 * columns (ADR-046).
 */

import {
  BROADCAST_AUDIENCE_KINDS,
  SEGMENT_NAME_MAX,
  SEGMENT_SUBJECT_TYPES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class BroadcastSegments1789009800000 implements MigrationInterface {
  name = 'BroadcastSegments1789009800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE broadcast_segments (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        subject_type text        NOT NULL,
        subject_id   uuid        NOT NULL,
        name         text        NOT NULL,
        rules_json   jsonb       NOT NULL,
        created_by   uuid,
        updated_by   uuid,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT broadcast_segments_subject_type_check
          CHECK (subject_type IN (${list(SEGMENT_SUBJECT_TYPES)})),
        CONSTRAINT broadcast_segments_name_check
          CHECK (length(btrim(name)) > 0 AND length(name) <= ${String(SEGMENT_NAME_MAX)}),
        CONSTRAINT broadcast_segments_rules_check
          CHECK (jsonb_typeof(rules_json) = 'array' AND jsonb_array_length(rules_json) > 0)
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE broadcast_segments IS ` +
        `'NET-1 / feature map 27. A saved rule over one group''s or network''s members; ` +
        `a campaign is a broadcast addressed to one.'`,
    );
    // One name per subject, whatever its case: two "New members" in one list
    // are one mistake waiting for a campaign.
    await queryRunner.query(
      `CREATE UNIQUE INDEX broadcast_segments_name_key ` +
        `ON broadcast_segments (subject_type, subject_id, lower(name))`,
    );
    // Erasure of whoever saved or last changed one.
    await queryRunner.query(
      `CREATE INDEX broadcast_segments_created_by_idx ON broadcast_segments (created_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX broadcast_segments_updated_by_idx ON broadcast_segments (updated_by)`,
    );

    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts
         ADD COLUMN segment_id uuid REFERENCES broadcast_segments (id) ON DELETE SET NULL,
         ADD COLUMN segment_rules jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP CONSTRAINT organizer_broadcasts_audience_kind_check`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts ADD CONSTRAINT organizer_broadcasts_audience_kind_check ` +
        `CHECK (audience_kind IN (${list(BROADCAST_AUDIENCE_KINDS)}))`,
    );
    // A campaign carries its rules exactly when it is one. `segment_id` is
    // not in it: deleting the segment later must not break the row.
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts ADD CONSTRAINT organizer_broadcasts_segment_check ` +
        `CHECK ((audience_kind = 'segment') = (segment_rules IS NOT NULL))`,
    );
    await queryRunner.query(
      `CREATE INDEX organizer_broadcasts_segment_idx ON organizer_broadcasts (segment_id) ` +
        `WHERE segment_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Recipient rows cascade with their broadcast.
    await queryRunner.query(`DELETE FROM organizer_broadcasts WHERE audience_kind = 'segment'`);
    await queryRunner.query(`DROP INDEX IF EXISTS organizer_broadcasts_segment_idx`);
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP CONSTRAINT organizer_broadcasts_segment_check`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP CONSTRAINT organizer_broadcasts_audience_kind_check`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts ADD CONSTRAINT organizer_broadcasts_audience_kind_check ` +
        `CHECK (audience_kind IN (${list(
          BROADCAST_AUDIENCE_KINDS.filter((value) => value !== 'segment'),
        )}))`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP COLUMN segment_rules, DROP COLUMN segment_id`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS broadcast_segments`);
  }
}
