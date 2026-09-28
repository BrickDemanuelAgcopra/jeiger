/**
 * P97b · TASK-097b · `RST-2` — everything around the Guest Manager's floor
 * (feature map §22 rows 3 and 4; ADR-131).
 *
 * Four new tables, all `modules/restaurant`'s, read only by
 * `guest-manager/guest-operations.store.ts`:
 *
 * - **`restaurant_guests`** — what the host wrote about a guest (tags, a
 *   standing note) and the address the guest left with their consent (email
 *   capture). Keyed by P81's guest key — the account, else the blind index of
 *   the number — so it names nobody new; `guest_id` is the business-scoped
 *   digest the wire carries instead of the key (the index is an account lookup
 *   key and never leaves the server). A guest with no row is still in the
 *   guestbook: the book is the reservations and the line, this is only what
 *   was added to them.
 * - **`guest_texts`** — two-way texting on a party's number. A text names its
 *   subject (a booking, a party in the line, a to-go order) and never a
 *   person; `phone_index` is what an inbound reply is matched by, and
 *   `provider_message_id` is unique so a redelivered webhook lands once.
 * - **`to_go_orders`** — a ticket on the host stand: who, what (as typed),
 *   when, and whether it is ready. No price: `RST-3` owns menus (PRD §12 q872).
 * - **`guest_manager_settings`** — the Guest Manager's own switches: auto-remove
 *   of a no-show, and which POS adapter the floor tells.
 *
 * And columns on P81's and P97a's tables: a seating's **visit note**, the
 * **languages** a kiosk offers, the **language** and structured **requests**
 * of a waitlist party, and the requests a reservation's guest made at check-in.
 * Every one is nullable or defaulted, so the release before this one reads and
 * writes these tables unchanged (the `helm rollback` rule).
 *
 * The vocabularies behind CHECKs use the plain `col IN (…)` form that
 * `check-catalogues.test.ts` tracks.
 */

import { GUEST_TEXT_DIRECTIONS, GUEST_TEXT_SUBJECTS, TO_GO_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class GuestManagerOperations1789009000000 implements MigrationInterface {
  name = 'GuestManagerOperations1789009000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE restaurant_guests (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id      uuid        NOT NULL,
        guest_id         text        NOT NULL,
        user_id          uuid,
        phone_index      text,
        tags             text[]      NOT NULL DEFAULT '{}',
        note             text,
        email_encrypted  bytea,
        email_consent_at timestamptz,
        updated_by       uuid,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_guests_key_check CHECK ((user_id IS NULL) <> (phone_index IS NULL)),
        CONSTRAINT restaurant_guests_guest_id_check CHECK (guest_id ~ '^[0-9a-f]{32}$'),
        CONSTRAINT restaurant_guests_email_check
          CHECK ((email_encrypted IS NULL) = (email_consent_at IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX restaurant_guests_guest_key ON restaurant_guests (business_id, guest_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX restaurant_guests_user_idx ON restaurant_guests (user_id)
         WHERE user_id IS NOT NULL`,
    );

    await queryRunner.query(`ALTER TABLE table_seatings ADD COLUMN visit_note text`);
    await queryRunner.query(
      `ALTER TABLE restaurant_kiosks ADD COLUMN languages text[] NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(`ALTER TABLE waitlist_parties ADD COLUMN locale text`);
    await queryRunner.query(
      `ALTER TABLE waitlist_parties ADD COLUMN requests text[] NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `ALTER TABLE reservations ADD COLUMN guest_requests text[] NOT NULL DEFAULT '{}'`,
    );

    await queryRunner.query(`
      CREATE TABLE to_go_orders (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id           uuid        NOT NULL,
        guest_name            text,
        guest_phone_encrypted bytea,
        guest_phone_index     text,
        items                 text,
        pickup_at             timestamptz NOT NULL,
        status                text        NOT NULL DEFAULT 'placed',
        ready_at              timestamptz,
        closed_at             timestamptz,
        created_by            uuid,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT to_go_orders_status_check CHECK (status IN (${list(TO_GO_STATUSES)})),
        CONSTRAINT to_go_orders_phone_check
          CHECK ((guest_phone_encrypted IS NULL) = (guest_phone_index IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX to_go_orders_pickup_idx ON to_go_orders (business_id, pickup_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE guest_texts (
        id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id         uuid        NOT NULL,
        subject_type        text        NOT NULL,
        subject_id          uuid        NOT NULL,
        direction           text        NOT NULL,
        phone_index         text,
        body                text        NOT NULL,
        sent_by             uuid,
        provider_message_id text,
        created_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT guest_texts_subject_check CHECK (subject_type IN (${list(GUEST_TEXT_SUBJECTS)})),
        CONSTRAINT guest_texts_direction_check
          CHECK (direction IN (${list(GUEST_TEXT_DIRECTIONS)})),
        CONSTRAINT guest_texts_sender_check CHECK (direction = 'out' OR sent_by IS NULL)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX guest_texts_thread_idx
         ON guest_texts (business_id, subject_type, subject_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX guest_texts_reply_idx ON guest_texts (phone_index, created_at DESC)
         WHERE direction = 'out' AND phone_index IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX guest_texts_provider_message_key ON guest_texts (provider_message_id)
         WHERE provider_message_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE guest_manager_settings (
        business_id          uuid        PRIMARY KEY,
        auto_no_show_minutes integer,
        pos_provider         text        NOT NULL DEFAULT 'none',
        updated_by           uuid,
        updated_at           timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT guest_manager_settings_auto_no_show_check
          CHECK (auto_no_show_minutes IS NULL OR auto_no_show_minutes BETWEEN 0 AND 240)
      )
    `);
    // The auto-remove sweep's page: confirmed bookings, soonest first.
    await queryRunner.query(
      `CREATE INDEX reservations_confirmed_start_idx ON reservations (starts_at)
         WHERE status = 'confirmed'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS reservations_confirmed_start_idx`);
    await queryRunner.query(`DROP TABLE IF EXISTS guest_manager_settings`);
    await queryRunner.query(`DROP TABLE IF EXISTS guest_texts`);
    await queryRunner.query(`DROP TABLE IF EXISTS to_go_orders`);
    await queryRunner.query(`ALTER TABLE reservations DROP COLUMN IF EXISTS guest_requests`);
    await queryRunner.query(`ALTER TABLE waitlist_parties DROP COLUMN IF EXISTS requests`);
    await queryRunner.query(`ALTER TABLE waitlist_parties DROP COLUMN IF EXISTS locale`);
    await queryRunner.query(`ALTER TABLE restaurant_kiosks DROP COLUMN IF EXISTS languages`);
    await queryRunner.query(`ALTER TABLE table_seatings DROP COLUMN IF EXISTS visit_note`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_guests`);
  }
}
