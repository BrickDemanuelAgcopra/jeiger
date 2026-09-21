/**
 * `MED-1` · P85a — the two columns the media detectors write (ADR-099).
 *
 * Its own file beside `1789001000000-CreateMediaTables`, the P67 rule: a column
 * added to a table another migration created goes in a migration of its own,
 * so an integration suite that borrows `media` without this feature can apply
 * one and not the other.
 *
 * ## `sensitive` is a column, not a derivation
 *
 * The Private Detector's outcome could be recomputed on every read from
 * `moderation_json.signals` and the live `moderation.blur_thresholds`. It is
 * not, because that would silently blur and unblur every photograph already
 * uploaded each time an operator moves a number — a change nobody made to any
 * particular item, with no record of when it happened. The decision is made
 * once, when the item is moderated, and stored: the same rule as a cost share's
 * terms fixed at sale (P76) and a match's first-move rule frozen at creation
 * (P67).
 *
 * It also carries no CHECK tying it to `status`. All four combinations are
 * meaningful — a moderator may approve an item and leave it blurred, or clear
 * the blur on something still pending — and a constraint would refuse two of
 * them for tidiness rather than for truth.
 *
 * ## `perceptual_hash` is `text`, and the index is an equality index
 *
 * `content_hash` catches a re-upload of the *exact bytes*; a dHash catches the
 * same photograph after a re-encode, a resize or a recompression, which is the
 * gap `rules-only.pass.ts` has named since P17. Sixteen hex characters rather
 * than a `bigint` because sixty-four bits does not fit a JavaScript `number`
 * exactly and `bigint` does not survive `JSON.stringify`; the only operation
 * the detector performs is equality, so a btree index over `text` is exactly
 * the right shape.
 *
 * **Near-duplicate search is deliberately absent.** A Hamming-radius lookup
 * needs a BK-tree or a Postgres extension, and a sequential scan of `media` per
 * upload is not an implementation of it — it is an outage waiting for the table
 * to grow. Recorded under PRD §12.
 *
 * The index excludes `rejected` rows so that content moderation removed cannot
 * be used to accuse the next person who uploads something like it, and excludes
 * `NULL` so videos, audio and every row written before this migration cost
 * nothing.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MediaDetectors1789006700000 implements MigrationInterface {
  name = 'MediaDetectors1789006700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE media ADD COLUMN sensitive boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(`ALTER TABLE media ADD COLUMN perceptual_hash text NULL`);

    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_perceptual_hash_shape_check
         CHECK (perceptual_hash IS NULL OR perceptual_hash ~ '^[0-9a-f]{16}$')`,
    );

    await queryRunner.query(
      `CREATE INDEX media_perceptual_hash_idx ON media (perceptual_hash)
         WHERE perceptual_hash IS NOT NULL AND status <> 'rejected'`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN media.sensitive IS 'P85a: whether a viewer is shown this blurred until they ask to see it (MED-1''s Private Detector). Decided once when the item is moderated and stored, never re-derived from the live thresholds — moving a threshold must not silently blur or unblur everything already uploaded. Independent of status: all four combinations are meaningful.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN media.perceptual_hash IS 'P85a: dHash of a 9x8 greyscale thumbnail, 16 hex characters, images only. Unlike content_hash this survives a re-encode, a resize and a recompression, which is what makes the stolen_photo signal possible. Compared by EQUALITY only — near-duplicate search needs a BK-tree or an extension and is not built.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS media_perceptual_hash_idx`);
    await queryRunner.query(
      `ALTER TABLE media DROP CONSTRAINT IF EXISTS media_perceptual_hash_shape_check`,
    );
    await queryRunner.query(`ALTER TABLE media DROP COLUMN IF EXISTS perceptual_hash`);
    await queryRunner.query(`ALTER TABLE media DROP COLUMN IF EXISTS sensitive`);
  }
}
