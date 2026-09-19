/**
 * P80 · TASK-080 · `SVC-1` — Request a Quote, leads, quotes, appointments
 * (feature map §21; ADR-088).
 *
 * Seven tables, all `modules/services`'s:
 *
 * - **`service_questionnaires`** — feature map §21's "dynamic form builder":
 *   one questionnaire per category, `version` bumped on every write. A project
 *   stores the questions it was asked beside its answers, so a later edit here
 *   never changes what an old answer meant.
 * - **`service_settings`** — a business's switches: whether it takes leads,
 *   whether it browses Nearby Jobs, and how it takes appointments. A business
 *   with no row takes nothing.
 * - **`service_projects`** — the consumer's request. `category_path` is the
 *   category and every ancestor, fixed when the project is written, which is
 *   what Nearby Jobs matches a business's categories against with one `&&`.
 *   `geom` is the work's point **rounded to three decimals** (PRD §12 q522) and
 *   is never shown to a business; `location_label` is.
 * - **`service_leads`** — one per business a project reached (`UNIQUE
 *   (project_id, business_id)`, so a resend or a racing Nearby claim cannot
 *   deliver twice). `first_response_at` is what response time and rate are
 *   derived from; nothing is ever incremented.
 * - **`service_quotes`** — at most one standing quote per lead, revised in place
 *   (`revision`), valid until `valid_until` (`quote.expiry_days`).
 * - **`service_project_updates`** — feature map §21's "broadcast updates", kept
 *   so the consumer's page and a business opening the lead later read the same
 *   history the threads were sent.
 * - **`service_appointments`** — requests against a business's JEIGER calendar.
 *   Overlap is refused under a per-business advisory lock (the P44 rule: a row
 *   lock cannot protect a question about several rows).
 *
 * No foreign key leaves the module: `business_id`, `user_id`, `category_id` and
 * `conversation_id` name rows other modules own.
 */

import {
  APPOINTMENT_MODES,
  APPOINTMENT_STATUSES,
  SERVICE_LEAD_SOURCES,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  SERVICE_PROJECT_TIMINGS,
  SERVICE_QUOTE_PRICE_TYPES,
  SERVICE_RESPONSE_KINDS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateServices1789006100000 implements MigrationInterface {
  name = 'CreateServices1789006100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE service_questionnaires (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        category_id uuid        NOT NULL UNIQUE,
        version     int         NOT NULL DEFAULT 1,
        active      boolean     NOT NULL DEFAULT true,
        questions   jsonb       NOT NULL DEFAULT '[]'::jsonb,
        updated_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_questionnaires_questions_check CHECK (jsonb_typeof(questions) = 'array'),
        CONSTRAINT service_questionnaires_version_check CHECK (version >= 1)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE service_settings (
        business_id      uuid        PRIMARY KEY,
        accepting_leads  boolean     NOT NULL DEFAULT false,
        nearby_jobs      boolean     NOT NULL DEFAULT false,
        appointment_mode text        NOT NULL DEFAULT 'off',
        booking_url      text,
        slot_minutes     int,
        windows          jsonb       NOT NULL DEFAULT '{}'::jsonb,
        updated_by       uuid,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_settings_appointment_mode_check CHECK (appointment_mode IN (${list(APPOINTMENT_MODES)})),
        CONSTRAINT service_settings_booking_url_check
          CHECK (appointment_mode <> 'booking_url' OR booking_url IS NOT NULL),
        CONSTRAINT service_settings_slot_check
          CHECK ((appointment_mode <> 'jeiger' OR slot_minutes IS NOT NULL)
            AND (slot_minutes IS NULL OR slot_minutes BETWEEN 15 AND 480)),
        CONSTRAINT service_settings_windows_check CHECK (jsonb_typeof(windows) = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE service_projects (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id               uuid        NOT NULL,
        category_id           uuid        NOT NULL,
        category_path         uuid[]      NOT NULL,
        status                text        NOT NULL DEFAULT 'draft',
        title                 text        NOT NULL,
        description           text        NOT NULL,
        answers               jsonb       NOT NULL DEFAULT '{}'::jsonb,
        questions             jsonb       NOT NULL DEFAULT '[]'::jsonb,
        questionnaire_version int,
        timing                text        NOT NULL,
        desired_date          date,
        budget_min_minor      bigint,
        budget_max_minor      bigint,
        budget_currency       char(3),
        location_label        text        NOT NULL,
        geom                  geometry(Point, 4326) NOT NULL,
        photo_media_ids       uuid[]      NOT NULL DEFAULT '{}',
        nearby_opt_in         boolean     NOT NULL DEFAULT false,
        region                char(2),
        hired_lead_id         uuid,
        opened_at             timestamptz,
        expires_at            timestamptz,
        closed_at             timestamptz,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_projects_status_check CHECK (status IN (${list(SERVICE_PROJECT_STATUSES)})),
        CONSTRAINT service_projects_timing_check CHECK (timing IN (${list(SERVICE_PROJECT_TIMINGS)})),
        CONSTRAINT service_projects_date_check CHECK ((timing = 'on_date') = (desired_date IS NOT NULL)),
        CONSTRAINT service_projects_title_check CHECK (length(title) BETWEEN 1 AND 120),
        CONSTRAINT service_projects_description_check CHECK (length(description) BETWEEN 1 AND 5000),
        CONSTRAINT service_projects_label_check CHECK (length(location_label) BETWEEN 1 AND 200),
        CONSTRAINT service_projects_path_check
          CHECK (cardinality(category_path) >= 1 AND category_id = ANY (category_path)),
        CONSTRAINT service_projects_budget_check CHECK (
          (budget_min_minor IS NULL AND budget_max_minor IS NULL AND budget_currency IS NULL)
          OR (budget_currency IS NOT NULL
            AND (budget_min_minor IS NOT NULL OR budget_max_minor IS NOT NULL)
            AND (budget_min_minor IS NULL OR budget_min_minor >= 0)
            AND (budget_max_minor IS NULL OR budget_max_minor >= 0)
            AND (budget_min_minor IS NULL OR budget_max_minor IS NULL
              OR budget_min_minor <= budget_max_minor))
        ),
        -- A draft was never sent; anything sent has the instants it was sent and expires.
        CONSTRAINT service_projects_opened_check CHECK (
          (status <> 'draft' OR opened_at IS NULL)
          AND (status NOT IN ('open', 'hired', 'expired')
            OR (opened_at IS NOT NULL AND expires_at IS NOT NULL))
        ),
        CONSTRAINT service_projects_hired_check CHECK (status <> 'hired' OR hired_lead_id IS NOT NULL),
        CONSTRAINT service_projects_closed_check
          CHECK ((status IN ('closed', 'cancelled', 'expired')) = (closed_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX service_projects_user_idx ON service_projects (user_id, created_at DESC)`,
    );
    // Nearby Jobs' one read, and the expiry sweep's.
    await queryRunner.query(
      `CREATE INDEX service_projects_nearby_idx ON service_projects USING gist (geom)
         WHERE status = 'open' AND nearby_opt_in`,
    );
    await queryRunner.query(
      `CREATE INDEX service_projects_open_expiry_idx ON service_projects (expires_at) WHERE status = 'open'`,
    );

    await queryRunner.query(`
      CREATE TABLE service_leads (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id        uuid        NOT NULL REFERENCES service_projects (id) ON DELETE CASCADE,
        business_id       uuid        NOT NULL,
        source            text        NOT NULL,
        status            text        NOT NULL DEFAULT 'new',
        conversation_id   uuid,
        delivered_at      timestamptz NOT NULL DEFAULT now(),
        viewed_at         timestamptz,
        first_response_at timestamptz,
        responded_via     text,
        decline_reason    text,
        decided_by        uuid,
        decided_at        timestamptz,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_leads_project_business_key UNIQUE (project_id, business_id),
        CONSTRAINT service_leads_source_check CHECK (source IN (${list(SERVICE_LEAD_SOURCES)})),
        CONSTRAINT service_leads_status_check CHECK (status IN (${list(SERVICE_LEAD_STATUSES)})),
        CONSTRAINT service_leads_responded_via_check
          CHECK (responded_via IS NULL OR responded_via IN (${list(SERVICE_RESPONSE_KINDS)})),
        CONSTRAINT service_leads_response_pair_check
          CHECK ((first_response_at IS NULL) = (responded_via IS NULL)),
        CONSTRAINT service_leads_response_order_check
          CHECK (first_response_at IS NULL OR first_response_at >= delivered_at),
        CONSTRAINT service_leads_decline_reason_check
          CHECK (decline_reason IS NULL OR length(decline_reason) <= 500)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX service_leads_business_idx ON service_leads (business_id, delivered_at DESC)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX service_leads_conversation_key ON service_leads (conversation_id)
         WHERE conversation_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE service_quotes (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        lead_id           uuid        NOT NULL UNIQUE REFERENCES service_leads (id) ON DELETE CASCADE,
        business_id       uuid        NOT NULL,
        price_type        text        NOT NULL,
        amount_minor      bigint,
        max_amount_minor  bigint,
        currency          char(3),
        earliest_start    date,
        availability_note text,
        message           text        NOT NULL,
        revision          int         NOT NULL DEFAULT 1,
        valid_until       timestamptz NOT NULL,
        created_by        uuid,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_quotes_price_type_check CHECK (price_type IN (${list(SERVICE_QUOTE_PRICE_TYPES)})),
        CONSTRAINT service_quotes_message_check CHECK (length(message) BETWEEN 1 AND 2000),
        CONSTRAINT service_quotes_note_check
          CHECK (availability_note IS NULL OR length(availability_note) <= 500),
        CONSTRAINT service_quotes_revision_check CHECK (revision >= 1),
        -- ServiceQuoteWriteSchema's shape rule, so a scripted write cannot store another.
        CONSTRAINT service_quotes_shape_check CHECK (
          (price_type = 'on_site' AND amount_minor IS NULL AND max_amount_minor IS NULL)
          OR (price_type <> 'on_site' AND amount_minor > 0 AND currency IS NOT NULL
            AND ((price_type = 'range') = (max_amount_minor IS NOT NULL))
            AND (max_amount_minor IS NULL OR max_amount_minor >= amount_minor))
        )
      )
    `);

    await queryRunner.query(`
      CREATE TABLE service_project_updates (
        id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id uuid        NOT NULL REFERENCES service_projects (id) ON DELETE CASCADE,
        body       text        NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_project_updates_body_check CHECK (length(body) BETWEEN 1 AND 2000)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX service_project_updates_project_idx ON service_project_updates (project_id, created_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE service_appointments (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid        NOT NULL,
        user_id     uuid,
        lead_id     uuid        REFERENCES service_leads (id) ON DELETE SET NULL,
        starts_at   timestamptz NOT NULL,
        ends_at     timestamptz NOT NULL,
        status      text        NOT NULL DEFAULT 'requested',
        note        text,
        decided_by  uuid,
        decided_at  timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT service_appointments_status_check CHECK (status IN (${list(APPOINTMENT_STATUSES)})),
        CONSTRAINT service_appointments_window_check CHECK (starts_at < ends_at),
        CONSTRAINT service_appointments_note_check CHECK (note IS NULL OR length(note) <= 500)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX service_appointments_holding_idx ON service_appointments (business_id, starts_at)
         WHERE status IN ('requested', 'confirmed')`,
    );
    await queryRunner.query(
      `CREATE INDEX service_appointments_business_idx ON service_appointments (business_id, starts_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX service_appointments_user_idx ON service_appointments (user_id, starts_at DESC)
         WHERE user_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE service_appointments`);
    await queryRunner.query(`DROP TABLE service_project_updates`);
    await queryRunner.query(`DROP TABLE service_quotes`);
    await queryRunner.query(`DROP TABLE service_leads`);
    await queryRunner.query(`DROP TABLE service_projects`);
    await queryRunner.query(`DROP TABLE service_settings`);
    await queryRunner.query(`DROP TABLE service_questionnaires`);
  }
}
