/**
 * Cost-share settlements and the RPS-loser charge (P77 · `CS-8`, `PAY-3`; PDD
 * §13 "Settlement", §21 `event.charge_at`; ADR-009 q2; ADR-085).
 *
 * Three tables, all `modules/commerce`'s:
 *
 * - **`settlements`** — one per confirmed cost-share event (`event_id` unique,
 *   so a redelivered `event.confirmed` opens one). The **terms are fixed when it
 *   opens**: the final cost, the currency, the venue and its country, the
 *   deposit, which commission stream it earns under, the charge policy and the
 *   instants it produced. A later edit to the venue's pricing or to
 *   `event.charge_at` does not move a settlement already opened (the
 *   `transactions` and `gifts` rule). `status` and `payout_status` are two
 *   machines (`SETTLEMENT_TRANSITIONS`); `hold_reason` and `held_from` are
 *   present exactly while `on_hold`, so a release knows where to return.
 * - **`settlement_charges`** — one per paying party (a 0% party has none):
 *   the organizer, or a participant row. `transaction_id` cites the *current*
 *   PaymentIntent's ledger row — a declined saved-card attempt is a `failed`
 *   row, the next attempt a new one, which keeps "a retry is a new
 *   PaymentIntent and a new row" (`TRANSACTION_TRANSITIONS`). `pay_token_hash`
 *   is the SHA-256 of the pay link's 256-bit token, unique; the token itself is
 *   never stored. `payer_user_id` has no foreign key and may be detached by
 *   erasure: a charge is part of a financial record.
 * - **`settlement_transitions`** — every status change of either, **append-only**:
 *   a row trigger refuses DELETE and every UPDATE but detaching `actor_id`
 *   (erasure), a statement trigger refuses TRUNCATE (`gift_transitions`).
 */

import {
  COST_SHARE_EVENT_TYPES,
  SETTLEMENT_CHARGE_POLICIES,
  SETTLEMENT_CHARGE_STATUSES,
  SETTLEMENT_CLOSE_REASONS,
  SETTLEMENT_HOLD_REASONS,
  SETTLEMENT_PAYOUT_STATUSES,
  SETTLEMENT_STATUSES,
  SETTLEMENT_TRANSITION_ACTORS,
  SETTLEMENT_TRANSITION_SUBJECTS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The two streams a settlement charge earns under (`FEE_STREAMS`). */
const SETTLEMENT_STREAMS = ['commission_costshare', 'commission_rps'] as const;

export class CreateSettlements1789005800000 implements MigrationInterface {
  name = 'CreateSettlements1789005800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE settlements (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id              uuid        NOT NULL UNIQUE,
        event_type            text        NOT NULL,
        organizer_user_id     uuid,
        venue_business_id     uuid,
        region                char(2),
        currency              char(3)     NOT NULL,
        total_amount          bigint      NOT NULL,
        deposit_amount        bigint      NOT NULL DEFAULT 0,
        retained_amount       bigint      NOT NULL DEFAULT 0,
        stream                text        NOT NULL,
        decided_by_rps        boolean     NOT NULL DEFAULT false,
        charge_policy         text        NOT NULL,
        confirmed_at          timestamptz NOT NULL,
        event_starts_at       timestamptz,
        event_ends_at         timestamptz,
        charge_due_at         timestamptz NOT NULL,
        payout_due_at         timestamptz NOT NULL,
        status                text        NOT NULL,
        hold_reason           text,
        held_from             text,
        close_reason          text,
        payout_status         text        NOT NULL DEFAULT 'none',
        payout_transaction_id uuid        UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        paid_out_at           timestamptz,
        closed_at             timestamptz,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT settlements_event_type_check CHECK (event_type IN (${list(COST_SHARE_EVENT_TYPES)})),
        CONSTRAINT settlements_status_check CHECK (status IN (${list(SETTLEMENT_STATUSES)})),
        CONSTRAINT settlements_hold_reason_check
          CHECK (hold_reason IS NULL OR hold_reason IN (${list(SETTLEMENT_HOLD_REASONS)})),
        CONSTRAINT settlements_held_from_check
          CHECK (held_from IS NULL OR held_from IN (${list(SETTLEMENT_STATUSES)})),
        CONSTRAINT settlements_close_reason_check
          CHECK (close_reason IS NULL OR close_reason IN (${list(SETTLEMENT_CLOSE_REASONS)})),
        CONSTRAINT settlements_payout_status_check
          CHECK (payout_status IN (${list(SETTLEMENT_PAYOUT_STATUSES)})),
        CONSTRAINT settlements_policy_check CHECK (charge_policy IN (${list(SETTLEMENT_CHARGE_POLICIES)})),
        CONSTRAINT settlements_stream_check CHECK (stream IN (${list(SETTLEMENT_STREAMS)})),
        CONSTRAINT settlements_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT settlements_region_check CHECK (region IS NULL OR region ~ '^[A-Z]{2}$'),
        CONSTRAINT settlements_amounts_check CHECK (
          total_amount >= 0
          AND deposit_amount >= 0 AND deposit_amount <= total_amount
          AND retained_amount >= 0 AND retained_amount <= total_amount
        ),
        -- A hold names its reason and where it returns to, and nothing else does.
        CONSTRAINT settlements_hold_check
          CHECK ((status = 'on_hold') = (hold_reason IS NOT NULL)
             AND (status = 'on_hold') = (held_from IS NOT NULL)),
        CONSTRAINT settlements_held_from_open_check
          CHECK (held_from IS NULL OR held_from IN ('scheduled', 'collecting', 'collected')),
        -- Somebody to pay, or nothing to settle.
        CONSTRAINT settlements_payee_check
          CHECK (status = 'not_required' OR venue_business_id IS NOT NULL),
        CONSTRAINT settlements_paid_out_check
          CHECK (status <> 'paid_out' OR (payout_status = 'paid' AND payout_transaction_id IS NOT NULL)),
        CONSTRAINT settlements_payout_row_check
          CHECK (payout_status IN ('none', 'pending') OR payout_transaction_id IS NOT NULL),
        CONSTRAINT settlements_due_check CHECK (charge_due_at >= confirmed_at AND payout_due_at >= charge_due_at)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX settlements_status_idx ON settlements (status, charge_due_at)
         WHERE status IN ('scheduled', 'collecting', 'collected', 'on_hold')`,
    );
    await queryRunner.query(
      `CREATE INDEX settlements_venue_idx ON settlements (venue_business_id, created_at DESC)
         WHERE venue_business_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX settlements_organizer_idx ON settlements (organizer_user_id, created_at DESC)
         WHERE organizer_user_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE settlement_charges (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        settlement_id    uuid        NOT NULL REFERENCES settlements (id) ON DELETE RESTRICT,
        party            text        NOT NULL,
        participant_id   uuid,
        payer_user_id    uuid,
        share_pct        smallint    NOT NULL,
        amount           bigint      NOT NULL,
        fee_amount       bigint      NOT NULL DEFAULT 0,
        fee_schedule_id  uuid        REFERENCES fee_schedule (id) ON DELETE SET NULL,
        refunded_amount  bigint      NOT NULL DEFAULT 0,
        status           text        NOT NULL,
        transaction_id   uuid        UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        attempts         int         NOT NULL DEFAULT 0,
        last_failure_code text,
        next_retry_at    timestamptz,
        asked_at         timestamptz,
        pay_by           timestamptz,
        reminders_sent   int         NOT NULL DEFAULT 0,
        next_reminder_at timestamptz,
        pay_token_hash   text        UNIQUE,
        paid_at          timestamptz,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT settlement_charges_party_check CHECK (party IN ('organizer', 'participant')),
        CONSTRAINT settlement_charges_participant_check
          CHECK ((party = 'participant') = (participant_id IS NOT NULL)),
        CONSTRAINT settlement_charges_status_check CHECK (status IN (${list(SETTLEMENT_CHARGE_STATUSES)})),
        CONSTRAINT settlement_charges_pct_check CHECK (share_pct > 0 AND share_pct <= 100),
        CONSTRAINT settlement_charges_amounts_check CHECK (
          amount > 0
          AND fee_amount >= 0 AND fee_amount <= amount
          AND refunded_amount >= 0 AND refunded_amount <= amount
        ),
        CONSTRAINT settlement_charges_attempts_check CHECK (attempts >= 0 AND reminders_sent >= 0),
        -- Money arrived: a ledger row and the moment it did.
        CONSTRAINT settlement_charges_paid_check CHECK (
          status NOT IN ('paid', 'partially_refunded', 'refunded', 'disputed', 'charged_back')
          OR (transaction_id IS NOT NULL AND paid_at IS NOT NULL)
        ),
        -- Asked to pay: a window.
        CONSTRAINT settlement_charges_asked_check
          CHECK (status <> 'action_required' OR (asked_at IS NOT NULL AND pay_by IS NOT NULL))
      )
    `);
    /** One charge per party: the organizer once, each participant once. */
    await queryRunner.query(
      `CREATE UNIQUE INDEX settlement_charges_party_unique
         ON settlement_charges (settlement_id, participant_id) NULLS NOT DISTINCT`,
    );
    await queryRunner.query(
      `CREATE INDEX settlement_charges_payer_idx ON settlement_charges (payer_user_id, created_at DESC)
         WHERE payer_user_id IS NOT NULL`,
    );
    /** The sweep: open charges by the next thing due. */
    await queryRunner.query(
      `CREATE INDEX settlement_charges_open_idx ON settlement_charges (settlement_id)
         WHERE status IN ('scheduled', 'processing', 'action_required')`,
    );
    await queryRunner.query(
      `CREATE INDEX settlement_charges_due_idx
         ON settlement_charges (least(next_retry_at, next_reminder_at, pay_by))
         WHERE status IN ('processing', 'action_required')`,
    );

    await queryRunner.query(`
      CREATE TABLE settlement_transitions (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        settlement_id uuid        NOT NULL REFERENCES settlements (id) ON DELETE RESTRICT,
        charge_id     uuid        REFERENCES settlement_charges (id) ON DELETE RESTRICT,
        subject       text        NOT NULL,
        from_status   text,
        to_status     text        NOT NULL,
        actor_type    text        NOT NULL,
        actor_id      uuid,
        reason        text        NOT NULL,
        at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT settlement_transitions_subject_check
          CHECK (subject IN (${list(SETTLEMENT_TRANSITION_SUBJECTS)})),
        CONSTRAINT settlement_transitions_charge_check
          CHECK ((subject = 'charge') = (charge_id IS NOT NULL)),
        CONSTRAINT settlement_transitions_to_check CHECK (
          (subject = 'settlement' AND to_status IN (${list(SETTLEMENT_STATUSES)}))
          OR (subject = 'charge' AND to_status IN (${list(SETTLEMENT_CHARGE_STATUSES)}))
        ),
        CONSTRAINT settlement_transitions_actor_check
          CHECK (actor_type IN (${list(SETTLEMENT_TRANSITION_ACTORS)})),
        CONSTRAINT settlement_transitions_reason_check CHECK (length(reason) BETWEEN 1 AND 200)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX settlement_transitions_settlement_idx ON settlement_transitions (settlement_id, at)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION settlement_transitions_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.actor_id IS NULL
           AND NEW.id            IS NOT DISTINCT FROM OLD.id
           AND NEW.settlement_id IS NOT DISTINCT FROM OLD.settlement_id
           AND NEW.charge_id     IS NOT DISTINCT FROM OLD.charge_id
           AND NEW.subject       IS NOT DISTINCT FROM OLD.subject
           AND NEW.from_status   IS NOT DISTINCT FROM OLD.from_status
           AND NEW.to_status     IS NOT DISTINCT FROM OLD.to_status
           AND NEW.actor_type    IS NOT DISTINCT FROM OLD.actor_type
           AND NEW.reason        IS NOT DISTINCT FROM OLD.reason
           AND NEW.at            IS NOT DISTINCT FROM OLD.at THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION
          'settlement_transitions is append-only; % is not permitted (only detaching actor_id for AUTH-6 erasure is)', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER settlement_transitions_no_mutation
        BEFORE UPDATE OR DELETE ON settlement_transitions
        FOR EACH ROW EXECUTE FUNCTION settlement_transitions_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER settlement_transitions_no_truncate
        BEFORE TRUNCATE ON settlement_transitions
        FOR EACH STATEMENT EXECUTE FUNCTION settlement_transitions_append_only()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE settlement_transitions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS settlement_transitions_append_only()`);
    await queryRunner.query(`DROP TABLE settlement_charges`);
    await queryRunner.query(`DROP TABLE settlements`);
  }
}
