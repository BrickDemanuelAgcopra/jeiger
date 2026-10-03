/**
 * `group_dues_plans`, `member_dues`, `member_dues_charges` and
 * `member_dues_transitions` — P103a · TASK-103a (`RSVP-5`; feature map §14
 * row 7, §28 row 4; ADR-150).
 *
 * ## The properties the database holds
 *
 * 1. **Every catalogue value is a CHECK in the plain `col IN (${list(X)})`
 *    form** — the only shape `check-catalogues.test.ts` watches. The two
 *    implications that name statuses are written **literally** and
 *    `dues-migration.test.ts` holds them to the contracts arrays (the P75
 *    finding).
 * 2. **One plan per group, and one dues row per group and member.** Joining
 *    again re-opens the same row, which is what makes "one trial, ever" a
 *    column rather than a search.
 * 3. **One charge per billed period** — `UNIQUE (dues_id, period_start)`. A
 *    renewal job and the sweep reaching the same member at once both try to
 *    open the period, and the second insert fails rather than charging twice.
 * 4. **Money is `bigint` minor units and never negative**, the total is exactly
 *    dues plus fee, and the refund never exceeds the total.
 * 5. **A paid charge cites the transaction that paid it**, `UNIQUE` and
 *    `ON DELETE RESTRICT`: two periods can never claim one payment, and an
 *    `AUTH-6` erasure may not delete a financial record. So does a payout.
 * 6. **A running cycle knows where it is**: every status past `pending` has a
 *    period end, and a trial has a trial end.
 * 7. **`member_dues_transitions` is append-only**, enforced by the triggers
 *    `event_ticket_order_transitions` uses — an UPDATE is allowed only to NULL
 *    `actor_id`, which is the one thing erasure must be able to do.
 *
 * ## Templates
 *
 * The seven `events.dues_*` keys are new to the catalogue, so
 * `insertTemplateDefaults` writes their rows and `fillTemplatePlaceholders`
 * fills them — touching a row only while it is still provably the seeder's own.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  DUES_CHARGE_STATUSES,
  DUES_INTERVALS,
  DUES_PAYOUT_STATUSES,
  DUES_TRANSITION_ACTORS,
  DUES_TRANSITION_STATUSES,
  DUES_TRANSITION_SUBJECTS,
  GROUP_DUES_PLAN_STATUSES,
  MEMBER_DUES_STATUSES,
} from '@jeiger/contracts';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const DUES_TEMPLATE_KEYS = [
  'events.dues_renewal_upcoming',
  'events.dues_paid',
  'events.dues_payment_failed',
  'events.dues_lapsed',
  'events.dues_waived',
  'events.dues_refunded',
  'events.dues_payout_sent',
] as const;

export class CreateMemberDues1789010450000 implements MigrationInterface {
  name = 'CreateMemberDues1789010450000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /*
     * ------------------------------------------------------------- plans
     */
    await queryRunner.query(`
      CREATE TABLE group_dues_plans (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id     uuid        NOT NULL,
        status       text        NOT NULL DEFAULT 'active',
        amount_minor bigint      NOT NULL,
        currency     char(3)     NOT NULL,
        interval     text        NOT NULL,
        trial_days   int         NOT NULL DEFAULT 0,
        updated_by   uuid        NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT group_dues_plans_status_check
          CHECK (status IN (${list(GROUP_DUES_PLAN_STATUSES)})),
        CONSTRAINT group_dues_plans_interval_check
          CHECK (interval IN (${list(DUES_INTERVALS)})),
        CONSTRAINT group_dues_plans_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT group_dues_plans_amount_check CHECK (amount_minor > 0),
        CONSTRAINT group_dues_plans_trial_check CHECK (trial_days BETWEEN 0 AND 365),
        -- Property 2.
        CONSTRAINT group_dues_plans_group_unique UNIQUE (group_id)
      )
    `);

    /*
     * ------------------------------------------------------- member dues
     *
     * `user_id` carries no foreign key so an `AUTH-6` erasure can detach it,
     * exactly as `event_ticket_orders.buyer_user_id` does. NULLs are distinct
     * under `UNIQUE`, so detached rows never collide.
     */
    await queryRunner.query(`
      CREATE TABLE member_dues (
        id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id             uuid        NOT NULL,
        user_id              uuid        NULL,
        status               text        NOT NULL,
        currency             char(3)     NOT NULL,
        interval             text        NOT NULL,
        region               char(2)     NULL,
        fee_exempt           boolean     NOT NULL DEFAULT false,
        anchor_day           int         NOT NULL,
        current_period_start timestamptz NULL,
        current_period_end   timestamptz NULL,
        next_charge_at       timestamptz NULL,
        next_reminder_at     timestamptz NULL,
        trial_used           boolean     NOT NULL DEFAULT false,
        trial_ends_at        timestamptz NULL,
        cancel_at_period_end boolean     NOT NULL DEFAULT false,
        waive_next_period    boolean     NOT NULL DEFAULT false,
        cancelled_at         timestamptz NULL,
        created_at           timestamptz NOT NULL DEFAULT now(),
        updated_at           timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT member_dues_status_check CHECK (status IN (${list(MEMBER_DUES_STATUSES)})),
        CONSTRAINT member_dues_interval_check CHECK (interval IN (${list(DUES_INTERVALS)})),
        CONSTRAINT member_dues_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT member_dues_region_check CHECK (region IS NULL OR region ~ '^[A-Z]{2}$'),
        CONSTRAINT member_dues_anchor_check CHECK (anchor_day BETWEEN 1 AND 31),
        -- Property 6, literal and pinned by dues-migration.test.ts. (No
        -- backticks in here: one would end the template literal.)
        CONSTRAINT member_dues_period_check
          CHECK (status NOT IN ('trialing', 'active', 'past_due', 'lapsed')
                 OR (current_period_start IS NOT NULL AND current_period_end IS NOT NULL
                     AND current_period_start < current_period_end)),
        CONSTRAINT member_dues_trial_check
          CHECK (status <> 'trialing' OR trial_ends_at IS NOT NULL),
        -- Property 2.
        CONSTRAINT member_dues_member_unique UNIQUE (group_id, user_id)
      )
    `);
    // The renewal sweep: what falls due next, among cycles that renew.
    await queryRunner.query(
      `CREATE INDEX member_dues_renewal_idx ON member_dues (next_charge_at)
        WHERE status IN ('trialing', 'active')`,
    );
    await queryRunner.query(
      `CREATE INDEX member_dues_reminder_idx ON member_dues (next_reminder_at)
        WHERE next_reminder_at IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX member_dues_group_idx ON member_dues (group_id, status, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX member_dues_user_idx ON member_dues (user_id) WHERE user_id IS NOT NULL`,
    );

    /*
     * ----------------------------------------------------------- charges
     */
    await queryRunner.query(`
      CREATE TABLE member_dues_charges (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        dues_id               uuid        NOT NULL REFERENCES member_dues (id) ON DELETE RESTRICT,
        group_id              uuid        NOT NULL,
        payer_user_id         uuid        NULL,
        payee_user_id         uuid        NULL,
        status                text        NOT NULL DEFAULT 'open',
        period_start          timestamptz NOT NULL,
        period_end            timestamptz NOT NULL,
        currency              char(3)     NOT NULL,
        region                char(2)     NULL,
        amount_minor          bigint      NOT NULL,
        fee_minor             bigint      NOT NULL DEFAULT 0,
        total_minor           bigint      NOT NULL,
        fee_schedule_id       uuid        NULL REFERENCES fee_schedule (id) ON DELETE SET NULL,
        fee_exempt            boolean     NOT NULL DEFAULT false,
        attempts              int         NOT NULL DEFAULT 0,
        last_attempt_at       timestamptz NULL,
        next_retry_at         timestamptz NULL,
        transaction_id        uuid        NULL REFERENCES transactions (id) ON DELETE RESTRICT,
        paid_transaction_id   uuid        NULL UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        refunded_minor        bigint      NOT NULL DEFAULT 0,
        refund_transaction_id uuid        NULL REFERENCES transactions (id) ON DELETE SET NULL,
        paid_at               timestamptz NULL,
        waived_by             uuid        NULL,
        waive_note            text        NULL,
        payout_status         text        NOT NULL DEFAULT 'none',
        payout_due_at         timestamptz NULL,
        payout_transaction_id uuid        NULL UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        paid_out_at           timestamptz NULL,
        payout_failure_reason text        NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT member_dues_charges_status_check
          CHECK (status IN (${list(DUES_CHARGE_STATUSES)})),
        CONSTRAINT member_dues_charges_payout_status_check
          CHECK (payout_status IN (${list(DUES_PAYOUT_STATUSES)})),
        CONSTRAINT member_dues_charges_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT member_dues_charges_region_check
          CHECK (region IS NULL OR region ~ '^[A-Z]{2}$'),
        CONSTRAINT member_dues_charges_period_check CHECK (period_start < period_end),
        CONSTRAINT member_dues_charges_attempts_check CHECK (attempts >= 0),
        -- Property 4.
        CONSTRAINT member_dues_charges_amounts_check
          CHECK (amount_minor > 0 AND fee_minor >= 0 AND refunded_minor >= 0
                 AND refunded_minor <= total_minor),
        CONSTRAINT member_dues_charges_total_check
          CHECK (total_minor = amount_minor + fee_minor),
        -- Property 5, literal and pinned by dues-migration.test.ts.
        CONSTRAINT member_dues_charges_paid_check
          CHECK (status NOT IN ('paid', 'refunded', 'disputed', 'charged_back')
                 OR (paid_transaction_id IS NOT NULL AND paid_at IS NOT NULL)),
        -- A failed or finished payout needs a row to point at, and a paid one both.
        CONSTRAINT member_dues_charges_payout_row_check
          CHECK (payout_status IN ('none', 'pending') OR payout_transaction_id IS NOT NULL),
        CONSTRAINT member_dues_charges_payout_paid_check
          CHECK (payout_status <> 'paid' OR paid_out_at IS NOT NULL),
        -- Property 3.
        CONSTRAINT member_dues_charges_period_unique UNIQUE (dues_id, period_start)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX member_dues_charges_group_idx
         ON member_dues_charges (group_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX member_dues_charges_payer_idx
         ON member_dues_charges (payer_user_id, created_at DESC)
       WHERE payer_user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX member_dues_charges_transaction_idx
         ON member_dues_charges (transaction_id) WHERE transaction_id IS NOT NULL`,
    );
    // The retry sweep: open periods with a retry scheduled.
    await queryRunner.query(
      `CREATE INDEX member_dues_charges_retry_idx ON member_dues_charges (next_retry_at)
        WHERE status = 'open' AND next_retry_at IS NOT NULL`,
    );
    // The payout sweep: paid periods whose organizer has not been paid.
    await queryRunner.query(
      `CREATE INDEX member_dues_charges_payout_idx ON member_dues_charges (payout_due_at)
        WHERE status = 'paid' AND payout_status IN ('none', 'failed')`,
    );

    /*
     * ------------------------------------------------------- transitions
     */
    await queryRunner.query(`
      CREATE TABLE member_dues_transitions (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        dues_id     uuid        NOT NULL REFERENCES member_dues (id) ON DELETE CASCADE,
        charge_id   uuid        NULL REFERENCES member_dues_charges (id) ON DELETE CASCADE,
        subject     text        NOT NULL,
        from_status text        NOT NULL,
        to_status   text        NOT NULL,
        actor_type  text        NOT NULL,
        actor_id    uuid        NULL,
        reason      text        NOT NULL,
        at          timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT member_dues_transitions_subject_check
          CHECK (subject IN (${list(DUES_TRANSITION_SUBJECTS)})),
        CONSTRAINT member_dues_transitions_from_check
          CHECK (from_status IN (${list(DUES_TRANSITION_STATUSES)})),
        CONSTRAINT member_dues_transitions_to_check
          CHECK (to_status IN (${list(DUES_TRANSITION_STATUSES)})),
        CONSTRAINT member_dues_transitions_actor_check
          CHECK (actor_type IN (${list(DUES_TRANSITION_ACTORS)})),
        CONSTRAINT member_dues_transitions_reason_check
          CHECK (char_length(reason) BETWEEN 1 AND 200),
        CONSTRAINT member_dues_transitions_charge_check
          CHECK (subject <> 'charge' OR charge_id IS NOT NULL)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX member_dues_transitions_dues_idx ON member_dues_transitions (dues_id, at)`,
    );

    // Property 7, `event_ticket_order_transitions`' triggers exactly.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION member_dues_transitions_append_only()
      RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF NEW.actor_id IS NULL
             AND NEW.id IS NOT DISTINCT FROM OLD.id
             AND NEW.dues_id IS NOT DISTINCT FROM OLD.dues_id
             AND NEW.charge_id IS NOT DISTINCT FROM OLD.charge_id
             AND NEW.subject IS NOT DISTINCT FROM OLD.subject
             AND NEW.from_status IS NOT DISTINCT FROM OLD.from_status
             AND NEW.to_status IS NOT DISTINCT FROM OLD.to_status
             AND NEW.actor_type IS NOT DISTINCT FROM OLD.actor_type
             AND NEW.reason IS NOT DISTINCT FROM OLD.reason
             AND NEW.at IS NOT DISTINCT FROM OLD.at THEN
            RETURN NEW;
          END IF;
        END IF;
        RAISE EXCEPTION 'member_dues_transitions is append-only'
          USING ERRCODE = '0A000';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER member_dues_transitions_no_change
      BEFORE UPDATE OR DELETE ON member_dues_transitions
      FOR EACH ROW EXECUTE FUNCTION member_dues_transitions_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER member_dues_transitions_no_truncate
      BEFORE TRUNCATE ON member_dues_transitions
      FOR EACH STATEMENT EXECUTE FUNCTION member_dues_transitions_append_only()
    `);

    await queryRunner.query(
      `COMMENT ON TABLE member_dues IS
        'RSVP-5 (P103a) membership dues: one row per group and member, re-opened rather than duplicated, so a trial is offered once. Lapsing does not remove anybody from the group (PRD 12 q1024).'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE member_dues_charges IS
        'One row per billed period: UNIQUE (dues_id, period_start) charges a period once however many workers reach it. Paid out to the organizer one transfer per charge after dues.payout_delay_hours; refundable until then (PRD 12 q1025).'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE member_dues_transitions IS
        'Append-only by database trigger: the only UPDATE accepted is one that NULLs actor_id, which is what an AUTH-6 erasure needs.'`,
    );

    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, DUES_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS member_dues_transitions_no_truncate ON member_dues_transitions`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS member_dues_transitions_no_change ON member_dues_transitions`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS member_dues_transitions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS member_dues_transitions_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS member_dues_charges`);
    await queryRunner.query(`DROP TABLE IF EXISTS member_dues`);
    await queryRunner.query(`DROP TABLE IF EXISTS group_dues_plans`);
    // The copy stays, for the reason `CreateRsvpTables` gives: a filled template
    // is an administrator's to edit, and the release before this one simply
    // never triggers it.
  }
}
