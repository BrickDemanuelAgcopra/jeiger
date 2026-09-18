/**
 * `media.kind` gains `audio` — P71's voice notes (`SOC-2`; ADR-079).
 *
 * `media_kind_check` was written from `MEDIA_KINDS` when it held two kinds;
 * it is recreated from the literal three rather than from the live constant,
 * so this migration keeps meaning what it meant if the constant grows again.
 * Reversible while no audio row exists: `down` refuses (the CHECK would)
 * rather than deleting anybody's voice notes.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MediaAudioKind1789005500000 implements MigrationInterface {
  name = 'MediaAudioKind1789005500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_kind_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_kind_check CHECK (kind IN ('image', 'video', 'audio'))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_kind_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_kind_check CHECK (kind IN ('image', 'video'))`,
    );
  }
}
