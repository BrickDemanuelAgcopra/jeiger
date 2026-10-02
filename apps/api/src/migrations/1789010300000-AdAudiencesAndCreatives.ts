/**
 * Enterprise audiences and the creative engine (P101g · `ADS-3`; feature map
 * §26 row 4; PDD §5.2; ADR-145).
 *
 * - **`ad_audiences`** — an organization's saved rules: a name and a closed
 *   vocabulary of rules (`AdAudienceRulesSchema`). No column holds a person:
 *   each rule is asked about one viewer at the serve, of the module that owns
 *   its fact, and retargeting is remembered in Redis only (q992).
 * - **`ad_campaigns.audience_id`** — the audience an `enterprise` campaign is
 *   served to. Only that kind may name one. Deleting an audience is refused
 *   while a campaign that is not completed or cancelled names it, so the
 *   `SET NULL` here only ever detaches a finished campaign.
 * - **`ad_creative_variants`** — further creatives on an `enterprise`
 *   campaign: `standard`, `co_branded` (a partner listing approves before
 *   review) or `dynamic` (a template filled per served location). Each is
 *   reviewed by itself.
 *
 * Backward-compatible with the release before it (`docs/RELEASE.md`): two new
 * tables nothing older reads, and a nullable column it never writes — the
 * previous release serves a campaign that names an audience to everybody, so a
 * rollback widens those campaigns until the roll forward (ADR-145
 * Consequences).
 */

import {
  AD_CREATIVE_VARIANT_KINDS,
  AD_CREATIVE_VARIANT_STATUSES,
  AD_CTA_KEYS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class AdAudiencesAndCreatives1789010300000 implements MigrationInterface {
  name = 'AdAudiencesAndCreatives1789010300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE ad_audiences (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid        NOT NULL,
        name            text        NOT NULL,
        rules           jsonb       NOT NULL,
        created_by      uuid,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_audiences_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 80),
        CONSTRAINT ad_audiences_rules_check
          CHECK (jsonb_typeof(rules) = 'array' AND jsonb_array_length(rules) BETWEEN 1 AND 5)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_audiences_name_key ON ad_audiences (organization_id, lower(name))`,
    );

    await queryRunner.query(
      `ALTER TABLE ad_campaigns
         ADD COLUMN audience_id uuid REFERENCES ad_audiences (id) ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE ad_campaigns
         ADD CONSTRAINT ad_campaigns_audience_check
         CHECK (audience_id IS NULL OR kind = 'enterprise')`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_campaigns_audience_idx ON ad_campaigns (audience_id)
         WHERE audience_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_creative_variants (
        id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id         uuid        NOT NULL REFERENCES ad_campaigns (id),
        organization_id     uuid        NOT NULL,
        kind                text        NOT NULL,
        status              text        NOT NULL DEFAULT 'draft',
        headline            text        NOT NULL,
        body                text,
        image_media_id      uuid,
        cta                 text        NOT NULL,
        partner_business_id uuid,
        partner_decided_by  uuid,
        partner_decided_at  timestamptz,
        review_note         text,
        reviewed_by         uuid,
        reviewed_at         timestamptz,
        created_by          uuid,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_creative_variants_kind_check CHECK (kind IN (${list(AD_CREATIVE_VARIANT_KINDS)})),
        CONSTRAINT ad_creative_variants_status_check
          CHECK (status IN (${list(AD_CREATIVE_VARIANT_STATUSES)})),
        CONSTRAINT ad_creative_variants_cta_check CHECK (cta IN (${list(AD_CTA_KEYS)})),
        -- A co-branded creative names its partner, and no other kind does (each implication alone).
        CONSTRAINT ad_creative_variants_partner_check
          CHECK ((kind <> 'co_branded' OR partner_business_id IS NOT NULL)
                 AND (kind = 'co_branded' OR partner_business_id IS NULL)),
        -- A partner's decision is recorded only on a co-branded creative.
        CONSTRAINT ad_creative_variants_partner_decision_check
          CHECK (partner_decided_at IS NULL OR partner_business_id IS NOT NULL),
        CONSTRAINT ad_creative_variants_headline_check CHECK (length(headline) BETWEEN 1 AND 60),
        CONSTRAINT ad_creative_variants_body_check CHECK (body IS NULL OR length(body) <= 140)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_creative_variants_campaign_idx ON ad_creative_variants (campaign_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_creative_variants_status_idx ON ad_creative_variants (status, updated_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_creative_variants_partner_idx ON ad_creative_variants (partner_business_id)
         WHERE partner_business_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ad_creative_variants`);
    await queryRunner.query(
      `ALTER TABLE ad_campaigns DROP CONSTRAINT IF EXISTS ad_campaigns_audience_check`,
    );
    await queryRunner.query(`ALTER TABLE ad_campaigns DROP COLUMN IF EXISTS audience_id`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_audiences`);
  }
}
