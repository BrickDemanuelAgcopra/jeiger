/**
 * P91b · TASK-091b — the public API's invoicing and abuse detection (`MON-3`,
 * `MON-1`; ADR-119).
 *
 * 1. **`api_applications.billing_status`** — a second machine beside `status`
 *    (the P76 rule: two things that fail separately get two columns). An
 *    administrator's suspension and an unpaid invoice are decided, and lifted,
 *    by different people; one column would let paying an invoice reinstate an
 *    application an administrator suspended.
 * 2. **`api_billing_accounts`** — per business, the member whose saved card pays
 *    (the ads module's `advertisers.billing_user_id`, for its reason: every card
 *    JEIGER holds is a person's, q501).
 * 3. **`api_invoices`** — one per closed application-month, its terms fixed when
 *    it is raised (the tier price, the overage the rollup priced, the payer). A
 *    foreign key to the **closed** `api_usage_monthly` row it bills; the unique
 *    `(application_id, month)` is what makes a second billing run raise nothing.
 * 4. **`api_usage_signals_daily`** — the two counters the detectors read
 *    (rate-limited refusals, cursor-paged list calls), flushed beside the meter.
 * 5. **`api_abuse_detections`** — a finding is recorded **before** it is filed,
 *    once per application, UTC day and kind (P64's rule).
 * 6. **`api_usage_alerts`** — which alert percentages were already sent for an
 *    application-month, so each is sent once.
 *
 * Every vocabulary is a plain `col IN (${list(X)})` CHECK so
 * `check-catalogues.test.ts` watches it. Backward-compatible with the release
 * before it: one column with a default and five new tables.
 */

import {
  API_ABUSE_KINDS,
  API_BILLING_STATUSES,
  API_INVOICE_STATUSES,
  API_USAGE_SIGNALS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class PublicApiBilling1789008300000 implements MigrationInterface {
  name = 'PublicApiBilling1789008300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE api_applications ADD COLUMN billing_status text NOT NULL DEFAULT 'current'`,
    );
    await queryRunner.query(`
      ALTER TABLE api_applications ADD CONSTRAINT api_applications_billing_status_check
        CHECK (billing_status IN (${list(API_BILLING_STATUSES)}))
    `);

    await queryRunner.query(`
      CREATE TABLE api_billing_accounts (
        business_id      uuid        NOT NULL,
        billing_user_id  uuid        NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_billing_accounts_pkey PRIMARY KEY (business_id)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE api_invoices (
        id                    uuid        NOT NULL DEFAULT gen_random_uuid(),
        application_id        uuid        NOT NULL,
        month                 text        NOT NULL,
        business_id           uuid        NOT NULL,
        api_plan_id           uuid        NOT NULL REFERENCES api_plans (id) ON DELETE RESTRICT,
        plan_price_minor      bigint      NOT NULL,
        overage_calls         bigint      NOT NULL,
        overage_amount_minor  bigint      NOT NULL,
        amount_minor          bigint      NOT NULL,
        currency              char(3)     NOT NULL,
        billing_user_id       uuid        NULL,
        status                text        NOT NULL,
        attempts              integer     NOT NULL DEFAULT 0,
        transaction_id        uuid        NULL,
        last_error            text        NULL,
        paid_at               timestamptz NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_invoices_pkey PRIMARY KEY (id),
        CONSTRAINT api_invoices_month_unique UNIQUE (application_id, month),
        CONSTRAINT api_invoices_month_fkey FOREIGN KEY (application_id, month)
          REFERENCES api_usage_monthly (application_id, month) ON DELETE RESTRICT,
        CONSTRAINT api_invoices_status_check CHECK (status IN (${list(API_INVOICE_STATUSES)})),
        CONSTRAINT api_invoices_figures_check
          CHECK (plan_price_minor >= 0 AND overage_calls >= 0 AND overage_amount_minor >= 0
                 AND amount_minor = plan_price_minor + overage_amount_minor AND attempts >= 0),
        -- A month that cost nothing is never a charge, and a charge is never for nothing.
        CONSTRAINT api_invoices_nothing_due_check
          CHECK ((status = 'nothing_due') = (amount_minor = 0)),
        CONSTRAINT api_invoices_paid_check CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
        -- A paid invoice cites the ledger row that paid it.
        CONSTRAINT api_invoices_paid_transaction_check
          CHECK (status <> 'paid' OR transaction_id IS NOT NULL)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX api_invoices_business_idx ON api_invoices (business_id, month DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX api_invoices_open_idx ON api_invoices (created_at) WHERE status = 'pending'`,
    );

    await queryRunner.query(`
      CREATE TABLE api_usage_signals_daily (
        application_id  uuid        NOT NULL REFERENCES api_applications (id) ON DELETE CASCADE,
        day             date        NOT NULL,
        signal          text        NOT NULL,
        count           bigint      NOT NULL,
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_usage_signals_daily_pkey PRIMARY KEY (application_id, day, signal),
        CONSTRAINT api_usage_signals_daily_signal_check
          CHECK (signal IN (${list(API_USAGE_SIGNALS)})),
        CONSTRAINT api_usage_signals_daily_count_check CHECK (count >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX api_usage_signals_daily_day_idx ON api_usage_signals_daily (day)`,
    );

    await queryRunner.query(`
      CREATE TABLE api_abuse_detections (
        id              uuid        NOT NULL DEFAULT gen_random_uuid(),
        application_id  uuid        NOT NULL REFERENCES api_applications (id) ON DELETE CASCADE,
        business_id     uuid        NOT NULL,
        day             date        NOT NULL,
        kind            text        NOT NULL,
        observed        bigint      NOT NULL,
        threshold       bigint      NOT NULL,
        case_id         uuid        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_abuse_detections_pkey PRIMARY KEY (id),
        CONSTRAINT api_abuse_detections_once UNIQUE (application_id, day, kind),
        CONSTRAINT api_abuse_detections_kind_check CHECK (kind IN (${list(API_ABUSE_KINDS)})),
        CONSTRAINT api_abuse_detections_figures_check CHECK (threshold >= 1 AND observed >= threshold)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX api_abuse_detections_created_idx ON api_abuse_detections (created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE api_usage_alerts (
        application_id  uuid        NOT NULL REFERENCES api_applications (id) ON DELETE CASCADE,
        month           text        NOT NULL,
        percent         integer     NOT NULL,
        sent_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_usage_alerts_pkey PRIMARY KEY (application_id, month, percent),
        CONSTRAINT api_usage_alerts_percent_check CHECK (percent >= 1)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'api_usage_alerts',
      'api_abuse_detections',
      'api_usage_signals_daily',
      'api_invoices',
      'api_billing_accounts',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- dependants first, in order.
      await queryRunner.query(`DROP TABLE IF EXISTS ${table}`);
    }
    await queryRunner.query(
      `ALTER TABLE api_applications DROP CONSTRAINT IF EXISTS api_applications_billing_status_check`,
    );
    await queryRunner.query(`ALTER TABLE api_applications DROP COLUMN IF EXISTS billing_status`);
  }
}
