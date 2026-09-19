/**
 * P81 · TASK-081 · `RST-1` — reservations, the remote waitlist and kiosk
 * basics (feature map §22; ADR-089).
 *
 * Seven tables, all `modules/restaurant`'s:
 *
 * - **`reservation_settings`** — a business's switches and terms: whether it
 *   takes reservations and waitlist parties, its default interval, party sizes
 *   and the duration each is kept, a narrower booking window, and its
 *   cancellation policy. A business with no row takes nothing.
 * - **`reservation_shifts`** — the weekly windows seatings may *start* in.
 *   `sort_order` is the order the business listed them in: rows written in one
 *   transaction share `created_at`, so without it the list comes back in
 *   whatever order the ids happened to sort in.
 * - **`reservation_areas`** — seating areas and their covers: the inventory.
 * - **`reservation_links`** — booking links (feature map §22 "booking links,
 *   Google/Apple Maps/social booking"), each a code and where it is posted.
 * - **`reservations`** — one table's booking. A hold (`held`) counts against
 *   the inventory only while `hold_expires_at` is ahead, so an unconfirmed hold
 *   frees itself without a job. The guest's number and address are
 *   `CONTACT_VAULT` envelopes; `guest_phone_index` is the blind index that
 *   finds a guest's history at a business without decrypting anything. The
 *   policy is copied onto the row when the table is confirmed: a later edit to
 *   the business's terms never moves a booking already made.
 * - **`waitlist_parties`** — the remote waitlist. One live entry per account
 *   and per number at a venue (partial unique indexes). A party with no account
 *   holds a status link whose token is stored only as its SHA-256.
 * - **`restaurant_kiosks`** — self check-in devices, authenticated by a token
 *   stored only as its SHA-256.
 *
 * The nullable columns behind a catalogue (`cancelled_by`, `quoted_source`) use
 * the plain `col IN (…)` form: `NULL IN (…)` is `NULL`, which a CHECK accepts,
 * and the plain form is the one `test/quality/check-catalogues.test.ts` tracks
 * against a snapshot — so neither catalogue can change without a migration.
 * `policy ->> 'cardRequired'` is a JSON field rather than a column, so it is not
 * tracked; `CancellationPolicySchema` is what validates a policy.
 *
 * No foreign key leaves the module: `business_id`, `user_id`, `link_id` and
 * `card_method_id` name rows other modules own. Capacity is not a constraint —
 * it is a question about several rows, asked under the venue's advisory lock
 * (the P44 rule), the same lock a venue booking's acceptance takes.
 */

import {
  BOOKING_LINK_SOURCES,
  RESERVATION_CANCELLERS,
  RESERVATION_CARD_RULES,
  RESERVATION_SOURCES,
  RESERVATION_STATUSES,
  WAIT_ESTIMATE_SOURCES,
  WAITLIST_SOURCES,
  WAITLIST_STATUSES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateRestaurantSuite1789006200000 implements MigrationInterface {
  name = 'CreateRestaurantSuite1789006200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE reservation_settings (
        business_id        uuid        PRIMARY KEY,
        accepting          boolean     NOT NULL DEFAULT false,
        waitlist_open      boolean     NOT NULL DEFAULT false,
        interval_minutes   int,
        min_party          int         NOT NULL DEFAULT 1,
        max_party          int         NOT NULL DEFAULT 8,
        durations          jsonb       NOT NULL DEFAULT '[]'::jsonb,
        min_notice_minutes int,
        max_days_ahead     int,
        policy             jsonb       NOT NULL,
        updated_by         uuid,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reservation_settings_party_check CHECK (min_party >= 1 AND max_party >= min_party),
        CONSTRAINT reservation_settings_interval_check
          CHECK (interval_minutes IS NULL OR (interval_minutes BETWEEN 5 AND 120 AND interval_minutes % 5 = 0)),
        CONSTRAINT reservation_settings_durations_check CHECK (jsonb_typeof(durations) = 'array'),
        CONSTRAINT reservation_settings_card_rule_check
          CHECK ((policy ->> 'cardRequired') IN (${list(RESERVATION_CARD_RULES)}))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE reservation_shifts (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id      uuid        NOT NULL,
        name             text        NOT NULL,
        windows          jsonb       NOT NULL DEFAULT '{}'::jsonb,
        interval_minutes int,
        max_party        int,
        sort_order       int         NOT NULL DEFAULT 0,
        active           boolean     NOT NULL DEFAULT true,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reservation_shifts_windows_check CHECK (jsonb_typeof(windows) = 'object'),
        CONSTRAINT reservation_shifts_interval_check
          CHECK (interval_minutes IS NULL OR (interval_minutes BETWEEN 5 AND 120 AND interval_minutes % 5 = 0)),
        CONSTRAINT reservation_shifts_party_check CHECK (max_party IS NULL OR max_party >= 1)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX reservation_shifts_business_idx ON reservation_shifts (business_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE reservation_areas (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid        NOT NULL,
        name        text        NOT NULL,
        covers      int         NOT NULL,
        min_party   int         NOT NULL DEFAULT 1,
        max_party   int,
        sort_order  int         NOT NULL DEFAULT 0,
        active      boolean     NOT NULL DEFAULT true,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reservation_areas_covers_check CHECK (covers >= 1),
        CONSTRAINT reservation_areas_party_check
          CHECK (min_party >= 1 AND (max_party IS NULL OR max_party >= min_party))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX reservation_areas_business_idx ON reservation_areas (business_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE reservation_links (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid        NOT NULL,
        code        text        NOT NULL UNIQUE,
        label       text        NOT NULL,
        source      text        NOT NULL,
        active      boolean     NOT NULL DEFAULT true,
        created_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reservation_links_source_check CHECK (source IN (${list(BOOKING_LINK_SOURCES)})),
        CONSTRAINT reservation_links_code_check CHECK (code ~ '^[A-Za-z0-9]{10}$')
      )
    `);
    await queryRunner.query(
      `CREATE INDEX reservation_links_business_idx ON reservation_links (business_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE reservations (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id           uuid        NOT NULL,
        user_id               uuid,
        code                  text        NOT NULL,
        status                text        NOT NULL,
        source                text        NOT NULL,
        link_id               uuid,
        partner_key           text,
        partner_ref           text,
        starts_at             timestamptz NOT NULL,
        ends_at               timestamptz NOT NULL,
        party_size            int         NOT NULL,
        area_id               uuid,
        requested_area_id     uuid,
        area_guaranteed       boolean     NOT NULL DEFAULT false,
        guest_name            text,
        guest_phone_encrypted bytea,
        guest_phone_index     text,
        guest_email_encrypted bytea,
        special_requests      text,
        host_note             text,
        hold_expires_at       timestamptz,
        card_method_id        uuid,
        card_held_at          timestamptz,
        policy                jsonb       NOT NULL,
        fee_due_minor         int         NOT NULL DEFAULT 0,
        fee_currency          text,
        late_cancel           boolean     NOT NULL DEFAULT false,
        cancelled_by          text,
        confirmed_at          timestamptz,
        arrived_at            timestamptz,
        seated_at             timestamptz,
        closed_at             timestamptz,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reservations_code_key UNIQUE (business_id, code),
        CONSTRAINT reservations_status_check CHECK (status IN (${list(RESERVATION_STATUSES)})),
        CONSTRAINT reservations_source_check CHECK (source IN (${list(RESERVATION_SOURCES)})),
        CONSTRAINT reservations_cancelled_by_check
          CHECK (cancelled_by IN (${list(RESERVATION_CANCELLERS)})),
        CONSTRAINT reservations_slot_check CHECK (ends_at > starts_at),
        CONSTRAINT reservations_party_check CHECK (party_size >= 1),
        CONSTRAINT reservations_hold_check CHECK (status <> 'held' OR hold_expires_at IS NOT NULL),
        CONSTRAINT reservations_cancelled_check CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL)),
        CONSTRAINT reservations_fee_check
          CHECK (fee_due_minor >= 0 AND (fee_due_minor = 0 OR fee_currency IS NOT NULL)),
        CONSTRAINT reservations_card_check CHECK ((card_method_id IS NULL) = (card_held_at IS NULL)),
        CONSTRAINT reservations_link_check CHECK (link_id IS NULL OR source = 'link'),
        CONSTRAINT reservations_partner_check CHECK ((source = 'partner') = (partner_key IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX reservations_book_idx ON reservations (business_id, starts_at)
         WHERE status IN ('held', 'confirmed', 'arrived', 'seated')`,
    );
    await queryRunner.query(
      `CREATE INDEX reservations_business_idx ON reservations (business_id, starts_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX reservations_user_idx ON reservations (user_id, starts_at DESC)
         WHERE user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX reservations_guest_phone_idx ON reservations (business_id, guest_phone_index)
         WHERE guest_phone_index IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE waitlist_parties (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id           uuid        NOT NULL,
        user_id               uuid,
        source                text        NOT NULL,
        status                text        NOT NULL DEFAULT 'waiting',
        party_size            int         NOT NULL,
        guest_name            text        NOT NULL,
        guest_phone_encrypted bytea,
        guest_phone_index     text,
        note                  text,
        quoted_wait_minutes   int,
        quoted_source         text,
        status_token_hash     text        UNIQUE,
        joined_at             timestamptz NOT NULL DEFAULT now(),
        front_notified_at     timestamptz,
        notified_at           timestamptz,
        seated_at             timestamptz,
        closed_at             timestamptz,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT waitlist_parties_status_check CHECK (status IN (${list(WAITLIST_STATUSES)})),
        CONSTRAINT waitlist_parties_source_check CHECK (source IN (${list(WAITLIST_SOURCES)})),
        CONSTRAINT waitlist_parties_quoted_source_check
          CHECK (quoted_source IN (${list(WAIT_ESTIMATE_SOURCES)})),
        CONSTRAINT waitlist_parties_party_check CHECK (party_size >= 1),
        CONSTRAINT waitlist_parties_notified_check CHECK (status <> 'notified' OR notified_at IS NOT NULL),
        CONSTRAINT waitlist_parties_phone_check
          CHECK ((guest_phone_encrypted IS NULL) = (guest_phone_index IS NULL)),
        CONSTRAINT waitlist_parties_closed_check
          CHECK ((status IN ('waiting', 'notified')) = (closed_at IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX waitlist_parties_line_idx ON waitlist_parties (business_id, joined_at)
         WHERE status IN ('waiting', 'notified')`,
    );
    await queryRunner.query(
      `CREATE INDEX waitlist_parties_seated_idx ON waitlist_parties (business_id, seated_at)
         WHERE seated_at IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX waitlist_parties_live_user_key ON waitlist_parties (business_id, user_id)
         WHERE user_id IS NOT NULL AND status IN ('waiting', 'notified')`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX waitlist_parties_live_phone_key ON waitlist_parties (business_id, guest_phone_index)
         WHERE guest_phone_index IS NOT NULL AND status IN ('waiting', 'notified')`,
    );
    await queryRunner.query(
      `CREATE INDEX waitlist_parties_user_idx ON waitlist_parties (user_id) WHERE user_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_kiosks (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id  uuid        NOT NULL,
        name         text        NOT NULL,
        locale       text        NOT NULL DEFAULT 'en',
        token_hash   text        NOT NULL UNIQUE,
        active       boolean     NOT NULL DEFAULT true,
        created_by   uuid,
        last_seen_at timestamptz,
        created_at   timestamptz NOT NULL DEFAULT now(),
        revoked_at   timestamptz,
        CONSTRAINT restaurant_kiosks_active_check CHECK (active = (revoked_at IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX restaurant_kiosks_business_idx ON restaurant_kiosks (business_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_kiosks`);
    await queryRunner.query(`DROP TABLE IF EXISTS waitlist_parties`);
    await queryRunner.query(`DROP TABLE IF EXISTS reservations`);
    await queryRunner.query(`DROP TABLE IF EXISTS reservation_links`);
    await queryRunner.query(`DROP TABLE IF EXISTS reservation_areas`);
    await queryRunner.query(`DROP TABLE IF EXISTS reservation_shifts`);
    await queryRunner.query(`DROP TABLE IF EXISTS reservation_settings`);
  }
}
