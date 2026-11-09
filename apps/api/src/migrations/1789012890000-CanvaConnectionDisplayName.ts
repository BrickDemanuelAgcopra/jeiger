/**
 * TASK-234 · `EVT-18` (Canva's review of Version 2, 2026-11-08: "show
 * authenticated account details") — a connection keeps the Canva account's
 * display name, read once at connect from `GET /v1/users/me/profile`, so the
 * event form can say "Connected to Canva as …".
 *
 * One nullable column, no default: a connection made before this release, or
 * one whose profile read failed, simply shows no name. It is personal data
 * the person gave Canva, so it is erased with the row (the row is deleted) and
 * listed in the AUTH-6 export (`CanvaService.exportFor`). The release before
 * this one never reads it, so a rollback needs nothing undone.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CanvaConnectionDisplayName1789012890000 implements MigrationInterface {
  name = 'CanvaConnectionDisplayName1789012890000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE canva_connections ADD COLUMN IF NOT EXISTS display_name text
         CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 1 AND 200)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE canva_connections DROP COLUMN IF EXISTS display_name');
  }
}
