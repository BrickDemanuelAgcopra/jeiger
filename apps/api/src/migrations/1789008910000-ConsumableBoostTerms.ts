/**
 * TASK-092g · feature map §39 "Visibility boosts & profile promotion … Boost
 * SKUs, duration/multiplier, regional pricing" (ADR-126).
 *
 * A Spotlight pack may carry its own boost terms: `consumable_skus.boost_json`
 * (`{minutes, multiplier}`, `ConsumableBoostSchema`), `NULL` meaning the
 * region's `dating.spotlight_minutes`/`dating.spotlight_multiplier` as before.
 * Regional prices were already the SKU's (`consumable_sku_prices`).
 *
 * Terms are part of what was sold, so they are written when the SKU is created
 * and the trigger refuses any later change — a credit spent next month runs on
 * the terms it was bought under, read through the lot's `sku_id`, with no copy
 * on the lot to drift. Only a Spotlight can carry them.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ConsumableBoostTerms1789008910000 implements MigrationInterface {
  name = 'ConsumableBoostTerms1789008910000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE consumable_skus
        ADD COLUMN boost_json jsonb,
        ADD CONSTRAINT consumable_skus_boost_check CHECK (
          boost_json IS NULL OR (
            kind = 'spotlight'
            AND jsonb_typeof(boost_json -> 'minutes') = 'number'
            AND jsonb_typeof(boost_json -> 'multiplier') = 'number'
            AND (boost_json ->> 'minutes')::numeric BETWEEN 1 AND 10080
            AND (boost_json ->> 'multiplier')::numeric > 1
            AND (boost_json ->> 'multiplier')::numeric <= 100
          )
        )
    `);
    await queryRunner.query(`
      CREATE FUNCTION consumable_skus_boost_frozen() RETURNS trigger AS $$
      BEGIN
        IF NEW.boost_json IS DISTINCT FROM OLD.boost_json THEN
          RAISE EXCEPTION 'consumable_skus.boost_json is part of what was sold and cannot change';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER consumable_skus_boost_frozen
        BEFORE UPDATE OF boost_json ON consumable_skus
        FOR EACH ROW EXECUTE FUNCTION consumable_skus_boost_frozen()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS consumable_skus_boost_frozen ON consumable_skus`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS consumable_skus_boost_frozen()`);
    await queryRunner.query(`
      ALTER TABLE consumable_skus
        DROP CONSTRAINT consumable_skus_boost_check,
        DROP COLUMN boost_json
    `);
  }
}
