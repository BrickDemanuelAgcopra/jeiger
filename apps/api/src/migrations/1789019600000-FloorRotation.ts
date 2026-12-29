/**
 * Server rotation on the floor (TASK-331 · `RST-8`).
 *
 * - **`floor_rotation_settings`** — the rule a venue chose for whose turn it
 *   is. No row is the default rule.
 * - **`table_section_duty`** — a section whose server is **off** right now. A
 *   row means off; no row means on, so every section a venue already has is in
 *   the rotation without a backfill, and coming back on is a delete.
 *
 * Both are their own tables rather than columns on `table_sections`, which the
 * floor's store selects by a fixed column list in suites that predate this.
 */

import { FLOOR_ROTATION_RULES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class FloorRotation1789019600000 implements MigrationInterface {
  name = 'FloorRotation1789019600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE floor_rotation_settings (
        business_id uuid PRIMARY KEY,
        rule        text NOT NULL,
        updated_by  uuid,
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT floor_rotation_settings_rule_check
          CHECK (rule IN (${list(FLOOR_ROTATION_RULES)}))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE table_section_duty (
        section_id uuid PRIMARY KEY REFERENCES table_sections (id) ON DELETE CASCADE,
        off_since  timestamptz NOT NULL DEFAULT now(),
        set_by     uuid
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // A preference and a momentary state: nothing depends on either surviving.
    await queryRunner.query(`DROP TABLE table_section_duty`);
    await queryRunner.query(`DROP TABLE floor_rotation_settings`);
  }
}
