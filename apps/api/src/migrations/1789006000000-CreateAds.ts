/**
 * P79 · TASK-079 · `ADS-1`, `ADS-2` — advertising (PDD §13 "Ad auction";
 * feature map §26, §39; ADR-087).
 *
 * Six tables, all `modules/ads`'s:
 *
 * - **`advertisers`** — one row per advertising business, naming the member
 *   whose saved card pays the daily invoice (`billing_user_id`) and whether the
 *   last invoice was paid (`status`). A `past_due` advertiser's auction
 *   campaigns stop serving until it is.
 * - **`ad_campaigns`** — an auction campaign or a promotion (`kind`), with its
 *   one creative on the same row. The shape CHECK is the funding rule written
 *   down: an auction has a bid and a daily budget and no package; a promotion
 *   has a package, the price it was sold at and its duration, and no bid. The
 *   price is **fixed at sale** (the P76 rule), so a later package edit cannot
 *   move a bargain already struck.
 * - **`ad_campaign_transitions`** — every status change, **append-only**
 *   (the `gift_transitions` trigger: only detaching `actor_id` for `AUTH-6`
 *   erasure is permitted).
 * - **`ad_packages`** and **`ad_package_prices`** — `ADS-2`'s promotion SKUs,
 *   priced per country else globally. **Both ship empty**: a price is a
 *   commercial decision (PRD §12 q33, q502).
 * - **`ad_daily_stats`** — impressions, clicks, invalid clicks, spend (in
 *   milli-minor units), leads and conversions per campaign, day and placement,
 *   copied from the Redis pacing counters by the minutely flush. `invoice_id`
 *   marks the rows a daily invoice has billed.
 * - **`ad_invoices`** — one charge of an advertiser's completed days of
 *   auction spend.
 *
 * No foreign key leaves the module: `business_id`, `billing_user_id`,
 * `subject_id` and `transaction_id` name rows other modules own, and the
 * module rule is that nothing here depends on how those are stored (the
 * `gifts.business_id` choice). A deleted business's campaigns stop serving
 * because the candidate query asks `BusinessService`, not because a cascade
 * removed them.
 */

import {
  AD_ACTORS,
  AD_ADVERTISER_STATUSES,
  AD_BID_MODELS,
  AD_CAMPAIGN_KINDS,
  AD_CAMPAIGN_STATUSES,
  AD_CTA_KEYS,
  AD_INVOICE_STATUSES,
  AD_OBJECTIVES,
  AD_PACING_MODES,
  AD_PLACEMENTS,
  AD_PROMOTION_KINDS,
  AD_REVIEW_STATUSES,
  AD_SUBJECT_TYPES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateAds1789006000000 implements MigrationInterface {
  name = 'CreateAds1789006000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE advertisers (
        business_id     uuid        PRIMARY KEY,
        billing_user_id uuid,
        status          text        NOT NULL DEFAULT 'active',
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT advertisers_status_check CHECK (status IN (${list(AD_ADVERTISER_STATUSES)}))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX advertisers_billing_user_idx ON advertisers (billing_user_id) WHERE billing_user_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_packages (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        code          text        NOT NULL UNIQUE,
        kind          text        NOT NULL,
        name          text        NOT NULL,
        description   text,
        duration_days int         NOT NULL,
        active        boolean     NOT NULL DEFAULT true,
        updated_by    uuid,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_packages_kind_check CHECK (kind IN (${list(AD_PROMOTION_KINDS)})),
        CONSTRAINT ad_packages_duration_check CHECK (duration_days BETWEEN 1 AND 365)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE ad_package_prices (
        package_id   uuid    NOT NULL REFERENCES ad_packages (id) ON DELETE CASCADE,
        country      char(2),
        currency     char(3) NOT NULL,
        amount_minor bigint  NOT NULL,
        CONSTRAINT ad_package_prices_amount_check CHECK (amount_minor > 0)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_package_prices_country_key ON ad_package_prices (package_id, country) NULLS NOT DISTINCT`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_campaigns (
        id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id            uuid        NOT NULL,
        kind                   text        NOT NULL,
        status                 text        NOT NULL,
        name                   text        NOT NULL,
        objective              text        NOT NULL,
        subject_type           text        NOT NULL,
        subject_id             uuid        NOT NULL,
        placements             text[]      NOT NULL,
        targeting              jsonb       NOT NULL,
        bid_model              text,
        bid_minor              bigint,
        daily_budget_minor     bigint,
        monthly_budget_minor   bigint,
        pacing                 text        NOT NULL DEFAULT 'asap',
        impressions_per_day    int,
        clicks_per_day         int,
        currency               char(3)     NOT NULL,
        timezone               text        NOT NULL,
        region                 char(2),
        starts_at              timestamptz,
        ends_at                timestamptz,
        package_id             uuid        REFERENCES ad_packages (id) ON DELETE RESTRICT,
        price_minor            bigint,
        duration_days          int,
        payment_transaction_id uuid        UNIQUE,
        headline               text        NOT NULL,
        body                   text,
        image_media_id         uuid,
        cta                    text        NOT NULL,
        review_status          text        NOT NULL DEFAULT 'pending',
        review_note            text,
        quality                numeric(4,3) NOT NULL DEFAULT 1,
        status_note            text,
        created_by             uuid,
        created_at             timestamptz NOT NULL DEFAULT now(),
        updated_at             timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_campaigns_kind_check CHECK (kind IN (${list(AD_CAMPAIGN_KINDS)})),
        CONSTRAINT ad_campaigns_status_check CHECK (status IN (${list(AD_CAMPAIGN_STATUSES)})),
        CONSTRAINT ad_campaigns_objective_check CHECK (objective IN (${list(AD_OBJECTIVES)})),
        CONSTRAINT ad_campaigns_subject_type_check CHECK (subject_type IN (${list(AD_SUBJECT_TYPES)})),
        CONSTRAINT ad_campaigns_bid_model_check CHECK (bid_model IS NULL OR bid_model IN (${list(AD_BID_MODELS)})),
        CONSTRAINT ad_campaigns_pacing_check CHECK (pacing IN (${list(AD_PACING_MODES)})),
        CONSTRAINT ad_campaigns_cta_check CHECK (cta IN (${list(AD_CTA_KEYS)})),
        CONSTRAINT ad_campaigns_review_status_check CHECK (review_status IN (${list(AD_REVIEW_STATUSES)})),
        CONSTRAINT ad_campaigns_placements_check CHECK (cardinality(placements) >= 1),
        CONSTRAINT ad_campaigns_quality_check CHECK (quality > 0 AND quality <= 1),
        CONSTRAINT ad_campaigns_headline_check CHECK (length(headline) BETWEEN 1 AND 60),
        CONSTRAINT ad_campaigns_body_check CHECK (body IS NULL OR length(body) <= 140),
        CONSTRAINT ad_campaigns_window_check
          CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at),
        CONSTRAINT ad_campaigns_amounts_check CHECK (
          (bid_minor IS NULL OR bid_minor > 0)
          AND (daily_budget_minor IS NULL OR daily_budget_minor > 0)
          AND (monthly_budget_minor IS NULL OR monthly_budget_minor >= daily_budget_minor)
          AND (price_minor IS NULL OR price_minor > 0)
          AND (impressions_per_day IS NULL OR impressions_per_day > 0)
          AND (clicks_per_day IS NULL OR clicks_per_day > 0)
        ),
        -- The funding rule (ADR-087 §4): an auction bids and is billed after;
        -- a promotion is a package paid for first.
        CONSTRAINT ad_campaigns_shape_check CHECK (
          (kind = 'auction'
            AND bid_model IS NOT NULL AND bid_minor IS NOT NULL AND daily_budget_minor IS NOT NULL
            AND package_id IS NULL AND price_minor IS NULL AND duration_days IS NULL)
          OR (kind <> 'auction'
            AND bid_model IS NULL AND bid_minor IS NULL AND daily_budget_minor IS NULL
            AND package_id IS NOT NULL AND price_minor IS NOT NULL AND duration_days IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_campaigns_business_idx ON ad_campaigns (business_id, created_at DESC)`,
    );
    // The candidate cache's one read, and the review queue's.
    await queryRunner.query(
      `CREATE INDEX ad_campaigns_serving_idx ON ad_campaigns (status) WHERE status IN ('active', 'in_review')`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_campaign_transitions (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id uuid        NOT NULL REFERENCES ad_campaigns (id) ON DELETE RESTRICT,
        from_status text,
        to_status   text        NOT NULL,
        actor_type  text        NOT NULL,
        actor_id    uuid,
        note        text,
        at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_campaign_transitions_to_check CHECK (to_status IN (${list(AD_CAMPAIGN_STATUSES)})),
        CONSTRAINT ad_campaign_transitions_from_check
          CHECK (from_status IS NULL OR from_status IN (${list(AD_CAMPAIGN_STATUSES)})),
        CONSTRAINT ad_campaign_transitions_actor_check CHECK (actor_type IN (${list(AD_ACTORS)})),
        CONSTRAINT ad_campaign_transitions_note_check CHECK (note IS NULL OR length(note) <= 500)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_campaign_transitions_campaign_idx ON ad_campaign_transitions (campaign_id, at)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION ad_campaign_transitions_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.actor_id IS NULL
           AND NEW.id          IS NOT DISTINCT FROM OLD.id
           AND NEW.campaign_id IS NOT DISTINCT FROM OLD.campaign_id
           AND NEW.from_status IS NOT DISTINCT FROM OLD.from_status
           AND NEW.to_status   IS NOT DISTINCT FROM OLD.to_status
           AND NEW.actor_type  IS NOT DISTINCT FROM OLD.actor_type
           AND NEW.note        IS NOT DISTINCT FROM OLD.note
           AND NEW.at          IS NOT DISTINCT FROM OLD.at THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION
          'ad_campaign_transitions is append-only; % is not permitted (only detaching actor_id for AUTH-6 erasure is)', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_campaign_transitions_no_mutation
        BEFORE UPDATE OR DELETE ON ad_campaign_transitions
        FOR EACH ROW EXECUTE FUNCTION ad_campaign_transitions_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_campaign_transitions_no_truncate
        BEFORE TRUNCATE ON ad_campaign_transitions
        FOR EACH STATEMENT EXECUTE FUNCTION ad_campaign_transitions_append_only()
    `);

    await queryRunner.query(`
      CREATE TABLE ad_invoices (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id     uuid        NOT NULL,
        billing_user_id uuid,
        currency        char(3)     NOT NULL,
        period_start    date        NOT NULL,
        period_end      date        NOT NULL,
        amount_minor    bigint      NOT NULL,
        spend_millis    bigint      NOT NULL,
        status          text        NOT NULL DEFAULT 'pending',
        transaction_id  uuid,
        attempts        int         NOT NULL DEFAULT 0,
        last_error      text,
        paid_at         timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_invoices_status_check CHECK (status IN (${list(AD_INVOICE_STATUSES)})),
        CONSTRAINT ad_invoices_amount_check CHECK (amount_minor >= 0 AND spend_millis >= 0),
        CONSTRAINT ad_invoices_period_check CHECK (period_start <= period_end)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_invoices_business_idx ON ad_invoices (business_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_daily_stats (
        campaign_id    uuid        NOT NULL REFERENCES ad_campaigns (id) ON DELETE RESTRICT,
        day            date        NOT NULL,
        placement      text        NOT NULL,
        impressions    bigint      NOT NULL DEFAULT 0,
        clicks         bigint      NOT NULL DEFAULT 0,
        invalid_clicks bigint      NOT NULL DEFAULT 0,
        spend_millis   bigint      NOT NULL DEFAULT 0,
        leads          bigint      NOT NULL DEFAULT 0,
        conversions    bigint      NOT NULL DEFAULT 0,
        invoice_id     uuid        REFERENCES ad_invoices (id) ON DELETE RESTRICT,
        updated_at     timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (campaign_id, day, placement),
        CONSTRAINT ad_daily_stats_placement_check CHECK (placement IN (${list(AD_PLACEMENTS)})),
        CONSTRAINT ad_daily_stats_counts_check CHECK (
          impressions >= 0 AND clicks >= 0 AND invalid_clicks >= 0 AND spend_millis >= 0
          AND leads >= 0 AND conversions >= 0
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_daily_stats_unbilled_idx ON ad_daily_stats (campaign_id, day) WHERE invoice_id IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE ad_daily_stats`);
    await queryRunner.query(`DROP TABLE ad_invoices`);
    await queryRunner.query(`DROP TABLE ad_campaign_transitions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS ad_campaign_transitions_append_only()`);
    await queryRunner.query(`DROP TABLE ad_campaigns`);
    await queryRunner.query(`DROP TABLE ad_package_prices`);
    await queryRunner.query(`DROP TABLE ad_packages`);
    await queryRunner.query(`DROP TABLE advertisers`);
  }
}
