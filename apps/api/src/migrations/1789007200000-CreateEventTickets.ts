/**
 * `event_ticket_tiers`, `event_ticket_promo_codes`, `event_ticket_orders`,
 * `event_ticket_order_lines`, `event_ticket_order_transitions` and
 * `event_ticket_payouts` — P86b · TASK-086b (`RSVP-4`; feature map §14 row 5,
 * §28 row 4; ADR-104).
 *
 * ## A ticket buys a place, and a place is an RSVP
 *
 * There is no `event_tickets` table and no per-attendee ticket row. A settled
 * order writes the buyer's `rsvps` row — `guests = quantity - 1` — so capacity,
 * the attendee list, P86a's rotating QR and the door list all keep working with
 * nothing added to them, and `RSVP_STATUSES` does not grow for the second time
 * in two prompts (ADR-104 §1; PRD §12 q648 records what a per-attendee named
 * ticket would need if anybody ever asks for one).
 *
 * ## The properties the database holds
 *
 * 1. **Every catalogue value is a CHECK in the plain `col IN (${list(X)})`
 *    form** — the only shape `check-catalogues.test.ts` watches (the P85d
 *    finding). Where a rule is genuinely compound the statuses are written
 *    **literally** and `ticket-migration.test.ts` holds them to the contracts
 *    array, so changing the catalogue forces an explicit migration rather than
 *    quietly giving a fresh database one rule and every older one another (the
 *    P75 finding).
 * 2. **An early bird is a price *and* a deadline, or neither**, and never
 *    dearer than the standard price. The one rule a client could get wrong and
 *    the one an organizer will try.
 * 3. **One code per event, case-folded.** `UNIQUE (event_id, code)` on the
 *    upper-cased value, so `save10` and `SAVE10` are one promotion.
 * 4. **A pending order has a hold and a settled one does not.** The hold is
 *    what stops a passer-by taking the place a checkout is paying for, and it
 *    lapses by being read (`hold_expires_at` against the caller's own `now`) —
 *    so the CHECK is an implication about `pending` and nothing else.
 * 5. **Money is `bigint` minor units and never negative**, the discount never
 *    exceeds the subtotal, the refund never exceeds what was charged, and the
 *    total is exactly `subtotal - discount + service_fee`. That last one is
 *    `quoteTicketOrder`'s arithmetic restated in SQL: a row that disagrees with
 *    the function is a row nothing should have written.
 * 6. **A settled order cites its transaction**, `UNIQUE` and
 *    `ON DELETE RESTRICT`: two orders can never claim one charge, and an
 *    `AUTH-6` erasure may not delete a financial record.
 * 7. **`event_ticket_order_transitions` is append-only**, enforced by the
 *    triggers `settlement_transitions` uses — an UPDATE is allowed only to NULL
 *    `actor_id`, which is the one thing erasure must be able to do.
 * 8. **One payout row per event.** An organizer is paid once, after the event,
 *    for everything that settled — not once per order, which would be one
 *    Connect transfer per ticket sold.
 *
 * What the database does **not** hold is the held-place arithmetic: a sum
 * across three tables now, which `RsvpStore.lockEvent` serialises (ADR-052).
 *
 * ## Templates
 *
 * The three `events.ticket_*` keys are new to the catalogue, so
 * `insertTemplateDefaults` writes their rows and `fillTemplatePlaceholders`
 * fills them — touching a row only while it is still provably the seeder's own.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  COUPON_KINDS,
  TICKET_ORDER_STATUSES,
  TICKET_ORDER_TRANSITION_ACTORS,
  TICKET_PAYOUT_STATUSES,
  TICKET_TIER_STATUSES,
} from '@jeiger/contracts';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const TICKET_TEMPLATE_KEYS = [
  'events.ticket_purchased',
  'events.ticket_refunded',
  'events.ticket_payout_sent',
] as const;

export class CreateEventTickets1789007200000 implements MigrationInterface {
  name = 'CreateEventTickets1789007200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /*
     * ------------------------------------------------------------- tiers
     *
     * No foreign key reaches `events`, for the reason `CreateVenueBookings`
     * gives: a module does not constrain another module's table.
     */
    await queryRunner.query(`
      CREATE TABLE event_ticket_tiers (
        id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id                uuid        NOT NULL,
        name                    text        NOT NULL,
        description             text        NULL,
        currency                char(3)     NOT NULL,
        price_minor             bigint      NOT NULL,
        early_bird_price_minor  bigint      NULL,
        early_bird_until        timestamptz NULL,
        quantity                int         NULL,
        max_per_order           int         NOT NULL DEFAULT 10,
        sales_start_at          timestamptz NULL,
        sales_end_at            timestamptz NULL,
        position                int         NOT NULL DEFAULT 0,
        status                  text        NOT NULL DEFAULT 'draft',
        created_by              uuid        NULL,
        created_at              timestamptz NOT NULL DEFAULT now(),
        updated_at              timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_ticket_tiers_status_check
          CHECK (status IN (${list(TICKET_TIER_STATUSES)})),
        CONSTRAINT event_ticket_tiers_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT event_ticket_tiers_price_check CHECK (price_minor >= 0),
        CONSTRAINT event_ticket_tiers_quantity_check CHECK (quantity IS NULL OR quantity >= 1),
        CONSTRAINT event_ticket_tiers_per_order_check
          CHECK (max_per_order >= 1 AND max_per_order <= 100),
        -- Property 2, both halves.
        CONSTRAINT event_ticket_tiers_early_bird_check
          CHECK ((early_bird_price_minor IS NULL) = (early_bird_until IS NULL)),
        CONSTRAINT event_ticket_tiers_early_bird_price_check
          CHECK (early_bird_price_minor IS NULL OR early_bird_price_minor <= price_minor),
        CONSTRAINT event_ticket_tiers_window_check
          CHECK (sales_start_at IS NULL OR sales_end_at IS NULL OR sales_start_at < sales_end_at)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_ticket_tiers_event_idx ON event_ticket_tiers (event_id, position, name)`,
    );

    /*
     * ------------------------------------------------------- promo codes
     */
    await queryRunner.query(`
      CREATE TABLE event_ticket_promo_codes (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id        uuid        NOT NULL,
        code            text        NOT NULL,
        kind            text        NOT NULL,
        value           int         NOT NULL,
        max_redemptions int         NULL,
        max_per_user    int         NOT NULL DEFAULT 1,
        redeemed_count  int         NOT NULL DEFAULT 0,
        starts_at       timestamptz NULL,
        expires_at      timestamptz NULL,
        tier_ids_json   jsonb       NOT NULL DEFAULT '[]'::jsonb,
        active          boolean     NOT NULL DEFAULT true,
        created_by      uuid        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_ticket_promo_codes_kind_check CHECK (kind IN (${list(COUPON_KINDS)})),
        CONSTRAINT event_ticket_promo_codes_value_check CHECK (value > 0),
        -- A percentage is basis points, so 100% is 10 000 (the fees.ts rule).
        CONSTRAINT event_ticket_promo_codes_pct_check
          CHECK (kind <> 'pct' OR value <= 10000),
        CONSTRAINT event_ticket_promo_codes_limits_check
          CHECK ((max_redemptions IS NULL OR max_redemptions > 0) AND max_per_user > 0),
        CONSTRAINT event_ticket_promo_codes_count_check CHECK (redeemed_count >= 0),
        CONSTRAINT event_ticket_promo_codes_window_check
          CHECK (starts_at IS NULL OR expires_at IS NULL OR starts_at < expires_at),
        CONSTRAINT event_ticket_promo_codes_upper_check CHECK (code = upper(code)),
        -- Property 3.
        CONSTRAINT event_ticket_promo_codes_unique UNIQUE (event_id, code)
      )
    `);

    /*
     * ------------------------------------------------------------ orders
     *
     * `buyer_user_id` carries no foreign key so an `AUTH-6` erasure can detach
     * it, exactly as `settlement_charges.payer_user_id` does. The financial
     * record stays; who it was about stops being answerable.
     */
    await queryRunner.query(`
      CREATE TABLE event_ticket_orders (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id           uuid        NOT NULL,
        buyer_user_id      uuid        NULL,
        status             text        NOT NULL DEFAULT 'pending',
        currency           char(3)     NOT NULL,
        region             char(2)     NULL,
        quantity           int         NOT NULL,
        subtotal_minor     bigint      NOT NULL,
        discount_minor     bigint      NOT NULL DEFAULT 0,
        service_fee_minor  bigint      NOT NULL DEFAULT 0,
        total_minor        bigint      NOT NULL,
        refunded_minor     bigint      NOT NULL DEFAULT 0,
        fee_exempt         boolean     NOT NULL DEFAULT false,
        fee_schedule_id    uuid        NULL REFERENCES fee_schedule (id) ON DELETE SET NULL,
        promo_code_id      uuid        NULL REFERENCES event_ticket_promo_codes (id) ON DELETE SET NULL,
        promo_code         text        NULL,
        transaction_id     uuid        NULL UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        refund_transaction_id uuid     NULL REFERENCES transactions (id) ON DELETE SET NULL,
        hold_expires_at    timestamptz NULL,
        paid_at            timestamptz NULL,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_ticket_orders_status_check
          CHECK (status IN (${list(TICKET_ORDER_STATUSES)})),
        CONSTRAINT event_ticket_orders_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT event_ticket_orders_region_check
          CHECK (region IS NULL OR region ~ '^[A-Z]{2}$'),
        CONSTRAINT event_ticket_orders_quantity_check CHECK (quantity >= 1),
        -- Property 5.
        CONSTRAINT event_ticket_orders_amounts_check
          CHECK (subtotal_minor >= 0 AND discount_minor >= 0 AND service_fee_minor >= 0
                 AND refunded_minor >= 0 AND discount_minor <= subtotal_minor
                 AND refunded_minor <= total_minor),
        CONSTRAINT event_ticket_orders_total_check
          CHECK (total_minor = subtotal_minor - discount_minor + service_fee_minor),
        -- Property 4: an implication about the pending status and nothing else.
        -- (No backticks in here: one would end the template literal.) Literal,
        -- and pinned by ticket-migration.test.ts to TICKET_ORDER_STATUSES.
        CONSTRAINT event_ticket_orders_hold_check
          CHECK (status <> 'pending' OR hold_expires_at IS NOT NULL),
        -- Property 6's other half: money that arrived has a row and an instant.
        CONSTRAINT event_ticket_orders_paid_check
          CHECK (status NOT IN ('paid', 'refunded', 'disputed', 'charged_back')
                 OR (transaction_id IS NOT NULL AND paid_at IS NOT NULL)),
        -- A code recorded on the row is the code that was typed, so a deleted
        -- promotion still explains the price somebody paid.
        CONSTRAINT event_ticket_orders_promo_check
          CHECK (promo_code_id IS NULL OR promo_code IS NOT NULL)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_ticket_orders_event_idx
         ON event_ticket_orders (event_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX event_ticket_orders_buyer_idx
         ON event_ticket_orders (buyer_user_id, created_at DESC)
       WHERE buyer_user_id IS NOT NULL`,
    );
    // The lapsed-hold sweep. Partial, because only a pending order has one.
    await queryRunner.query(
      `CREATE INDEX event_ticket_orders_hold_idx
         ON event_ticket_orders (hold_expires_at)
       WHERE status = 'pending'`,
    );

    await queryRunner.query(`
      CREATE TABLE event_ticket_order_lines (
        id               uuid   PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id         uuid   NOT NULL REFERENCES event_ticket_orders (id) ON DELETE CASCADE,
        tier_id          uuid   NOT NULL,
        tier_name        text   NOT NULL,
        quantity         int    NOT NULL,
        unit_price_minor bigint NOT NULL,
        early_bird       boolean NOT NULL DEFAULT false,
        line_minor       bigint NOT NULL,
        CONSTRAINT event_ticket_order_lines_quantity_check CHECK (quantity >= 1),
        CONSTRAINT event_ticket_order_lines_amounts_check
          CHECK (unit_price_minor >= 0 AND line_minor = unit_price_minor * quantity),
        -- One line per tier per order: two lines of the same tier would make
        -- "how many of these are left" a sum where it should be a lookup.
        CONSTRAINT event_ticket_order_lines_unique UNIQUE (order_id, tier_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_ticket_order_lines_tier_idx ON event_ticket_order_lines (tier_id)`,
    );

    /*
     * ------------------------------------------------------- transitions
     */
    await queryRunner.query(`
      CREATE TABLE event_ticket_order_transitions (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id    uuid        NOT NULL REFERENCES event_ticket_orders (id) ON DELETE CASCADE,
        from_status text        NOT NULL,
        to_status   text        NOT NULL,
        actor_type  text        NOT NULL,
        actor_id    uuid        NULL,
        reason      text        NOT NULL,
        at          timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_ticket_order_transitions_from_check
          CHECK (from_status IN (${list(TICKET_ORDER_STATUSES)})),
        CONSTRAINT event_ticket_order_transitions_to_check
          CHECK (to_status IN (${list(TICKET_ORDER_STATUSES)})),
        CONSTRAINT event_ticket_order_transitions_actor_check
          CHECK (actor_type IN (${list(TICKET_ORDER_TRANSITION_ACTORS)})),
        CONSTRAINT event_ticket_order_transitions_reason_check
          CHECK (char_length(reason) BETWEEN 1 AND 200)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_ticket_order_transitions_order_idx
         ON event_ticket_order_transitions (order_id, at)`,
    );

    // Property 7, `settlement_transitions`' triggers exactly: the only UPDATE
    // the log accepts is the one that detaches an actor, because `AUTH-6` must
    // be able to erase who somebody was without erasing what happened.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION event_ticket_order_transitions_append_only()
      RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF NEW.actor_id IS NULL
             AND NEW.id IS NOT DISTINCT FROM OLD.id
             AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id
             AND NEW.from_status IS NOT DISTINCT FROM OLD.from_status
             AND NEW.to_status IS NOT DISTINCT FROM OLD.to_status
             AND NEW.actor_type IS NOT DISTINCT FROM OLD.actor_type
             AND NEW.reason IS NOT DISTINCT FROM OLD.reason
             AND NEW.at IS NOT DISTINCT FROM OLD.at THEN
            RETURN NEW;
          END IF;
        END IF;
        RAISE EXCEPTION 'event_ticket_order_transitions is append-only'
          USING ERRCODE = '0A000';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER event_ticket_order_transitions_no_change
      BEFORE UPDATE OR DELETE ON event_ticket_order_transitions
      FOR EACH ROW EXECUTE FUNCTION event_ticket_order_transitions_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER event_ticket_order_transitions_no_truncate
      BEFORE TRUNCATE ON event_ticket_order_transitions
      FOR EACH STATEMENT EXECUTE FUNCTION event_ticket_order_transitions_append_only()
    `);

    /*
     * ----------------------------------------------------------- payouts
     */
    await queryRunner.query(`
      CREATE TABLE event_ticket_payouts (
        event_id          uuid        PRIMARY KEY,
        organizer_user_id uuid        NULL,
        currency          char(3)     NOT NULL,
        status            text        NOT NULL DEFAULT 'none',
        amount_minor      bigint      NOT NULL DEFAULT 0,
        payout_due_at     timestamptz NOT NULL,
        transaction_id    uuid        NULL UNIQUE REFERENCES transactions (id) ON DELETE RESTRICT,
        paid_out_at       timestamptz NULL,
        failure_reason    text        NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_ticket_payouts_status_check
          CHECK (status IN (${list(TICKET_PAYOUT_STATUSES)})),
        CONSTRAINT event_ticket_payouts_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT event_ticket_payouts_amount_check CHECK (amount_minor >= 0),
        -- A failed payout needs a row to point at, and a paid one needs both.
        CONSTRAINT event_ticket_payouts_row_check
          CHECK (status IN ('none', 'pending') OR transaction_id IS NOT NULL),
        CONSTRAINT event_ticket_payouts_paid_check
          CHECK (status <> 'paid' OR paid_out_at IS NOT NULL)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_ticket_payouts_due_idx
         ON event_ticket_payouts (payout_due_at)
       WHERE status IN ('none', 'failed')`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE event_ticket_orders IS
        'RSVP-4 (P86b) paid ticket orders. A settled order writes the buyer''s rsvps row (guests = quantity - 1): there is no per-attendee ticket row, so capacity, the attendee list and P86a''s QR keep working unchanged (ADR-104).'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE event_ticket_order_transitions IS
        'Append-only by database trigger: the only UPDATE accepted is one that NULLs actor_id, which is what an AUTH-6 erasure needs.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE event_ticket_payouts IS
        'One per event, not one per order: an organizer is paid once for everything that settled, after the event (ticket.payout_delay_hours). There is no ticket commission stream, so the payout is the face value after discounts and refunds (PRD 12 q646).'`,
    );

    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, TICKET_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_payouts`);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS event_ticket_order_transitions_no_truncate
         ON event_ticket_order_transitions`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS event_ticket_order_transitions_no_change
         ON event_ticket_order_transitions`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_order_transitions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS event_ticket_order_transitions_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_order_lines`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_orders`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_promo_codes`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_tiers`);
    // The copy stays, for the reason `CreateRsvpTables` gives: a filled template
    // is an administrator's to edit, and the release before this one simply
    // never triggers it.
  }
}
