/**
 * P90d · TASK-090d — platform email and push campaigns (`CMS-1` §35 row 6;
 * PRD §12 q731, decided 2026-09-26).
 *
 * 1. **The `marketing` family.** `notification_preferences` and `inbox_items`
 *    each hold a category CHECK written as a literal by P09. Both are re-created
 *    from `NOTIFICATION_CATEGORIES` in the plain `col IN (${list(X)})` form, so
 *    `check-catalogues.test.ts` watches them from now on: a family added later
 *    fails CI until a migration widens them (P75's rule — a CHECK built once
 *    never widens on a long-lived database).
 * 2. **`marketing_campaigns`** — one row per campaign: the words, the channels,
 *    the resolved place, the counts, who sent it. **No table names a
 *    recipient**: `marketing_campaign_pages` records how many accounts each
 *    fan-out page handed to the engine, keyed so a redelivered page adds
 *    nothing, and the delivery log (Cassandra) is the only record of who.
 *
 * Backward-compatible with the release before it: two wider CHECKs and two new
 * tables, nothing an older build reads.
 */

import {
  MARKETING_AUDIENCE_KINDS,
  MARKETING_CAMPAIGN_CHANNELS,
  MARKETING_CAMPAIGN_STATUSES,
  NOTIFICATION_CATEGORIES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** What P09 wrote, for `down`. */
const P09_CATEGORIES = ['account', 'reviews_content', 'business', 'events', 'dating', 'new'];

export class MarketingCampaigns1789008100000 implements MigrationInterface {
  name = 'MarketingCampaigns1789008100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_category_check`,
    );
    await queryRunner.query(`
      ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_category_check
        CHECK (category IN (${list(NOTIFICATION_CATEGORIES)}))
    `);
    await queryRunner.query(`ALTER TABLE inbox_items DROP CONSTRAINT inbox_items_category_check`);
    await queryRunner.query(`
      ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_category_check
        CHECK (category IN (${list(NOTIFICATION_CATEGORIES)}))
    `);

    await queryRunner.query(`
      CREATE TABLE marketing_campaigns (
        id                 uuid        NOT NULL DEFAULT gen_random_uuid(),
        title              text        NOT NULL,
        body               text        NOT NULL,
        channels           text[]      NOT NULL,
        place_kind         text        NOT NULL,
        place_location_id  uuid        NOT NULL,
        place_country      text        NULL,
        place_name         text        NOT NULL,
        status             text        NOT NULL DEFAULT 'queued',
        consenting_at_send integer     NOT NULL,
        addressed          integer     NOT NULL DEFAULT 0,
        page_count         integer     NOT NULL DEFAULT 0,
        -- The operator who pressed Send; NULL once erased (the campaign is the
        -- platform's and stays).
        sent_by            uuid        NULL,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        completed_at       timestamptz NULL,
        CONSTRAINT marketing_campaigns_pkey PRIMARY KEY (id),
        CONSTRAINT marketing_campaigns_status_check
          CHECK (status IN (${list(MARKETING_CAMPAIGN_STATUSES)})),
        CONSTRAINT marketing_campaigns_place_kind_check
          CHECK (place_kind IN (${list(MARKETING_AUDIENCE_KINDS)})),
        CONSTRAINT marketing_campaigns_channels_check
          CHECK (cardinality(channels) >= 1
                 AND channels <@ ARRAY[${list(MARKETING_CAMPAIGN_CHANNELS)}]::text[]),
        CONSTRAINT marketing_campaigns_counts_check
          CHECK (consenting_at_send >= 0 AND addressed >= 0 AND page_count >= 0),
        CONSTRAINT marketing_campaigns_country_check
          CHECK (place_country IS NULL OR place_country ~ '^[A-Z]{2}$'),
        -- Finished is exactly "has a completion instant".
        CONSTRAINT marketing_campaigns_completed_check
          CHECK ((status IN ('sent', 'failed')) = (completed_at IS NOT NULL))
      )
    `);
    // The per-place window reads a place's recent sends.
    await queryRunner.query(`
      CREATE INDEX marketing_campaigns_place_created_idx
        ON marketing_campaigns (place_location_id, created_at)
    `);
    await queryRunner.query(`
      CREATE INDEX marketing_campaigns_created_idx ON marketing_campaigns (created_at DESC, id)
    `);
    await queryRunner.query(`
      CREATE INDEX marketing_campaigns_sent_by_idx ON marketing_campaigns (sent_by)
        WHERE sent_by IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE marketing_campaign_pages (
        campaign_id uuid        NOT NULL REFERENCES marketing_campaigns (id) ON DELETE CASCADE,
        page_no     integer     NOT NULL,
        addressed   integer     NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT marketing_campaign_pages_pkey PRIMARY KEY (campaign_id, page_no),
        CONSTRAINT marketing_campaign_pages_counts_check CHECK (page_no >= 0 AND addressed >= 0)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS marketing_campaign_pages`);
    await queryRunner.query(`DROP TABLE IF EXISTS marketing_campaigns`);
    await queryRunner.query(
      `DELETE FROM notification_preferences WHERE category NOT IN (${list(P09_CATEGORIES)})`,
    );
    await queryRunner.query(
      `DELETE FROM inbox_items WHERE category NOT IN (${list(P09_CATEGORIES)})`,
    );
    await queryRunner.query(
      `ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_category_check`,
    );
    await queryRunner.query(`
      ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_category_check
        CHECK (category IN (${list(P09_CATEGORIES)}))
    `);
    await queryRunner.query(`ALTER TABLE inbox_items DROP CONSTRAINT inbox_items_category_check`);
    await queryRunner.query(`
      ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_category_check
        CHECK (category IN (${list(P09_CATEGORIES)}))
    `);
  }
}
