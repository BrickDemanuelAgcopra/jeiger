/**
 * `events`, `event_themes`, `event_participants`, `event_hosts` and
 * `event_type_rules` — P43 · TASK-043 (`EVT-1`, `EVT-2`, `EVT-3`, `EVT-5`,
 * `EVT-6`; PDD §5.2, §8.1).
 *
 * PDD §5.2 writes the three core tables in one line each, and every column it
 * names is here. What this migration adds, and why, is ADR-051; the invariants
 * that follow are the ones the database holds rather than a service.
 *
 * ## Two lifecycles, two columns
 *
 * `state` is PDD §8.1's negotiation machine (`Draft → Sent → PartiallyAccepted →
 * Confirmed | Cancelled | Expired`), which P45/P46 drive. `status` is P43's
 * publication lifecycle (`draft | published | cancelled | archived`). They are
 * separate because a group's RSVP event never negotiates anything, and a
 * cost-share event still has to be published, cancelled and archived. P43
 * creates every row at `state = 'Draft'` and never moves it.
 *
 * ## Nine properties this establishes
 *
 * 1. **A kind, a status, a state and a format are catalogue values**, each a
 *    CHECK written from `@jeiger/contracts` rather than by hand.
 * 2. **A Date Event has no group** (`EVT-2`). `CHECK (type <> 'date' OR group_id
 *    IS NULL)`.
 * 3. **A published event is complete.** Title, start, duration and time zone are
 *    nullable while an event is a draft — a draft is somebody's unfinished form —
 *    and required from the moment it is published or later.
 * 4. **A cancellation says when and why, together**, the pair rule
 *    `device_tokens.disabled_at` uses.
 * 5. **An archived event remembers what it was.** `archived_from_status` is set
 *    exactly while `status = 'archived'`, so *restore* has something to return
 *    to and nothing else can be restored.
 * 6. **A theme is a product at a position**, once per event and one per
 *    position.
 * 7. **A participant is reachable** — an account, an email or a phone — and
 *    **each contact is encrypted with its blind index beside it**, both present
 *    or both absent. The index is the same keyed HMAC `users.email_index` uses,
 *    which is what lets P46 recognise an invitee who already has an account.
 * 8. **The same person is on one event once**: partial unique indexes on the
 *    account, the email index and the phone index.
 * 9. **A host is an account; a speaker may be a name.**
 *
 * ## No foreign keys out of the module
 *
 * `organizer_user_id`, `group_id`, `venue_business_id`, `location_id`,
 * `category_id`, `cover_media_id`, `created_from_product_id` and the themes'
 * `product_id` all point at tables other modules own. The position
 * `event_drafts`, `groups` and `collections` take, for the reasons the
 * `CreateGroupTables` header gives. The three child tables do reference
 * `events`, with `ON DELETE CASCADE`: deleting a draft removes its themes, its
 * participants and its hosts, which is PDD §8.1's "delete ▶ (removed)".
 *
 * ## `event_drafts` gains one column
 *
 * `match_id`, reserved for P69's *Suggest a Date*. Nullable and unused until
 * then; the service refuses a non-null value.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  EVENT_FORMATS,
  EVENT_HOST_ROLES,
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATES,
  EVENT_STATUSES,
  EVENT_TYPES,
} from '@jeiger/contracts';

import { upsertEventTypeRules } from '../modules/event/seed/event-type-rule-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateEventTables1789002500000 implements MigrationInterface {
  name = 'CreateEventTables1789002500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE events (
        id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        type                     text        NOT NULL,
        status                   text        NOT NULL DEFAULT 'draft',
        state                    text        NOT NULL DEFAULT 'Draft',
        group_id                 uuid,
        organizer_user_id        uuid,

        title                    text,
        description              text,
        starts_at                timestamptz,
        duration_min             integer,
        timezone                 text,

        format                   text        NOT NULL DEFAULT 'in_person',
        online_url               text,
        is_paid                  boolean     NOT NULL DEFAULT false,

        venue_business_id        uuid,
        location_id              uuid,
        address                  text,
        directions               text,
        category_id              uuid,
        cover_media_id           uuid,

        currency                 text        NOT NULL,
        -- PDD §5.2's cost-share columns. P45's to fill; present so the row is
        -- the schema §5.2 writes rather than a subset P45 migrates.
        estimated_cost_minor     bigint,
        cost_scheme_id           uuid,
        invite_expires_at        timestamptz,
        max_rounds               integer,

        created_from_product_id  uuid,
        created_from_draft_id    uuid,

        published_at             timestamptz,
        cancelled_at             timestamptz,
        cancelled_by             uuid,
        cancel_reason            text,
        archived_from_status     text,

        created_by               uuid,
        created_at               timestamptz NOT NULL DEFAULT now(),
        updated_at               timestamptz NOT NULL DEFAULT now(),

        -- Property 1.
        CONSTRAINT events_type_check   CHECK (type IN (${list(EVENT_TYPES)})),
        CONSTRAINT events_status_check CHECK (status IN (${list(EVENT_STATUSES)})),
        CONSTRAINT events_state_check  CHECK (state IN (${list(EVENT_STATES)})),
        CONSTRAINT events_format_check CHECK (format IN (${list(EVENT_FORMATS)})),
        CONSTRAINT events_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT events_duration_check CHECK (duration_min IS NULL OR duration_min > 0),
        CONSTRAINT events_cost_check CHECK (estimated_cost_minor IS NULL OR estimated_cost_minor >= 0),
        -- Property 2.
        CONSTRAINT events_date_standalone_check CHECK (type <> 'date' OR group_id IS NULL),
        -- Property 3.
        CONSTRAINT events_published_complete_check CHECK (
          status = 'draft'
          OR (title IS NOT NULL AND starts_at IS NOT NULL AND duration_min IS NOT NULL
              AND timezone IS NOT NULL AND published_at IS NOT NULL)
        ),
        -- Property 4.
        CONSTRAINT events_cancel_pair_check CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL)),
        -- Property 5.
        CONSTRAINT events_archive_pair_check
          CHECK ((status = 'archived') = (archived_from_status IS NOT NULL)),
        CONSTRAINT events_archived_from_check
          CHECK (archived_from_status IS NULL OR archived_from_status IN ('published', 'cancelled'))
      )
    `);

    // "Events I organize", and the erasure sweep.
    await queryRunner.query(`CREATE INDEX events_organizer_idx ON events (organizer_user_id)`);
    // A group's upcoming events, soonest first.
    await queryRunner.query(`
      CREATE INDEX events_group_starts_idx ON events (group_id, starts_at) WHERE group_id IS NOT NULL
    `);
    // The indexer's and the calendar's read: live events by start.
    await queryRunner.query(`CREATE INDEX events_status_starts_idx ON events (status, starts_at)`);
    // `HOME-6`: events per product.
    await queryRunner.query(`
      CREATE INDEX events_from_product_idx ON events (created_from_product_id)
        WHERE created_from_product_id IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE event_themes (
        event_id    uuid    NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        product_id  uuid    NOT NULL,
        position    integer NOT NULL,
        PRIMARY KEY (event_id, product_id),
        CONSTRAINT event_themes_position_check CHECK (position >= 0)
      )
    `);
    // Property 6.
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_themes_position_unique ON event_themes (event_id, position)
    `);
    await queryRunner.query(`CREATE INDEX event_themes_product_idx ON event_themes (product_id)`);

    await queryRunner.query(`
      CREATE TABLE event_participants (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id           uuid        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        user_id            uuid,
        name               text        NOT NULL,
        email_encrypted    bytea,
        email_index        text,
        phone_encrypted    bytea,
        phone_index        text,
        share_pct          smallint,
        status             text        NOT NULL DEFAULT 'Invited',
        invite_token_hash  text,
        responded_at       timestamptz,
        created_by         uuid,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_participants_status_check
          CHECK (status IN (${list(EVENT_PARTICIPANT_STATUSES)})),
        -- Property 7.
        CONSTRAINT event_participants_reachable_check
          CHECK (user_id IS NOT NULL OR email_encrypted IS NOT NULL OR phone_encrypted IS NOT NULL),
        CONSTRAINT event_participants_email_pair_check
          CHECK ((email_encrypted IS NULL) = (email_index IS NULL)),
        CONSTRAINT event_participants_phone_pair_check
          CHECK ((phone_encrypted IS NULL) = (phone_index IS NULL)),
        CONSTRAINT event_participants_share_check
          CHECK (share_pct IS NULL OR share_pct BETWEEN 0 AND 100)
      )
    `);
    // Property 8.
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_participants_user_unique
        ON event_participants (event_id, user_id) WHERE user_id IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_participants_email_unique
        ON event_participants (event_id, email_index) WHERE email_index IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_participants_phone_unique
        ON event_participants (event_id, phone_index) WHERE phone_index IS NOT NULL
    `);
    // The attending calendar, and the erasure sweep.
    await queryRunner.query(`
      CREATE INDEX event_participants_user_idx ON event_participants (user_id) WHERE user_id IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE event_hosts (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id    uuid        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        user_id     uuid,
        name        text        NOT NULL,
        role        text        NOT NULL,
        position    integer     NOT NULL DEFAULT 0,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_hosts_role_check CHECK (role IN (${list(EVENT_HOST_ROLES)})),
        -- Property 9.
        CONSTRAINT event_hosts_host_account_check CHECK (role <> 'host' OR user_id IS NOT NULL)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_hosts_user_unique
        ON event_hosts (event_id, user_id, role) WHERE user_id IS NOT NULL
    `);
    // The hosting calendar.
    await queryRunner.query(`
      CREATE INDEX event_hosts_user_idx ON event_hosts (user_id) WHERE user_id IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE event_type_rules (
        type         text        PRIMARY KEY,
        feature_key  text        NOT NULL,
        flag_key     text,
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_type_rules_type_check CHECK (type IN (${list(EVENT_TYPES)}))
      )
    `);
    await upsertEventTypeRules(queryRunner);

    await queryRunner.query(`ALTER TABLE event_drafts ADD COLUMN match_id uuid`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE event_drafts DROP COLUMN IF EXISTS match_id`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_type_rules`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_hosts`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_participants`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_themes`);
    await queryRunner.query(`DROP TABLE IF EXISTS events`);
  }
}
