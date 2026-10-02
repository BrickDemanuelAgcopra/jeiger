/**
 * Counter codes as an offline conversion source (q987 · `ADS-3`; feature map
 * §26 row 4; ADR-144 §5; TASK-101p).
 *
 * - **`ad_offline_conversions_source_check`** learns `counter`: a code the
 *   clicker showed at the till, redeemed by the location's staff. The code
 *   itself lives in Redis for the unit's window and is never a column.
 * - **`ad_offline_conversions_external_check`** — a redemption carries no
 *   advertiser id, like a store visit; only the Conversion API's does.
 *
 * Backward-compatible with the release before it (`docs/RELEASE.md`): a wider
 * CHECK it never writes outside, and a report that counts `api` and
 * `store_visit` by name, so a `counter` row is simply not in its figures. The
 * down migration deletes `counter` rows before narrowing the CHECK back,
 * because the narrower constraint could not be added over them.
 */

import { AD_CONVERSION_SOURCES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The sources the constraint held before this migration. */
const PRE_P101P_SOURCES = ['api', 'store_visit'] as const;

export class AdCounterConversions1789010420000 implements MigrationInterface {
  name = 'AdCounterConversions1789010420000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE ad_offline_conversions DROP CONSTRAINT ad_offline_conversions_source_check`,
    );
    await queryRunner.query(`
      ALTER TABLE ad_offline_conversions ADD CONSTRAINT ad_offline_conversions_source_check
        CHECK (source IN (${list(AD_CONVERSION_SOURCES)}))
    `);
    await queryRunner.query(
      `ALTER TABLE ad_offline_conversions DROP CONSTRAINT ad_offline_conversions_external_check`,
    );
    await queryRunner.query(`
      ALTER TABLE ad_offline_conversions ADD CONSTRAINT ad_offline_conversions_external_check
        CHECK ((source <> 'api' OR external_id IS NOT NULL)
               AND (source <> 'store_visit' OR external_id IS NULL)
               AND (source <> 'counter' OR external_id IS NULL)
               AND (external_id IS NULL OR length(external_id) BETWEEN 1 AND 128))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM ad_offline_conversions WHERE source = 'counter'`);
    await queryRunner.query(
      `ALTER TABLE ad_offline_conversions DROP CONSTRAINT ad_offline_conversions_external_check`,
    );
    await queryRunner.query(`
      ALTER TABLE ad_offline_conversions ADD CONSTRAINT ad_offline_conversions_external_check
        CHECK ((source <> 'api' OR external_id IS NOT NULL)
               AND (source <> 'store_visit' OR external_id IS NULL)
               AND (external_id IS NULL OR length(external_id) BETWEEN 1 AND 128))
    `);
    await queryRunner.query(
      `ALTER TABLE ad_offline_conversions DROP CONSTRAINT ad_offline_conversions_source_check`,
    );
    await queryRunner.query(`
      ALTER TABLE ad_offline_conversions ADD CONSTRAINT ad_offline_conversions_source_check
        CHECK (source IN (${list(PRE_P101P_SOURCES)}))
    `);
  }
}
