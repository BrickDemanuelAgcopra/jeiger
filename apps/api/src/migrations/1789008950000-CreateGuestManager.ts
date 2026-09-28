/**
 * P97a · TASK-097a · `RST-2` — the Guest Manager's floor (feature map §22 row 3;
 * ADR-130).
 *
 * Six tables, all `modules/restaurant`'s, read only by
 * `guest-manager/guest-manager.store.ts`:
 *
 * - **`floor_plans`** — a room drawn to scale (Main floor, Patio, Private
 *   room). Archived, never deleted: a table on it may have a history.
 * - **`table_sections`** — a server's section, optionally naming the account
 *   that works it.
 * - **`restaurant_tables`** — a table: where it is, the parties it seats, the
 *   reservation area its covers count in, and its **status**, which is what is
 *   physically true of it (`TABLE_STATUSES`). "Reserved" is not a status — it is
 *   an assignment with a time.
 * - **`table_seatings`** — one party at one or more tables, with its course.
 *   A reservation's or a waitlist party's seating names that row; a walk-in's
 *   names none. The seating is what holds covers for a party with no
 *   reservation (PRD §12 q535), so it records the area and when the party is
 *   expected to leave, both fixed when it sat down.
 * - **`table_seating_tables`** — which tables a seating holds. `open` is the
 *   seating's `cleared_at IS NULL`, copied down so a partial unique index can
 *   say "one open seating per table" — the last word if anything slips past the
 *   venue lock.
 * - **`table_assignments`** — a table set aside for a reservation or an
 *   accepted venue booking. It stores **the link and nothing else**: the slot,
 *   the party and whether the booking still stands are read from the booking's
 *   owner every time, so a modified or cancelled booking never leaves a stale
 *   block behind.
 *
 * The status and kind columns use the plain `col IN (…)` form, which
 * `test/quality/check-catalogues.test.ts` tracks against a snapshot. Foreign
 * keys stay inside the module: to `reservation_areas`, `reservations` and
 * `waitlist_parties` they are `SET NULL`, because `AUTH-6` erasure deletes a
 * person's place in a line and the seating must survive it as a count.
 */

import {
  SEATING_PARTY_KINDS,
  TABLE_ASSIGNMENT_SUBJECTS,
  TABLE_SHAPES,
  TABLE_STATUSES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateGuestManager1789008950000 implements MigrationInterface {
  name = 'CreateGuestManager1789008950000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE floor_plans (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid        NOT NULL,
        name        text        NOT NULL,
        width       integer     NOT NULL,
        height      integer     NOT NULL,
        sort_order  integer     NOT NULL DEFAULT 0,
        archived_at timestamptz,
        updated_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT floor_plans_extent_check
          CHECK (width BETWEEN 1 AND 10000 AND height BETWEEN 1 AND 10000)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX floor_plans_live_name_key ON floor_plans (business_id, lower(name))
         WHERE archived_at IS NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE table_sections (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id   uuid        NOT NULL,
        name          text        NOT NULL,
        colour        text        NOT NULL,
        staff_user_id uuid,
        archived_at   timestamptz,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT table_sections_colour_check CHECK (colour ~ '^#[0-9a-fA-F]{6}$')
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX table_sections_live_name_key ON table_sections (business_id, lower(name))
         WHERE archived_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX table_sections_staff_idx ON table_sections (staff_user_id)
         WHERE staff_user_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE restaurant_tables (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id       uuid        NOT NULL,
        floor_plan_id     uuid        NOT NULL REFERENCES floor_plans (id),
        area_id           uuid        REFERENCES reservation_areas (id) ON DELETE SET NULL,
        section_id        uuid        REFERENCES table_sections (id) ON DELETE SET NULL,
        label             text        NOT NULL,
        min_covers        integer     NOT NULL DEFAULT 1,
        max_covers        integer     NOT NULL,
        shape             text        NOT NULL,
        x                 integer     NOT NULL,
        y                 integer     NOT NULL,
        width             integer     NOT NULL,
        height            integer     NOT NULL,
        rotation          integer     NOT NULL DEFAULT 0,
        status            text        NOT NULL DEFAULT 'available',
        status_changed_at timestamptz NOT NULL DEFAULT now(),
        archived_at       timestamptz,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_tables_status_check CHECK (status IN (${list(TABLE_STATUSES)})),
        CONSTRAINT restaurant_tables_shape_check CHECK (shape IN (${list(TABLE_SHAPES)})),
        CONSTRAINT restaurant_tables_covers_check
          CHECK (min_covers >= 1 AND max_covers >= min_covers AND max_covers <= 50),
        CONSTRAINT restaurant_tables_geometry_check
          CHECK (x >= 0 AND y >= 0 AND width >= 1 AND height >= 1 AND rotation BETWEEN 0 AND 359),
        CONSTRAINT restaurant_tables_archived_check
          CHECK (archived_at IS NULL OR status <> 'seated')
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX restaurant_tables_live_label_key
         ON restaurant_tables (floor_plan_id, lower(label)) WHERE archived_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX restaurant_tables_business_idx ON restaurant_tables (business_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE table_seatings (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id       uuid        NOT NULL,
        party_kind        text        NOT NULL,
        reservation_id    uuid        REFERENCES reservations (id) ON DELETE SET NULL,
        waitlist_party_id uuid        REFERENCES waitlist_parties (id) ON DELETE SET NULL,
        party_size        integer     NOT NULL,
        area_id           uuid        REFERENCES reservation_areas (id) ON DELETE SET NULL,
        course_status     text,
        seated_at         timestamptz NOT NULL,
        expected_end_at   timestamptz,
        cleared_at        timestamptz,
        seated_by         uuid,
        cleared_by        uuid,
        created_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT table_seatings_kind_check CHECK (party_kind IN (${list(SEATING_PARTY_KINDS)})),
        CONSTRAINT table_seatings_party_check CHECK (party_size >= 1),
        CONSTRAINT table_seatings_subject_check CHECK (
          (party_kind = 'reservation' OR reservation_id IS NULL)
          AND (party_kind = 'waitlist' OR waitlist_party_id IS NULL)
        ),
        CONSTRAINT table_seatings_cleared_check CHECK (cleared_at IS NULL OR cleared_at >= seated_at)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX table_seatings_open_idx ON table_seatings (business_id) WHERE cleared_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX table_seatings_open_reservation_key ON table_seatings (reservation_id)
         WHERE reservation_id IS NOT NULL AND cleared_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX table_seatings_waitlist_key ON table_seatings (waitlist_party_id)
         WHERE waitlist_party_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE table_seating_tables (
        seating_id uuid    NOT NULL REFERENCES table_seatings (id) ON DELETE CASCADE,
        table_id   uuid    NOT NULL REFERENCES restaurant_tables (id),
        open       boolean NOT NULL DEFAULT true,
        PRIMARY KEY (seating_id, table_id)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX table_seating_tables_open_key ON table_seating_tables (table_id)
         WHERE open`,
    );

    await queryRunner.query(`
      CREATE TABLE table_assignments (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id  uuid        NOT NULL,
        table_id     uuid        NOT NULL REFERENCES restaurant_tables (id),
        subject_type text        NOT NULL,
        subject_id   uuid        NOT NULL,
        created_by   uuid,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT table_assignments_subject_check
          CHECK (subject_type IN (${list(TABLE_ASSIGNMENT_SUBJECTS)}))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX table_assignments_key
         ON table_assignments (table_id, subject_type, subject_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX table_assignments_subject_idx
         ON table_assignments (business_id, subject_type, subject_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS table_assignments`);
    await queryRunner.query(`DROP TABLE IF EXISTS table_seating_tables`);
    await queryRunner.query(`DROP TABLE IF EXISTS table_seatings`);
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_tables`);
    await queryRunner.query(`DROP TABLE IF EXISTS table_sections`);
    await queryRunner.query(`DROP TABLE IF EXISTS floor_plans`);
  }
}
