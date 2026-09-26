/**
 * P91 · TASK-091a — the public API (`INT-1`, `MON-3`; ADR-118).
 *
 * 1. **`api_plans`** — a tier: what feature map §39 gives the plan builder
 *    ("included calls, rate limits, fields per tier") and its monthly price.
 *    Ships **empty**: Base/Enhanced/Premium are §39's "e.g.", not a catalogue.
 * 2. **`api_applications`** — a business's integration, pinned to one tier and
 *    one API version. Suspended, never deleted: its usage is billing evidence.
 * 3. **`api_keys`** and **`api_oauth_clients`** — credentials. Only the SHA-256
 *    of a secret is stored; a key's first characters are kept for recognising it
 *    on a screen. Revocation is a status with its instant (a CHECK ties the two).
 * 4. **`api_usage_daily`** — calls per application, UTC day and resource,
 *    copied from Redis by the flush with `GREATEST`, so a replayed flush never
 *    lowers a count and never doubles one.
 * 5. **`api_usage_monthly`** — the rollup, recomputed from the daily rows and
 *    frozen (`closed`) once its month has ended.
 *
 * Status and resource vocabularies are written in the watched
 * `col IN (${list(X)})` form. `scopes` is an array and is validated by the
 * service, not by a CHECK a catalogue test could not watch.
 *
 * Backward-compatible with the release before it: six new tables, nothing an
 * older build reads.
 */

import {
  API_APPLICATION_STATUSES,
  API_CREDENTIAL_STATUSES,
  API_PLAN_STATUSES,
  API_USAGE_MONTH_STATUSES,
  PUBLIC_API_RESOURCES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreatePublicApi1789008200000 implements MigrationInterface {
  name = 'CreatePublicApi1789008200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE api_plans (
        id                        uuid        NOT NULL DEFAULT gen_random_uuid(),
        slug                      text        NOT NULL,
        name                      text        NOT NULL,
        description               text        NULL,
        status                    text        NOT NULL DEFAULT 'draft',
        included_calls_per_month  bigint      NOT NULL,
        rate_limit_per_minute     integer     NOT NULL,
        scopes                    text[]      NOT NULL DEFAULT '{}'::text[],
        fields_json               jsonb       NOT NULL DEFAULT '{}'::jsonb,
        price_minor               bigint      NOT NULL DEFAULT 0,
        currency                  char(3)     NOT NULL,
        updated_by                uuid        NULL,
        created_at                timestamptz NOT NULL DEFAULT now(),
        updated_at                timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_plans_pkey PRIMARY KEY (id),
        CONSTRAINT api_plans_slug_unique UNIQUE (slug),
        CONSTRAINT api_plans_status_check CHECK (status IN (${list(API_PLAN_STATUSES)})),
        CONSTRAINT api_plans_included_check CHECK (included_calls_per_month >= 0),
        CONSTRAINT api_plans_rate_check CHECK (rate_limit_per_minute >= 1),
        CONSTRAINT api_plans_price_check CHECK (price_minor >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE api_applications (
        id                uuid        NOT NULL DEFAULT gen_random_uuid(),
        business_id       uuid        NOT NULL,
        api_plan_id       uuid        NOT NULL REFERENCES api_plans (id) ON DELETE RESTRICT,
        name              text        NOT NULL,
        description       text        NULL,
        status            text        NOT NULL DEFAULT 'active',
        suspended_reason  text        NULL,
        suspended_at      timestamptz NULL,
        api_version       text        NOT NULL,
        created_by        uuid        NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_applications_pkey PRIMARY KEY (id),
        CONSTRAINT api_applications_status_check
          CHECK (status IN (${list(API_APPLICATION_STATUSES)})),
        -- A suspension says why and when; an active application carries neither.
        CONSTRAINT api_applications_suspension_check
          CHECK ((status = 'suspended') = (suspended_at IS NOT NULL AND suspended_reason IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX api_applications_business_idx ON api_applications (business_id, created_at)`,
    );

    // Two statements rather than a loop over the table name: `check-catalogues`
    // watches a CHECK only when its constraint name is written out, and a
    // `${table}_status_check` would leave `API_CREDENTIAL_STATUSES` unwatched.
    await queryRunner.query(`
      CREATE TABLE api_keys (
        id              uuid        NOT NULL DEFAULT gen_random_uuid(),
        application_id  uuid        NOT NULL REFERENCES api_applications (id) ON DELETE CASCADE,
        name            text        NOT NULL,
        key_hash        text        NOT NULL,
        prefix          text        NOT NULL,
        allowed_cidrs   text[]      NOT NULL DEFAULT '{}'::text[],
        last_used_at    timestamptz NULL,
        scopes          text[]      NOT NULL,
        status          text        NOT NULL DEFAULT 'active',
        created_by      uuid        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        revoked_at      timestamptz NULL,
        revoked_by      uuid        NULL,
        CONSTRAINT api_keys_pkey PRIMARY KEY (id),
        CONSTRAINT api_keys_status_check CHECK (status IN (${list(API_CREDENTIAL_STATUSES)})),
        CONSTRAINT api_keys_revoked_check CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
        CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE api_oauth_clients (
        id              uuid        NOT NULL DEFAULT gen_random_uuid(),
        application_id  uuid        NOT NULL REFERENCES api_applications (id) ON DELETE CASCADE,
        name            text        NOT NULL,
        client_id       text        NOT NULL,
        secret_hash     text        NOT NULL,
        scopes          text[]      NOT NULL,
        status          text        NOT NULL DEFAULT 'active',
        created_by      uuid        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        revoked_at      timestamptz NULL,
        revoked_by      uuid        NULL,
        CONSTRAINT api_oauth_clients_pkey PRIMARY KEY (id),
        CONSTRAINT api_oauth_clients_status_check CHECK (status IN (${list(API_CREDENTIAL_STATUSES)})),
        CONSTRAINT api_oauth_clients_revoked_check
          CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
        CONSTRAINT api_oauth_clients_scopes_check CHECK (cardinality(scopes) >= 1)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX api_keys_application_idx ON api_keys (application_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX api_oauth_clients_application_idx ON api_oauth_clients (application_id, created_at)`,
    );
    await queryRunner.query(`CREATE UNIQUE INDEX api_keys_hash_unique ON api_keys (key_hash)`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX api_oauth_clients_client_id_unique ON api_oauth_clients (client_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE api_usage_daily (
        application_id  uuid        NOT NULL REFERENCES api_applications (id) ON DELETE CASCADE,
        day             date        NOT NULL,
        resource        text        NOT NULL,
        calls           bigint      NOT NULL,
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_usage_daily_pkey PRIMARY KEY (application_id, day, resource),
        CONSTRAINT api_usage_daily_resource_check CHECK (resource IN (${list(PUBLIC_API_RESOURCES)})),
        CONSTRAINT api_usage_daily_calls_check CHECK (calls >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE api_usage_monthly (
        application_id        uuid        NOT NULL REFERENCES api_applications (id) ON DELETE CASCADE,
        month                 text        NOT NULL,
        api_plan_id           uuid        NOT NULL REFERENCES api_plans (id) ON DELETE RESTRICT,
        included_calls        bigint      NOT NULL,
        calls                 bigint      NOT NULL,
        overage_calls         bigint      NOT NULL,
        overage_amount_minor  bigint      NOT NULL,
        currency              char(3)     NOT NULL,
        fee_schedule_id       uuid        NULL,
        status                text        NOT NULL DEFAULT 'open',
        computed_at           timestamptz NOT NULL,
        closed_at             timestamptz NULL,
        CONSTRAINT api_usage_monthly_pkey PRIMARY KEY (application_id, month),
        CONSTRAINT api_usage_monthly_month_check CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        CONSTRAINT api_usage_monthly_status_check
          CHECK (status IN (${list(API_USAGE_MONTH_STATUSES)})),
        CONSTRAINT api_usage_monthly_closed_check CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
        CONSTRAINT api_usage_monthly_figures_check
          CHECK (included_calls >= 0 AND calls >= 0 AND overage_calls >= 0
                 AND overage_calls <= calls AND overage_amount_minor >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX api_usage_monthly_open_idx ON api_usage_monthly (month) WHERE status = 'open'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'api_usage_monthly',
      'api_usage_daily',
      'api_oauth_clients',
      'api_keys',
      'api_applications',
      'api_plans',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- dependants first, in order.
      await queryRunner.query(`DROP TABLE IF EXISTS ${table}`);
    }
  }
}
