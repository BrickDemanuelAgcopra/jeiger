/**
 * SDK licences, their keys and their metering — P107 · TASK-107c (`MON-4` "SDK
 * licensing"; feature map §39 "Third-party technology / SDK licensing"; ADR-172).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `sdk_licences` | one licence JEIGER issued to a licensee partner: its engines, rate limit and term |
 * | `sdk_keys` | one `jsk_` key of a licence, stored as the SHA-256 of the secret |
 * | `sdk_usage_daily` | one licence's served calls to one engine on one UTC day |
 * | `sdk_usage_monthly` | the same, recomputed for one UTC month; frozen once `closed` |
 *
 * ## What the database holds
 *
 * 1. **A licence covers at least one catalogued engine, each once**, and its
 *    term never ends before it starts; `state_reason` is set exactly when the
 *    licence is suspended or ended.
 * 2. **A key is unique by its hash**, and revocation is a status with its
 *    instant (one CHECK ties the two), the public API's shape.
 * 3. **Usage counts catalogued engines** and never goes negative; a month is
 *    `closed` exactly when it says when.
 *
 * No foreign key onto `partners` (ADR-172 §1, the `transactions.brand_id`
 * precedent): partners are never deleted, and a suite that takes the
 * affiliates migration down would otherwise have to take this one down first.
 * Keys and usage reference their licence, which is never deleted either.
 *
 * Backward-compatible with the release before it: four new tables nothing
 * earlier reads. `down` drops them.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  SDK_ENGINES,
  SDK_KEY_STATUSES,
  SDK_LICENCE_STATES,
  SDK_USAGE_MONTH_STATUSES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class SdkLicensing1789011800000 implements MigrationInterface {
  name = 'SdkLicensing1789011800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE sdk_licences (
        id                     uuid        NOT NULL DEFAULT gen_random_uuid(),
        partner_id             uuid        NOT NULL,
        name                   text        NOT NULL,
        engines                text[]      NOT NULL,
        rate_limit_per_minute  integer     NOT NULL,
        starts_on              date        NOT NULL,
        ends_on                date,
        state                  text        NOT NULL DEFAULT 'draft',
        state_reason           text,
        created_by             uuid,
        updated_by             uuid,
        created_at             timestamptz NOT NULL DEFAULT now(),
        updated_at             timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT sdk_licences_pkey PRIMARY KEY (id),
        CONSTRAINT sdk_licences_state_check CHECK (state IN (${list(SDK_LICENCE_STATES)})),
        CONSTRAINT sdk_licences_engines_check
          CHECK (cardinality(engines) >= 1 AND engines <@ ARRAY[${list(SDK_ENGINES)}]::text[]),
        CONSTRAINT sdk_licences_rate_check CHECK (rate_limit_per_minute >= 1),
        CONSTRAINT sdk_licences_term_check CHECK (ends_on IS NULL OR ends_on >= starts_on),
        CONSTRAINT sdk_licences_reason_check
          CHECK ((state IN ('suspended', 'ended')) = (state_reason IS NOT NULL))
      )
    `);
    // A duplicate engine is refused by the write's schema; an array CHECK cannot say it.
    await queryRunner.query(
      `CREATE INDEX sdk_licences_partner_idx ON sdk_licences (partner_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX sdk_licences_list_idx ON sdk_licences (created_at DESC, id DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE sdk_keys (
        id              uuid        NOT NULL DEFAULT gen_random_uuid(),
        licence_id      uuid        NOT NULL REFERENCES sdk_licences (id) ON DELETE RESTRICT,
        name            text        NOT NULL,
        key_hash        text        NOT NULL,
        prefix          text        NOT NULL,
        allowed_cidrs   text[]      NOT NULL DEFAULT '{}'::text[],
        status          text        NOT NULL DEFAULT 'active',
        last_used_at    timestamptz,
        created_by      uuid,
        revoked_by      uuid,
        created_at      timestamptz NOT NULL DEFAULT now(),
        revoked_at      timestamptz,
        CONSTRAINT sdk_keys_pkey PRIMARY KEY (id),
        CONSTRAINT sdk_keys_hash_unique UNIQUE (key_hash),
        CONSTRAINT sdk_keys_status_check CHECK (status IN (${list(SDK_KEY_STATUSES)})),
        CONSTRAINT sdk_keys_revoked_check CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX sdk_keys_licence_idx ON sdk_keys (licence_id, created_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE sdk_usage_daily (
        licence_id  uuid        NOT NULL REFERENCES sdk_licences (id) ON DELETE RESTRICT,
        day         date        NOT NULL,
        engine      text        NOT NULL,
        calls       bigint      NOT NULL,
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT sdk_usage_daily_pkey PRIMARY KEY (licence_id, day, engine),
        CONSTRAINT sdk_usage_daily_engine_check CHECK (engine IN (${list(SDK_ENGINES)})),
        CONSTRAINT sdk_usage_daily_calls_check CHECK (calls >= 0)
      )
    `);
    await queryRunner.query(`CREATE INDEX sdk_usage_daily_day_idx ON sdk_usage_daily (day)`);

    await queryRunner.query(`
      CREATE TABLE sdk_usage_monthly (
        licence_id   uuid        NOT NULL REFERENCES sdk_licences (id) ON DELETE RESTRICT,
        month        text        NOT NULL,
        engine       text        NOT NULL,
        calls        bigint      NOT NULL,
        status       text        NOT NULL DEFAULT 'open',
        computed_at  timestamptz NOT NULL,
        closed_at    timestamptz,
        CONSTRAINT sdk_usage_monthly_pkey PRIMARY KEY (licence_id, month, engine),
        CONSTRAINT sdk_usage_monthly_month_check CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        CONSTRAINT sdk_usage_monthly_engine_check CHECK (engine IN (${list(SDK_ENGINES)})),
        CONSTRAINT sdk_usage_monthly_status_check
          CHECK (status IN (${list(SDK_USAGE_MONTH_STATUSES)})),
        CONSTRAINT sdk_usage_monthly_closed_check
          CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
        CONSTRAINT sdk_usage_monthly_calls_check CHECK (calls >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX sdk_usage_monthly_open_idx ON sdk_usage_monthly (month) WHERE status = 'open'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS sdk_usage_monthly`);
    await queryRunner.query(`DROP TABLE IF EXISTS sdk_usage_daily`);
    await queryRunner.query(`DROP TABLE IF EXISTS sdk_keys`);
    await queryRunner.query(`DROP TABLE IF EXISTS sdk_licences`);
  }
}
