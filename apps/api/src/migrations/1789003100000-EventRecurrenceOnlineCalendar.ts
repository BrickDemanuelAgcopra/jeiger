/**
 * Repeating events, online details, saved events, the personal calendar feed and
 * the Zoom / Google Calendar connections — P49 · TASK-049 (`EVT-8`, `EVT-9`; PDD
 * §4 `event` "recurrence, calendar"; ADR-057).
 *
 * ## Tables
 *
 * | table | what one row is |
 * |---|---|
 * | `event_series` | a recurrence rule, its zone, first start and cap |
 * | `saved_events` | one person saved one event |
 * | `calendar_feed_tokens` | one person's `.ics` subscription token, hashed |
 * | `event_integration_connections` | one person's Zoom or Google Calendar connection, tokens encrypted |
 * | `calendar_sync_items` | one event JEIGER has put into one person's Google Calendar |
 *
 * `events` gains the occurrence columns (`series_id`, `occurrence_starts_at`,
 * `series_detached`) and the online columns (`online_password`,
 * `online_instructions`, `online_provider`, `online_link_hidden`,
 * `online_meeting_id`, `online_meeting_owner_id`).
 *
 * ## Eight properties the database holds
 *
 * 1. **A series status is a catalogue value**, and a cancelled series says when.
 * 2. **An occurrence knows the instant the rule generated it for**, together with
 *    its series or not at all — and **a series has each instant once**, the
 *    unique index that makes the materialiser idempotent: two runs racing over the
 *    same window insert one row per date.
 * 3. **A created meeting has an owner**: the account whose Zoom connection made it
 *    is the one whose token can change or delete it.
 * 4. **One save per person per event**, removed with the event.
 * 5. **A feed token is stored as its SHA-256 only**, one per person, and unique.
 * 6. **A connection's tokens are ciphertext** (`CREDENTIAL_VAULT`), one connection
 *    per person per provider, and the provider and status are catalogue values.
 * 7. **A synced event is recorded once per person per provider.**
 * 8. **The online password and instructions belong to an event that is online or
 *    hybrid** — enforced by the service rather than a CHECK, because P43's
 *    published in-person rows may already carry an `online_url` and a CHECK
 *    would fail the migration on them.
 *
 * ## No foreign keys out of the module
 *
 * `user_id`, `organizer_user_id` and `online_meeting_owner_id` name accounts
 * `modules/identity` owns (the P43 position). `saved_events.event_id` and
 * `events.series_id` stay inside the module and do reference their parents.
 * `calendar_sync_items.event_id` deliberately does not: a synced event that is
 * later deleted must still be found so its copy in Google Calendar can be removed.
 *
 * ## Templates
 *
 * `events.saved_event_updated` gains its copy through `fillTemplatePlaceholders`,
 * touching the row only while it is the seeder's untouched placeholder.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  EVENT_INTEGRATION_PROVIDERS,
  EVENT_SERIES_STATUSES,
  INTEGRATION_CONNECTION_STATUSES,
} from '@jeiger/contracts';

import { fillTemplatePlaceholders } from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const P49_TEMPLATE_KEYS = ['events.saved_event_updated'] as const;

export class EventRecurrenceOnlineCalendar1789003100000 implements MigrationInterface {
  name = 'EventRecurrenceOnlineCalendar1789003100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE event_series (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organizer_user_id     uuid        NULL,
        rrule                 text        NOT NULL,
        timezone              text        NOT NULL,
        first_starts_at       timestamptz NOT NULL,
        max_occurrences       int         NOT NULL,
        status                text        NOT NULL DEFAULT 'draft',
        materialised_through  timestamptz NULL,
        cancelled_at          timestamptz NULL,
        cancelled_by          uuid        NULL,
        cancel_reason         text        NULL,
        created_by            uuid        NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_series_status_check CHECK (status IN (${list(EVENT_SERIES_STATUSES)})),
        CONSTRAINT event_series_cancel_check
          CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
        CONSTRAINT event_series_max_check CHECK (max_occurrences >= 1)
      )
    `);
    // The materialiser's scan: active series whose window is behind.
    await queryRunner.query(`
      CREATE INDEX event_series_active_idx ON event_series (materialised_through)
        WHERE status = 'active'
    `);
    await queryRunner.query(
      `CREATE INDEX event_series_organizer_idx ON event_series (organizer_user_id)`,
    );

    await queryRunner.query(`
      ALTER TABLE events
        ADD COLUMN series_id                uuid        NULL REFERENCES event_series(id),
        ADD COLUMN occurrence_starts_at     timestamptz NULL,
        ADD COLUMN series_detached          boolean     NOT NULL DEFAULT false,
        ADD COLUMN online_password          text        NULL,
        ADD COLUMN online_instructions      text        NULL,
        ADD COLUMN online_provider          text        NULL,
        ADD COLUMN online_link_hidden       boolean     NOT NULL DEFAULT true,
        ADD COLUMN online_meeting_id        text        NULL,
        ADD COLUMN online_meeting_owner_id  uuid        NULL,
        -- Property 2.
        ADD CONSTRAINT events_series_pair_check
          CHECK ((series_id IS NULL) = (occurrence_starts_at IS NULL)),
        ADD CONSTRAINT events_series_detached_check
          CHECK (series_id IS NOT NULL OR series_detached = false),
        -- Property 3.
        ADD CONSTRAINT events_online_meeting_pair_check
          CHECK (online_meeting_id IS NULL OR online_meeting_owner_id IS NOT NULL)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX events_series_occurrence_unique
        ON events (series_id, occurrence_starts_at) WHERE series_id IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX events_meeting_owner_idx ON events (online_meeting_owner_id)
        WHERE online_meeting_owner_id IS NOT NULL
    `);

    // Property 4.
    await queryRunner.query(`
      CREATE TABLE saved_events (
        user_id     uuid        NOT NULL,
        event_id    uuid        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, event_id)
      )
    `);
    await queryRunner.query(`CREATE INDEX saved_events_event_idx ON saved_events (event_id)`);

    // Property 5.
    await queryRunner.query(`
      CREATE TABLE calendar_feed_tokens (
        user_id       uuid        PRIMARY KEY,
        token_hash    text        NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),
        last_used_at  timestamptz NULL,
        CONSTRAINT calendar_feed_tokens_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX calendar_feed_tokens_hash_unique ON calendar_feed_tokens (token_hash)`,
    );

    // Property 6.
    await queryRunner.query(`
      CREATE TABLE event_integration_connections (
        id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id                   uuid        NOT NULL,
        provider                  text        NOT NULL,
        status                    text        NOT NULL DEFAULT 'active',
        access_token_encrypted    bytea       NOT NULL,
        refresh_token_encrypted   bytea       NULL,
        access_expires_at         timestamptz NULL,
        scopes                    text[]      NOT NULL DEFAULT '{}',
        last_error                text        NULL,
        created_at                timestamptz NOT NULL DEFAULT now(),
        updated_at                timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_integration_connections_provider_check
          CHECK (provider IN (${list(EVENT_INTEGRATION_PROVIDERS)})),
        CONSTRAINT event_integration_connections_status_check
          CHECK (status IN (${list(INTEGRATION_CONNECTION_STATUSES)}))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_integration_connections_user_provider_unique
        ON event_integration_connections (user_id, provider)
    `);
    // The nightly reconciliation's scan.
    await queryRunner.query(`
      CREATE INDEX event_integration_connections_provider_idx
        ON event_integration_connections (provider) WHERE status = 'active'
    `);

    // Property 7.
    await queryRunner.query(`
      CREATE TABLE calendar_sync_items (
        user_id            uuid        NOT NULL,
        provider           text        NOT NULL,
        event_id           uuid        NOT NULL,
        external_event_id  text        NOT NULL,
        content_hash       text        NOT NULL,
        synced_at          timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, provider, event_id),
        CONSTRAINT calendar_sync_items_provider_check
          CHECK (provider IN (${list(EVENT_INTEGRATION_PROVIDERS)}))
      )
    `);
    // "Whose calendars hold this event?" — what an edit or cancellation re-syncs.
    await queryRunner.query(
      `CREATE INDEX calendar_sync_items_event_idx ON calendar_sync_items (event_id)`,
    );

    await fillTemplatePlaceholders(queryRunner, P49_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The copy stays, for the reason `CreateRsvpTables` gives.
    await queryRunner.query(`DROP TABLE IF EXISTS calendar_sync_items`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_integration_connections`);
    await queryRunner.query(`DROP TABLE IF EXISTS calendar_feed_tokens`);
    await queryRunner.query(`DROP TABLE IF EXISTS saved_events`);
    await queryRunner.query(`DROP INDEX IF EXISTS events_meeting_owner_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS events_series_occurrence_unique`);
    await queryRunner.query(`
      ALTER TABLE events
        DROP CONSTRAINT IF EXISTS events_online_meeting_pair_check,
        DROP CONSTRAINT IF EXISTS events_series_detached_check,
        DROP CONSTRAINT IF EXISTS events_series_pair_check,
        DROP COLUMN IF EXISTS online_meeting_owner_id,
        DROP COLUMN IF EXISTS online_meeting_id,
        DROP COLUMN IF EXISTS online_link_hidden,
        DROP COLUMN IF EXISTS online_provider,
        DROP COLUMN IF EXISTS online_instructions,
        DROP COLUMN IF EXISTS online_password,
        DROP COLUMN IF EXISTS series_detached,
        DROP COLUMN IF EXISTS occurrence_starts_at,
        DROP COLUMN IF EXISTS series_id
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS event_series`);
  }
}
