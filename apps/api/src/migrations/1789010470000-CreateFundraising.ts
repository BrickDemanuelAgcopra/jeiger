/**
 * `event_fundraising_campaigns`, `event_donations`, `event_pledges` and
 * `event_fundraising_transitions` — P103b · TASK-103b (`RSVP-5`; feature map
 * §14 row 6, §28 row 4; ADR-151).
 *
 * ## The properties the database holds
 *
 * 1. **Every catalogue value is a CHECK in the plain `col IN (${list(X)})`
 *    form** — the only shape `check-catalogues.test.ts` watches. The
 *    implications that name statuses are written **literally** and
 *    `fundraising-migration.test.ts` holds them to the contracts arrays.
 * 2. **One campaign per event** — `UNIQUE (event_id)`.
 * 3. **One payment per donation, and one donation per payment** —
 *    `transaction_id` is `UNIQUE` and `ON DELETE RESTRICT`, so two donations can
 *    never count one charge (the totals' first defence) and an `AUTH-6` erasure
 *    may not delete a financial record. So does the payout.
 * 4. **Money is `bigint` minor units and never negative**, the total is exactly
 *    gift plus fee, and the refund never exceeds the total.
 * 5. **A donation that counted cites the payment that paid it** — every status
 *    past `pending`/`failed` has a transaction and a paid instant.
 * 6. **One open pledge per person per campaign** — a partial `UNIQUE`.
 * 7. **`event_fundraising_transitions` is append-only**, by the triggers
 *    `member_dues_transitions` uses.
 *
 * ## Templates
 *
 * The four new keys are written by `insertTemplateDefaults` and filled by
 * `fillTemplatePlaceholders`, touching a row only while it is provably the
 * seeder's own.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  DONATION_STATUSES,
  FUNDRAISING_CAMPAIGN_STATUSES,
  FUNDRAISING_PAYOUT_STATUSES,
  FUNDRAISING_TRANSITION_ACTORS,
  FUNDRAISING_TRANSITION_STATUSES,
  FUNDRAISING_TRANSITION_SUBJECTS,
  PLEDGE_STATUSES,
} from '@jeiger/contracts';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const FUNDRAISING_TEMPLATE_KEYS = [
  'events.donation_received',
  'events.donation_refunded',
  'events.pledge_reminder',
  'events.fundraising_payout_sent',
] as const;

export class CreateFundraising1789010470000 implements MigrationInterface {
  name = 'CreateFundraising1789010470000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /*
     * ---------------------------------------------------------- campaigns
     */
    await queryRunner.query(`
      CREATE TABLE event_fundraising_campaigns (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id              uuid        NOT NULL,
        status                text        NOT NULL DEFAULT 'active',
        goal_minor            bigint      NOT NULL,
        currency              char(3)     NOT NULL,
        deadline              timestamptz NOT NULL,
        closed_at             timestamptz NULL,
        cancelled_at          timestamptz NULL,
        payout_status         text        NOT NULL DEFAULT 'none',
        payout_due_at         timestamptz NULL,
        payout_transaction_id uuid        NULL UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        payout_amount_minor   bigint      NULL,
        paid_out_at           timestamptz NULL,
        payout_failure_reason text        NULL,
        updated_by            uuid        NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_fundraising_campaigns_status_check
          CHECK (status IN (${list(FUNDRAISING_CAMPAIGN_STATUSES)})),
        CONSTRAINT event_fundraising_campaigns_payout_status_check
          CHECK (payout_status IN (${list(FUNDRAISING_PAYOUT_STATUSES)})),
        CONSTRAINT event_fundraising_campaigns_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT event_fundraising_campaigns_goal_check CHECK (goal_minor > 0),
        CONSTRAINT event_fundraising_campaigns_payout_amount_check
          CHECK (payout_amount_minor IS NULL OR payout_amount_minor > 0),
        -- Literal and pinned by fundraising-migration.test.ts. (No backticks in
        -- here: one would end the template literal.)
        CONSTRAINT event_fundraising_campaigns_closed_check
          CHECK (status <> 'closed' OR closed_at IS NOT NULL),
        CONSTRAINT event_fundraising_campaigns_cancelled_check
          CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL),
        -- A payout is only ever for a closed campaign.
        CONSTRAINT event_fundraising_campaigns_payout_closed_check
          CHECK (payout_status = 'none' OR status IN ('closed', 'cancelled')),
        CONSTRAINT event_fundraising_campaigns_payout_row_check
          CHECK (payout_status IN ('none', 'pending') OR payout_transaction_id IS NOT NULL),
        CONSTRAINT event_fundraising_campaigns_payout_paid_check
          CHECK (payout_status <> 'paid' OR paid_out_at IS NOT NULL),
        -- Property 2.
        CONSTRAINT event_fundraising_campaigns_event_unique UNIQUE (event_id)
      )
    `);
    // The close sweep: active campaigns whose deadline has passed.
    await queryRunner.query(
      `CREATE INDEX event_fundraising_campaigns_deadline_idx
         ON event_fundraising_campaigns (deadline) WHERE status = 'active'`,
    );
    // The payout sweep: closed campaigns whose organizer has not been paid.
    await queryRunner.query(
      `CREATE INDEX event_fundraising_campaigns_payout_idx
         ON event_fundraising_campaigns (payout_due_at)
       WHERE status = 'closed' AND payout_status IN ('none', 'failed')`,
    );

    /*
     * ------------------------------------------------------------ pledges
     *
     * `pledger_user_id` carries no foreign key so an erasure can detach it.
     * `fulfilled_donation_id` references `event_donations`, added after it.
     */
    await queryRunner.query(`
      CREATE TABLE event_pledges (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id           uuid        NOT NULL
          REFERENCES event_fundraising_campaigns (id) ON DELETE RESTRICT,
        event_id              uuid        NOT NULL,
        pledger_user_id       uuid        NULL,
        status                text        NOT NULL DEFAULT 'open',
        anonymous             boolean     NOT NULL DEFAULT false,
        currency              char(3)     NOT NULL,
        amount_minor          bigint      NOT NULL,
        remind_at             timestamptz NULL,
        reminded_at           timestamptz NULL,
        fulfilled_donation_id uuid        NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_pledges_status_check CHECK (status IN (${list(PLEDGE_STATUSES)})),
        CONSTRAINT event_pledges_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT event_pledges_amount_check CHECK (amount_minor > 0),
        -- Literal and pinned by fundraising-migration.test.ts.
        CONSTRAINT event_pledges_fulfilled_check
          CHECK (status <> 'fulfilled' OR fulfilled_donation_id IS NOT NULL)
      )
    `);
    // Property 6.
    await queryRunner.query(
      `CREATE UNIQUE INDEX event_pledges_open_unique
         ON event_pledges (campaign_id, pledger_user_id) WHERE status = 'open'`,
    );
    await queryRunner.query(
      `CREATE INDEX event_pledges_campaign_idx ON event_pledges (campaign_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX event_pledges_reminder_idx ON event_pledges (remind_at)
        WHERE status = 'open' AND remind_at IS NOT NULL AND reminded_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX event_pledges_user_idx ON event_pledges (pledger_user_id)
        WHERE pledger_user_id IS NOT NULL`,
    );

    /*
     * ---------------------------------------------------------- donations
     */
    await queryRunner.query(`
      CREATE TABLE event_donations (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id           uuid        NOT NULL
          REFERENCES event_fundraising_campaigns (id) ON DELETE RESTRICT,
        event_id              uuid        NOT NULL,
        donor_user_id         uuid        NULL,
        payee_user_id         uuid        NULL,
        status                text        NOT NULL DEFAULT 'pending',
        anonymous             boolean     NOT NULL DEFAULT false,
        currency              char(3)     NOT NULL,
        region                char(2)     NULL,
        amount_minor          bigint      NOT NULL,
        fee_minor             bigint      NOT NULL DEFAULT 0,
        total_minor           bigint      NOT NULL,
        fee_schedule_id       uuid        NULL REFERENCES fee_schedule (id) ON DELETE SET NULL,
        fee_exempt            boolean     NOT NULL DEFAULT false,
        transaction_id        uuid        NULL UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        refunded_minor        bigint      NOT NULL DEFAULT 0,
        refund_transaction_id uuid        NULL REFERENCES transactions (id) ON DELETE SET NULL,
        refund_requested_at   timestamptz NULL,
        pledge_id             uuid        NULL REFERENCES event_pledges (id) ON DELETE SET NULL,
        paid_at               timestamptz NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_donations_status_check CHECK (status IN (${list(DONATION_STATUSES)})),
        CONSTRAINT event_donations_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT event_donations_region_check CHECK (region IS NULL OR region ~ '^[A-Z]{2}$'),
        -- Property 4.
        CONSTRAINT event_donations_amounts_check
          CHECK (amount_minor > 0 AND fee_minor >= 0 AND refunded_minor >= 0
                 AND refunded_minor <= total_minor),
        CONSTRAINT event_donations_total_check CHECK (total_minor = amount_minor + fee_minor),
        -- Property 5, literal and pinned by fundraising-migration.test.ts.
        CONSTRAINT event_donations_paid_check
          CHECK (status NOT IN ('paid', 'refunded', 'disputed', 'charged_back')
                 OR (transaction_id IS NOT NULL AND paid_at IS NOT NULL)),
        CONSTRAINT event_donations_refunded_check
          CHECK (status <> 'refunded' OR refunded_minor > 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_donations_campaign_idx
         ON event_donations (campaign_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX event_donations_donor_idx ON event_donations (donor_user_id, created_at DESC)
        WHERE donor_user_id IS NOT NULL`,
    );
    // The settle half of the sweep: payments still open.
    await queryRunner.query(
      `CREATE INDEX event_donations_pending_idx ON event_donations (created_at)
        WHERE status = 'pending'`,
    );
    await queryRunner.query(`
      ALTER TABLE event_pledges
        ADD CONSTRAINT event_pledges_fulfilled_donation_fk
          FOREIGN KEY (fulfilled_donation_id) REFERENCES event_donations (id) ON DELETE RESTRICT
    `);

    /*
     * -------------------------------------------------------- transitions
     */
    await queryRunner.query(`
      CREATE TABLE event_fundraising_transitions (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id uuid        NOT NULL
          REFERENCES event_fundraising_campaigns (id) ON DELETE CASCADE,
        donation_id uuid        NULL REFERENCES event_donations (id) ON DELETE CASCADE,
        pledge_id   uuid        NULL REFERENCES event_pledges (id) ON DELETE CASCADE,
        subject     text        NOT NULL,
        from_status text        NOT NULL,
        to_status   text        NOT NULL,
        actor_type  text        NOT NULL,
        actor_id    uuid        NULL,
        reason      text        NOT NULL,
        at          timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_fundraising_transitions_subject_check
          CHECK (subject IN (${list(FUNDRAISING_TRANSITION_SUBJECTS)})),
        CONSTRAINT event_fundraising_transitions_from_check
          CHECK (from_status IN (${list(FUNDRAISING_TRANSITION_STATUSES)})),
        CONSTRAINT event_fundraising_transitions_to_check
          CHECK (to_status IN (${list(FUNDRAISING_TRANSITION_STATUSES)})),
        CONSTRAINT event_fundraising_transitions_actor_check
          CHECK (actor_type IN (${list(FUNDRAISING_TRANSITION_ACTORS)})),
        CONSTRAINT event_fundraising_transitions_reason_check
          CHECK (char_length(reason) BETWEEN 1 AND 200),
        CONSTRAINT event_fundraising_transitions_donation_check
          CHECK (subject <> 'donation' OR donation_id IS NOT NULL),
        CONSTRAINT event_fundraising_transitions_pledge_check
          CHECK (subject <> 'pledge' OR pledge_id IS NOT NULL)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_fundraising_transitions_campaign_idx
         ON event_fundraising_transitions (campaign_id, at)`,
    );

    // Property 7, `member_dues_transitions`' triggers exactly.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION event_fundraising_transitions_append_only()
      RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF NEW.actor_id IS NULL
             AND NEW.id IS NOT DISTINCT FROM OLD.id
             AND NEW.campaign_id IS NOT DISTINCT FROM OLD.campaign_id
             AND NEW.donation_id IS NOT DISTINCT FROM OLD.donation_id
             AND NEW.pledge_id IS NOT DISTINCT FROM OLD.pledge_id
             AND NEW.subject IS NOT DISTINCT FROM OLD.subject
             AND NEW.from_status IS NOT DISTINCT FROM OLD.from_status
             AND NEW.to_status IS NOT DISTINCT FROM OLD.to_status
             AND NEW.actor_type IS NOT DISTINCT FROM OLD.actor_type
             AND NEW.reason IS NOT DISTINCT FROM OLD.reason
             AND NEW.at IS NOT DISTINCT FROM OLD.at THEN
            RETURN NEW;
          END IF;
        END IF;
        RAISE EXCEPTION 'event_fundraising_transitions is append-only'
          USING ERRCODE = '0A000';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER event_fundraising_transitions_no_change
      BEFORE UPDATE OR DELETE ON event_fundraising_transitions
      FOR EACH ROW EXECUTE FUNCTION event_fundraising_transitions_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER event_fundraising_transitions_no_truncate
      BEFORE TRUNCATE ON event_fundraising_transitions
      FOR EACH STATEMENT EXECUTE FUNCTION event_fundraising_transitions_append_only()
    `);

    await queryRunner.query(
      `COMMENT ON TABLE event_fundraising_campaigns IS
        'RSVP-5 (P103b) one fundraising campaign per event. Paid out to the organizer once, fundraising.payout_delay_hours after it closes; donations are refundable until then (PRD 12 q1038).'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE event_donations IS
        'One card payment each; transaction_id UNIQUE, so no payment is ever counted twice. Raised = amount_minor of paid and disputed rows (fundraisingTotals).'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE event_fundraising_transitions IS
        'Append-only by database trigger: the only UPDATE accepted is one that NULLs actor_id, which is what an AUTH-6 erasure needs.'`,
    );

    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, FUNDRAISING_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS event_fundraising_transitions_no_truncate ON event_fundraising_transitions`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS event_fundraising_transitions_no_change ON event_fundraising_transitions`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS event_fundraising_transitions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS event_fundraising_transitions_append_only()`);
    await queryRunner.query(
      `ALTER TABLE IF EXISTS event_pledges DROP CONSTRAINT IF EXISTS event_pledges_fulfilled_donation_fk`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS event_donations`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_pledges`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_fundraising_campaigns`);
    // The copy stays, for the reason `CreateMemberDues` gives.
  }
}
