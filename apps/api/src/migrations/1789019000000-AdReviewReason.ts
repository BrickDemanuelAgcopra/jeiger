/**
 * Why a creative was rejected — TASK-319 (`ADS-4`, PRD §12 q1515, PDD §8.17).
 *
 * | object | change |
 * |---|---|
 * | `ad_campaigns.review_reason` | new: one of `AD_REVIEW_REASONS`, or `NULL` |
 *
 * **Backward-compatible.** A nullable column the release before neither reads
 * nor writes; it stays `NULL` on everything it reviews after a rollback, which
 * is "no reason recorded" — what every earlier rejection already is.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { AD_REVIEW_REASONS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class AdReviewReason1789019000000 implements MigrationInterface {
  name = 'AdReviewReason1789019000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ad_campaigns
        ADD COLUMN review_reason text,
        ADD CONSTRAINT ad_campaigns_review_reason_check CHECK (review_reason IN (${list(AD_REVIEW_REASONS)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ad_campaigns
        DROP CONSTRAINT IF EXISTS ad_campaigns_review_reason_check,
        DROP COLUMN IF EXISTS review_reason
    `);
  }
}
