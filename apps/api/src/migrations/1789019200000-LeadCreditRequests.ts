/**
 * A credit asked for an invalid sponsored lead — TASK-323 (`SVC-2`, PRD §12
 * q1516, PDD §8.17).
 *
 * | object | change |
 * |---|---|
 * | `service_lead_credit_requests` | new: one per sponsored lead, asked by its business and decided by an administrator |
 *
 * The amount and the currency are fixed when it is asked, from the click the
 * lead was charged; an approval names the `ad_credits` grant it produced, and
 * the two are written in one transaction, so an approved request always has
 * its credit and a credit is never granted twice for one lead.
 *
 * **Backward-compatible.** A new table the release before never touches.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { LEAD_CREDIT_REASONS, LEAD_CREDIT_STATUSES } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class LeadCreditRequests1789019200000 implements MigrationInterface {
  name = 'LeadCreditRequests1789019200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE service_lead_credit_requests (
        lead_id       uuid        PRIMARY KEY REFERENCES service_leads (id) ON DELETE CASCADE,
        -- No foreign keys: a listing and a campaign are other modules' rows.
        business_id   uuid        NOT NULL,
        campaign_id   uuid        NOT NULL,
        reason        text        NOT NULL,
        note          text,
        status        text        NOT NULL DEFAULT 'pending',
        amount_minor  bigint      NOT NULL,
        currency      char(3)     NOT NULL,
        requested_at  timestamptz NOT NULL DEFAULT now(),
        decided_at    timestamptz,
        decision_note text,
        -- The ad_credits grant an approval produced.
        credit_id     uuid,
        CONSTRAINT service_lead_credit_requests_reason_check CHECK (reason IN (${list(LEAD_CREDIT_REASONS)})),
        CONSTRAINT service_lead_credit_requests_status_check CHECK (status IN (${list(LEAD_CREDIT_STATUSES)})),
        CONSTRAINT service_lead_credit_requests_amount_check CHECK (amount_minor > 0),
        CONSTRAINT service_lead_credit_requests_decided_check
          CHECK ((status = 'pending') = (decided_at IS NULL)),
        CONSTRAINT service_lead_credit_requests_credit_check
          CHECK ((status = 'approved') = (credit_id IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX service_lead_credit_requests_queue_idx
         ON service_lead_credit_requests (status, requested_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS service_lead_credit_requests`);
  }
}
