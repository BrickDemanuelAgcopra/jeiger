/**
 * A sponsored place on another listing's page — TASK-314 (`ADS-4`, PRD §12
 * q1515, PDD §8.17).
 *
 * | object | change |
 * |---|---|
 * | `ad_daily_stats_placement_check` | re-created from `AD_PLACEMENTS` (adds `business_page`) |
 * | `subscription_attributions_ad_placement_check` | the same |
 * | `ad_offline_conversions_placement_check` | the same |
 *
 * `ad_campaigns.placements` is a `text[]` with no catalogue CHECK; the campaign
 * schema is what refuses an unknown placement there.
 *
 * **Backward-compatible with the release before.** Three widened CHECKs; no
 * row is rewritten, and the release before never writes the new value. After a
 * `helm rollback` a campaign already saved with `business_page` is one the
 * release before cannot parse (its strict enum), the accepted cost of every
 * new catalogue value (q1378). `down` refuses while any row carries it.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { AD_PLACEMENTS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const ADDED = 'business_page';

/**
 * The five placements of the release before. Later placements are left out by
 * name: the catalogue this reads is the live one, and a placement added since
 * (`quote_flow`, TASK-322) was not there before this migration either.
 */
const ADDED_SINCE: ReadonlySet<string> = new Set(['quote_flow']);
const PRE_314_AD_PLACEMENTS: readonly string[] = AD_PLACEMENTS.filter(
  (placement) => placement !== ADDED && !ADDED_SINCE.has(placement),
);

export class BusinessPageAdPlacement1789018800000 implements MigrationInterface {
  name = 'BusinessPageAdPlacement1789018800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ad_daily_stats
        DROP CONSTRAINT ad_daily_stats_placement_check,
        ADD CONSTRAINT ad_daily_stats_placement_check CHECK (placement IN (${list(AD_PLACEMENTS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE subscription_attributions
        DROP CONSTRAINT subscription_attributions_ad_placement_check,
        ADD CONSTRAINT subscription_attributions_ad_placement_check CHECK (ad_placement IN (${list(AD_PLACEMENTS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE ad_offline_conversions
        DROP CONSTRAINT ad_offline_conversions_placement_check,
        ADD CONSTRAINT ad_offline_conversions_placement_check CHECK (placement IN (${list(AD_PLACEMENTS)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM ad_daily_stats WHERE placement = $1)
            + (SELECT count(*) FROM subscription_attributions WHERE ad_placement = $1)
            + (SELECT count(*) FROM ad_offline_conversions WHERE placement = $1)
            + (SELECT count(*) FROM ad_campaigns WHERE $1 = ANY(placements)) AS n`,
      [ADDED],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error('Rows carry the business_page placement; reverting would refuse them.');
    }
    await queryRunner.query(`
      ALTER TABLE ad_offline_conversions
        DROP CONSTRAINT ad_offline_conversions_placement_check,
        ADD CONSTRAINT ad_offline_conversions_placement_check CHECK (placement IN (${list(PRE_314_AD_PLACEMENTS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE subscription_attributions
        DROP CONSTRAINT subscription_attributions_ad_placement_check,
        ADD CONSTRAINT subscription_attributions_ad_placement_check CHECK (ad_placement IN (${list(PRE_314_AD_PLACEMENTS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE ad_daily_stats
        DROP CONSTRAINT ad_daily_stats_placement_check,
        ADD CONSTRAINT ad_daily_stats_placement_check CHECK (placement IN (${list(PRE_314_AD_PLACEMENTS)}))
    `);
  }
}
