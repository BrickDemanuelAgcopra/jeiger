/**
 * The three `rps_*` badge keys — P64 · TASK-064 (`RPS-7`; feature map §16
 * "RPS badges"; PRD §12 q360; ADR-072 §4).
 *
 * `user_badges_key_check` is rewritten from `BADGE_KEYS`, which now carries
 * `rps_first_win`, `rps_hot_streak` and `rps_veteran`. The original migration
 * interpolated the catalogue at *its* authoring time, so a database created
 * then refuses a key the code now awards; a database created fresh already
 * has all nine. Dropping and re-adding from the catalogue is right in both
 * cases, and it is its own migration so the standings tables
 * (`1789003600000`) depend on `rps_games` alone.
 *
 * `down()` restores the six-key CHECK and therefore **fails while an RPS badge
 * row exists** — the alternative, deleting the rows, is a decision a
 * migration may not take.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { BADGE_KEYS, RPS_BADGE_KEYS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const PRE_P64_BADGE_KEYS = BADGE_KEYS.filter(
  (key) => !(RPS_BADGE_KEYS as readonly string[]).includes(key),
);

export class RpsBadgeKeys1789003700000 implements MigrationInterface {
  name = 'RpsBadgeKeys1789003700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE user_badges DROP CONSTRAINT user_badges_key_check`);
    await queryRunner.query(
      `ALTER TABLE user_badges ADD CONSTRAINT user_badges_key_check CHECK (badge_key IN (${list(BADGE_KEYS)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE user_badges DROP CONSTRAINT user_badges_key_check`);
    // Fails while an `rps_*` badge row exists — deliberately. See the header.
    await queryRunner.query(
      `ALTER TABLE user_badges ADD CONSTRAINT user_badges_key_check CHECK (badge_key IN (${list(PRE_P64_BADGE_KEYS)}))`,
    );
  }
}
