/**
 * Offline attribution: the Conversion API, Store Visits and call tracking
 * (P101d · `ADS-3`; feature map §26 row 4; PDD §5.2; ADR-144).
 *
 * - **`ad_conversion_keys`** — an organization's signing keys for the
 *   Conversion API. The secret is **sealed**, not hashed (AAD
 *   `ad_conversion_keys.secret`), because every report is verified with it —
 *   the `webhook_endpoints.secret` reasoning pointed the other way.
 * - **`ad_offline_conversions`** — one credited conversion per served unit:
 *   `impression_id` is unique, so a unit converts once whichever source heard
 *   it first, and `(organization_id, external_id)` makes the advertiser's own
 *   id idempotent. No column names a person, a place or a device (q984).
 * - **`ad_tracking_numbers`** — a number bought for one campaign at one
 *   location; one live number per pair, and a live E.164 is never two rows.
 * - **`ad_tracked_calls`** — one row per call the provider reports, unique
 *   on its call reference, so a redelivered webhook counts once. The caller's
 *   number is never stored (q986).
 *
 * Backward-compatible with the release before it (`docs/RELEASE.md`): four
 * new tables nothing older reads.
 */

import { AD_CONVERSION_SOURCES, AD_PLACEMENTS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class AdsOfflineAttribution1789010200000 implements MigrationInterface {
  name = 'AdsOfflineAttribution1789010200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE ad_conversion_keys (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id  uuid        NOT NULL,
        secret_encrypted bytea       NOT NULL,
        secret_hint      text        NOT NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        last_used_at     timestamptz,
        revoked_at       timestamptz,
        CONSTRAINT ad_conversion_keys_hint_check CHECK (length(secret_hint) BETWEEN 1 AND 16)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_conversion_keys_organization_idx
         ON ad_conversion_keys (organization_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_offline_conversions (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id     uuid        NOT NULL REFERENCES ad_campaigns (id),
        organization_id uuid        NOT NULL,
        impression_id   text        NOT NULL,
        source          text        NOT NULL,
        placement       text        NOT NULL,
        campaign_day    date        NOT NULL,
        location_id     uuid,
        external_id     text,
        occurred_at     timestamptz NOT NULL,
        recorded_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_offline_conversions_unit_key UNIQUE (impression_id),
        CONSTRAINT ad_offline_conversions_source_check
          CHECK (source IN (${list(AD_CONVERSION_SOURCES)})),
        CONSTRAINT ad_offline_conversions_placement_check
          CHECK (placement IN (${list(AD_PLACEMENTS)})),
        -- The advertiser's own id is the Conversion API's, and only its.
        CONSTRAINT ad_offline_conversions_external_check
          CHECK ((source <> 'api' OR external_id IS NOT NULL)
                 AND (source <> 'store_visit' OR external_id IS NULL)
                 AND (external_id IS NULL OR length(external_id) BETWEEN 1 AND 128))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_offline_conversions_external_key
         ON ad_offline_conversions (organization_id, external_id) WHERE external_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_offline_conversions_campaign_idx
         ON ad_offline_conversions (campaign_id, campaign_day)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_tracking_numbers (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid        NOT NULL,
        campaign_id     uuid        NOT NULL REFERENCES ad_campaigns (id),
        business_id     uuid        NOT NULL,
        number          text        NOT NULL,
        provider        text        NOT NULL,
        provider_ref    text        NOT NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        released_at     timestamptz,
        CONSTRAINT ad_tracking_numbers_number_check CHECK (number ~ '^\\+[1-9][0-9]{1,14}$')
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_tracking_numbers_live_number_key
         ON ad_tracking_numbers (number) WHERE released_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_tracking_numbers_live_location_key
         ON ad_tracking_numbers (campaign_id, business_id) WHERE released_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_tracking_numbers_organization_idx
         ON ad_tracking_numbers (organization_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_tracked_calls (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        tracking_number_id uuid        NOT NULL REFERENCES ad_tracking_numbers (id),
        campaign_id        uuid        NOT NULL,
        organization_id    uuid        NOT NULL,
        business_id        uuid        NOT NULL,
        provider           text        NOT NULL,
        call_ref           text        NOT NULL,
        campaign_day       date        NOT NULL,
        started_at         timestamptz NOT NULL,
        duration_seconds   int,
        CONSTRAINT ad_tracked_calls_call_key UNIQUE (provider, call_ref),
        CONSTRAINT ad_tracked_calls_duration_check
          CHECK (duration_seconds IS NULL OR duration_seconds >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_tracked_calls_campaign_idx ON ad_tracked_calls (campaign_id, campaign_day)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ad_tracked_calls`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_tracking_numbers`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_offline_conversions`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_conversion_keys`);
  }
}
