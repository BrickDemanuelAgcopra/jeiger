/**
 * P91c · `INT-1` (feature map §36 row 1; ADR-120): the integration provider
 * registry, its error log, and outbound webhooks.
 *
 * - `integration_providers` — the editable half of a catalogued provider
 *   (`INTEGRATION_PROVIDERS`). **No rows are seeded**: a provider with no row is
 *   enabled with no failover priority, which is exactly how every subsystem
 *   behaved before this migration, so the first administrator edit creates the
 *   row (an upsert). A vault credential is AES-256-GCM through identity's
 *   `CREDENTIAL_VAULT` (AAD `integration_providers.credential`).
 * - `integration_errors` — one row per provider failure: a code, never the
 *   vendor's message. Pruned by the writer as new errors arrive.
 * - `webhook_endpoints` — a business's or the platform's receiver; the signing
 *   secret is sealed (AAD `webhook_endpoints.secret`) because every delivery
 *   must sign with it — a hash could not.
 * - `webhook_deliveries` — one per (endpoint, domain event), which is what
 *   makes a redelivered event enqueue once; `webhook_delivery_attempts` its
 *   log, append-only by trigger on UPDATE (DELETE is retention, by cascade).
 *
 * `business_id` carries no foreign key, for `api_applications`' reason: the
 * business module owns `businesses`, and its erasure path is its own.
 */

import {
  INTEGRATION_PROVIDER_KEYS,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_OWNER_TYPES,
  WEBHOOK_TOPICS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class IntegrationsAndWebhooks1789008400000 implements MigrationInterface {
  name = 'IntegrationsAndWebhooks1789008400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE integration_providers (
        provider_key          text        NOT NULL,
        enabled               boolean     NOT NULL DEFAULT true,
        priority              integer     NULL,
        rate_limit_per_minute integer     NULL,
        settings              jsonb       NOT NULL DEFAULT '{}'::jsonb,
        credential_encrypted  bytea       NULL,
        -- The administrator who last edited the row; NULL once erased.
        updated_by            uuid        NULL,
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT integration_providers_pkey PRIMARY KEY (provider_key),
        CONSTRAINT integration_providers_provider_key_check
          CHECK (provider_key IN (${list(INTEGRATION_PROVIDER_KEYS)})),
        CONSTRAINT integration_providers_priority_check
          CHECK (priority IS NULL OR priority BETWEEN 1 AND 1000),
        CONSTRAINT integration_providers_rate_check
          CHECK (rate_limit_per_minute IS NULL OR rate_limit_per_minute BETWEEN 1 AND 1000000),
        CONSTRAINT integration_providers_settings_check
          CHECK (jsonb_typeof(settings) = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE integration_errors (
        id           bigint      GENERATED ALWAYS AS IDENTITY,
        provider_key text        NOT NULL,
        operation    text        NOT NULL,
        code         text        NOT NULL,
        occurred_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT integration_errors_pkey PRIMARY KEY (id),
        CONSTRAINT integration_errors_provider_key_check
          CHECK (provider_key IN (${list(INTEGRATION_PROVIDER_KEYS)})),
        CONSTRAINT integration_errors_operation_check CHECK (operation ~ '^[a-z_]{1,40}$'),
        CONSTRAINT integration_errors_code_check CHECK (code ~ '^[a-z0-9_]{1,64}$')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX integration_errors_provider_idx
        ON integration_errors (provider_key, occurred_at DESC)
    `);
    await queryRunner.query(
      `CREATE INDEX integration_errors_occurred_idx ON integration_errors (occurred_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE webhook_endpoints (
        id                uuid        NOT NULL DEFAULT gen_random_uuid(),
        owner_type        text        NOT NULL,
        business_id       uuid        NULL,
        url               text        NOT NULL,
        description       text        NULL,
        topics            text[]      NOT NULL,
        status            text        NOT NULL DEFAULT 'active',
        secret_encrypted  bytea       NOT NULL,
        secret_hint       text        NOT NULL,
        -- Who registered and last changed it; NULL once erased (the endpoint is
        -- the business's, not the person's).
        created_by        uuid        NULL,
        updated_by        uuid        NULL,
        last_delivered_at timestamptz NULL,
        last_failed_at    timestamptz NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT webhook_endpoints_pkey PRIMARY KEY (id),
        CONSTRAINT webhook_endpoints_owner_type_check
          CHECK (owner_type IN (${list(WEBHOOK_OWNER_TYPES)})),
        CONSTRAINT webhook_endpoints_status_check
          CHECK (status IN (${list(WEBHOOK_ENDPOINT_STATUSES)})),
        -- A business's endpoint names it; the platform's names nobody.
        CONSTRAINT webhook_endpoints_owner_check
          CHECK ((owner_type = 'business') = (business_id IS NOT NULL)),
        CONSTRAINT webhook_endpoints_topics_check
          CHECK (cardinality(topics) >= 1 AND topics <@ ARRAY[${list(WEBHOOK_TOPICS)}]::text[]),
        CONSTRAINT webhook_endpoints_url_check
          CHECK (char_length(url) BETWEEN 8 AND 2048 AND url ~ '^https?://'),
        CONSTRAINT webhook_endpoints_description_check
          CHECK (description IS NULL OR char_length(description) <= 200)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX webhook_endpoints_business_idx ON webhook_endpoints (business_id, created_at)
        WHERE business_id IS NOT NULL
    `);
    // The fan-out's read: active endpoints hearing a topic.
    await queryRunner.query(`
      CREATE INDEX webhook_endpoints_topics_idx ON webhook_endpoints USING gin (topics)
        WHERE status = 'active'
    `);

    await queryRunner.query(`
      CREATE TABLE webhook_deliveries (
        id               uuid        NOT NULL DEFAULT gen_random_uuid(),
        endpoint_id      uuid        NOT NULL REFERENCES webhook_endpoints (id) ON DELETE CASCADE,
        event_id         uuid        NOT NULL,
        topic            text        NOT NULL,
        payload          jsonb       NOT NULL,
        status           text        NOT NULL DEFAULT 'pending',
        -- Every attempt ever made, so the log numbers them uniquely.
        attempts         integer     NOT NULL DEFAULT 0,
        -- Attempts since the delivery last (re)entered 'pending'; the schedule
        -- reads this one, so a manual redelivery gets the whole schedule.
        cycle_attempts   integer     NOT NULL DEFAULT 0,
        next_attempt_at  timestamptz NULL,
        last_status_code integer     NULL,
        last_error_code  text        NULL,
        delivered_at     timestamptz NULL,
        finished_at      timestamptz NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT webhook_deliveries_pkey PRIMARY KEY (id),
        CONSTRAINT webhook_deliveries_event_key UNIQUE (endpoint_id, event_id),
        CONSTRAINT webhook_deliveries_topic_check CHECK (topic IN (${list(WEBHOOK_TOPICS)})),
        CONSTRAINT webhook_deliveries_status_check
          CHECK (status IN (${list(WEBHOOK_DELIVERY_STATUSES)})),
        CONSTRAINT webhook_deliveries_attempts_check
          CHECK (attempts >= 0 AND cycle_attempts >= 0 AND cycle_attempts <= attempts),
        -- Waiting is exactly "has a next attempt"; finished is exactly "has an end".
        CONSTRAINT webhook_deliveries_pending_check
          CHECK ((status = 'pending') = (next_attempt_at IS NOT NULL)),
        CONSTRAINT webhook_deliveries_finished_check
          CHECK ((status = 'pending') = (finished_at IS NULL)),
        CONSTRAINT webhook_deliveries_delivered_check
          CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at)
        WHERE status = 'pending'
    `);
    await queryRunner.query(`
      CREATE INDEX webhook_deliveries_endpoint_idx
        ON webhook_deliveries (endpoint_id, created_at DESC, id)
    `);
    await queryRunner.query(`
      CREATE INDEX webhook_deliveries_finished_idx ON webhook_deliveries (finished_at)
        WHERE finished_at IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE webhook_delivery_attempts (
        delivery_id  uuid        NOT NULL REFERENCES webhook_deliveries (id) ON DELETE CASCADE,
        attempt      integer     NOT NULL,
        attempted_at timestamptz NOT NULL,
        status_code  integer     NULL,
        error_code   text        NULL,
        duration_ms  integer     NOT NULL,
        CONSTRAINT webhook_delivery_attempts_pkey PRIMARY KEY (delivery_id, attempt),
        CONSTRAINT webhook_delivery_attempts_attempt_check CHECK (attempt >= 1),
        CONSTRAINT webhook_delivery_attempts_duration_check CHECK (duration_ms >= 0),
        CONSTRAINT webhook_delivery_attempts_outcome_check
          CHECK (status_code IS NOT NULL OR error_code IS NOT NULL),
        CONSTRAINT webhook_delivery_attempts_code_check
          CHECK (error_code IS NULL OR error_code ~ '^[a-z0-9_]{1,64}$')
      )
    `);
    await queryRunner.query(`
      CREATE FUNCTION webhook_delivery_attempts_immutable() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'webhook_delivery_attempts is append-only; % is not permitted', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER webhook_delivery_attempts_no_update
        BEFORE UPDATE ON webhook_delivery_attempts
        FOR EACH ROW EXECUTE FUNCTION webhook_delivery_attempts_immutable()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS webhook_delivery_attempts`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS webhook_delivery_attempts_immutable()`);
    await queryRunner.query(`DROP TABLE IF EXISTS webhook_deliveries`);
    await queryRunner.query(`DROP TABLE IF EXISTS webhook_endpoints`);
    await queryRunner.query(`DROP TABLE IF EXISTS integration_errors`);
    await queryRunner.query(`DROP TABLE IF EXISTS integration_providers`);
  }
}
