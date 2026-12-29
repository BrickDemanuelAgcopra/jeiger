/**
 * A sponsored place among the businesses suggested for a quote request —
 * TASK-322 (`SVC-2`, PRD §12 q1516, PDD §8.17).
 *
 * | object | change |
 * |---|---|
 * | `ad_daily_stats_placement_check` | re-created from `AD_PLACEMENTS` (adds `quote_flow`) |
 * | `subscription_attributions_ad_placement_check` | the same |
 * | `ad_offline_conversions_placement_check` | the same |
 *
 * **Backward-compatible with the release before**, exactly as
 * `BusinessPageAdPlacement` was: three widened CHECKs, no row rewritten, and
 * the release before never writes the new value. `down` refuses while any row
 * carries it.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { AD_PLACEMENTS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const ADDED = 'quote_flow';

/** The placements of the release before. */
const PRE_322_AD_PLACEMENTS: readonly string[] = AD_PLACEMENTS.filter(
  (placement) => placement !== ADDED,
);

export class QuoteFlowAdPlacement1789019050000 implements MigrationInterface {
  name = 'QuoteFlowAdPlacement1789019050000';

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
      throw new Error('Rows carry the quote_flow placement; reverting would refuse them.');
    }
    await queryRunner.query(`
      ALTER TABLE ad_offline_conversions
        DROP CONSTRAINT ad_offline_conversions_placement_check,
        ADD CONSTRAINT ad_offline_conversions_placement_check CHECK (placement IN (${list(PRE_322_AD_PLACEMENTS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE subscription_attributions
        DROP CONSTRAINT subscription_attributions_ad_placement_check,
        ADD CONSTRAINT subscription_attributions_ad_placement_check CHECK (ad_placement IN (${list(PRE_322_AD_PLACEMENTS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE ad_daily_stats
        DROP CONSTRAINT ad_daily_stats_placement_check,
        ADD CONSTRAINT ad_daily_stats_placement_check CHECK (placement IN (${list(PRE_322_AD_PLACEMENTS)}))
    `);
  }
}
