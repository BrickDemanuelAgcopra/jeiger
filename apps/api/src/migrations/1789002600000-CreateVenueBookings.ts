/**
 * `venue_bookings` and `venue_theme_notices` — P44 · TASK-044 (`EVT-4`, `RST-4`,
 * `INB-1` routing; PDD §8.5).
 *
 * The P44 prompt writes the booking as `venue_bookings(id, event_id,
 * business_id, slot_start, slot_end, party_size, status
 * requested|accepted|declined|proposed_time|cancelled, proposed_slot,
 * capacity_blocked, preorder_json, notes)`. Every column is here. ADR-052
 * records the additions:
 *
 * - `proposed_slot` is **two columns**, `proposed_slot_start` and
 *   `proposed_slot_end`, present together or not at all, so a half-proposed
 *   time cannot exist and the pair is comparable without parsing JSON.
 * - `conversation_id` is the inbox thread the request was routed into. It
 *   points at `modules/social`'s table and so carries no foreign key, for the
 *   reason `CreateEventTables` gives.
 * - `decided_by` / `decided_at` say who answered and when, together.
 *
 * ## Six properties the database holds
 *
 * 1. **A status is a catalogue value**, written from `@jeiger/contracts`.
 * 2. **A slot runs forwards**, and so does a proposed one.
 * 3. **A party is at least one person.**
 * 4. **`capacity_blocked` is true exactly when the booking is accepted.** A
 *    service that forgot to clear it on cancellation would leave a venue full
 *    for ever; the CHECK makes that write fail instead.
 * 5. **One active booking per event** — a partial unique index over the three
 *    statuses in which a booking still stands. This is what makes a redelivered
 *    `event.confirmed` idempotent, and it is not a convenience: two requests
 *    for one event would let a venue accept both.
 * 6. **One theme notice per event per business.**
 *
 * ## What the database does *not* hold, and why
 *
 * Capacity. "The accepted parties overlapping this slot, plus this one, fit in
 * `businesses.venue_capacity`" is a sum across rows against a column another
 * module owns, which no CHECK or exclusion constraint can express. The service
 * holds a transaction-scoped advisory lock keyed on the business while it
 * counts and writes, so two accepts for the same venue serialise; the
 * integration test races two of them.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { ACTIVE_VENUE_BOOKING_STATUSES, VENUE_BOOKING_STATUSES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateVenueBookings1789002600000 implements MigrationInterface {
  name = 'CreateVenueBookings1789002600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE venue_bookings (
        id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id             uuid        NOT NULL,
        business_id          uuid        NOT NULL,
        slot_start           timestamptz NOT NULL,
        slot_end             timestamptz NOT NULL,
        party_size           integer     NOT NULL,
        status               text        NOT NULL DEFAULT 'requested',
        proposed_slot_start  timestamptz,
        proposed_slot_end    timestamptz,
        capacity_blocked     boolean     NOT NULL DEFAULT false,
        preorder_json        jsonb       NOT NULL DEFAULT '[]'::jsonb,
        notes                text,
        conversation_id      uuid,
        decided_by           uuid,
        decided_at           timestamptz,
        created_at           timestamptz NOT NULL DEFAULT now(),
        updated_at           timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT venue_bookings_status_check
          CHECK (status IN (${list(VENUE_BOOKING_STATUSES)})),
        CONSTRAINT venue_bookings_slot_check CHECK (slot_end > slot_start),
        CONSTRAINT venue_bookings_party_check CHECK (party_size >= 1),
        CONSTRAINT venue_bookings_proposed_pair_check
          CHECK ((proposed_slot_start IS NULL) = (proposed_slot_end IS NULL)),
        CONSTRAINT venue_bookings_proposed_slot_check
          CHECK (proposed_slot_start IS NULL OR proposed_slot_end > proposed_slot_start),
        CONSTRAINT venue_bookings_capacity_check
          CHECK (capacity_blocked = (status = 'accepted')),
        CONSTRAINT venue_bookings_decided_pair_check
          CHECK (decided_by IS NULL OR decided_at IS NOT NULL),
        CONSTRAINT venue_bookings_preorder_array_check
          CHECK (jsonb_typeof(preorder_json) = 'array'),
        CONSTRAINT venue_bookings_notes_length_check
          CHECK (notes IS NULL OR char_length(notes) <= 1000)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX venue_bookings_active_event_key
        ON venue_bookings (event_id)
        WHERE status IN (${list(ACTIVE_VENUE_BOOKING_STATUSES)})
    `);
    // The capacity count and the bookings calendar: one venue's slots in a range.
    await queryRunner.query(`
      CREATE INDEX venue_bookings_business_slot_idx
        ON venue_bookings (business_id, slot_start, slot_end)
    `);
    await queryRunner.query(`CREATE INDEX venue_bookings_event_idx ON venue_bookings (event_id)`);
    await queryRunner.query(`
      CREATE INDEX venue_bookings_decided_by_idx
        ON venue_bookings (decided_by) WHERE decided_by IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE venue_theme_notices (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id         uuid        NOT NULL,
        business_id      uuid        NOT NULL,
        product_ids      uuid[]      NOT NULL,
        conversation_id  uuid,
        created_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT venue_theme_notices_products_check CHECK (cardinality(product_ids) >= 1),
        CONSTRAINT venue_theme_notices_event_business_key UNIQUE (event_id, business_id)
      )
    `);

    await queryRunner.query(
      `COMMENT ON TABLE venue_bookings IS 'EVT-4 / RST-4 (PDD §8.5): a venue request for one event, routed into the business inbox. capacity_blocked is true exactly while accepted (CHECK); the capacity sum itself is enforced by the service under an advisory lock on business_id.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE venue_theme_notices IS 'Feature map §11/§24: a business told that an event uses its products as the theme. One per event per business.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_theme_notices`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_bookings`);
  }
}
