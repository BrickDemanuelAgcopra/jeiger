/**
 * `cost_share_schemes`, `event_cost_shares` and `event_state_transitions` —
 * P45 · TASK-045 (`CS-1`, `CS-2`, `CS-3`, `CS-7`, `EVT-7`; PDD §5.2, §8.1–8.3).
 *
 * The negotiation columns PDD §5.2 puts on `events` (`state`, `cost_scheme_id`,
 * `estimated_cost_minor`, `invite_expires_at`, `max_rounds`) and on
 * `event_participants` (`share_pct`, `status`) already exist from P43; the event
 * module stores them through `EVENT_NEGOTIATION` (ADR-053). What cost-share
 * keeps for itself is here.
 *
 * ## Six properties this establishes
 *
 * 1. **A scheme is a catalogued code on a kind that negotiates**, once per kind,
 *    and **a two-person scheme exists only on a Date Event** (CS-2).
 * 2. **A scheme's regions are country codes**, and the empty list means
 *    everywhere. Its capability is a feature key, never a plan (ADR-053 §2).
 * 3. **The computed cost and the organizer's override are two columns**, side by
 *    side (PDD §8.3, ADR-009 q4), both minor units, never negative.
 * 4. **The organizer's share is a percentage or nothing** — nothing exactly while
 *    the scheme defers apportionment to the game (`RPS_CHALLENGE`).
 * 5. **The transition log is append-only**, by trigger on UPDATE, DELETE and
 *    TRUNCATE — the `admin_audit` arrangement — and every row is a legal move
 *    between catalogued states.
 * 6. **The log holds no account id.** `actor_kind` says organizer, participant
 *    or system; which person that was is derivable from the event while the
 *    event exists, and a row nobody may delete must not be a row an erasure
 *    would need to.
 *
 * ## No foreign keys out of the module
 *
 * `event_id` and `participant_id` point at the event module's tables, the
 * position `venue_bookings` takes (ADR-052).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  COST_SHARE_EVENT_TYPES,
  COST_SHARE_SCHEMES,
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATE_TRIGGERS,
  EVENT_STATES,
  PARTICIPANT_TRIGGERS,
  TRANSITION_ACTOR_KINDS,
  TWO_PARTY_SCHEMES,
} from '@jeiger/contracts';

import { insertCostShareSchemeDefaults } from '../modules/costshare/schemes/scheme-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateCostShareTables1789002700000 implements MigrationInterface {
  name = 'CreateCostShareTables1789002700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE cost_share_schemes (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_type       text        NOT NULL,
        code             text        NOT NULL,
        label            text        NOT NULL,
        position         integer     NOT NULL DEFAULT 0,
        enabled          boolean     NOT NULL DEFAULT true,
        enabled_regions  text[]      NOT NULL DEFAULT '{}',
        feature_key      text,
        config_json      jsonb       NOT NULL DEFAULT '{}'::jsonb,
        updated_by       uuid,
        updated_at       timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT cost_share_schemes_type_check
          CHECK (event_type IN (${list(COST_SHARE_EVENT_TYPES)})),
        CONSTRAINT cost_share_schemes_code_check CHECK (code IN (${list(COST_SHARE_SCHEMES)})),
        CONSTRAINT cost_share_schemes_two_party_check
          CHECK (code NOT IN (${list(TWO_PARTY_SCHEMES)}) OR event_type = 'date'),
        CONSTRAINT cost_share_schemes_unique UNIQUE (event_type, code),
        CONSTRAINT cost_share_schemes_position_check CHECK (position >= 0),
        CONSTRAINT cost_share_schemes_label_check CHECK (length(btrim(label)) > 0),
        -- Property 2.
        CONSTRAINT cost_share_schemes_regions_check
          CHECK (array_to_string(enabled_regions, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$')
      )
    `);
    await insertCostShareSchemeDefaults(queryRunner);

    await queryRunner.query(`
      CREATE TABLE event_cost_shares (
        event_id              uuid        PRIMARY KEY,
        scheme_id             uuid        NOT NULL REFERENCES cost_share_schemes(id),
        scheme_code           text        NOT NULL,
        organizer_share_pct   smallint,
        -- \`CUSTOM\`'s inputs, by party, re-validated whenever the list changes.
        custom_shares_json    jsonb,
        computed_cost_minor   bigint      NOT NULL,
        override_cost_minor   bigint,
        currency              text        NOT NULL,
        breakdown_json        jsonb       NOT NULL DEFAULT '[]'::jsonb,
        computed_at           timestamptz NOT NULL DEFAULT now(),
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_cost_shares_code_check CHECK (scheme_code IN (${list(COST_SHARE_SCHEMES)})),
        -- Property 3.
        CONSTRAINT event_cost_shares_computed_check CHECK (computed_cost_minor >= 0),
        CONSTRAINT event_cost_shares_override_check
          CHECK (override_cost_minor IS NULL OR override_cost_minor >= 0),
        CONSTRAINT event_cost_shares_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        -- Property 4.
        CONSTRAINT event_cost_shares_organizer_pct_check
          CHECK (organizer_share_pct IS NULL OR organizer_share_pct BETWEEN 0 AND 100),
        CONSTRAINT event_cost_shares_deferred_check
          CHECK ((scheme_code = 'RPS_CHALLENGE') = (organizer_share_pct IS NULL)),
        CONSTRAINT event_cost_shares_rps_no_override_check
          CHECK (scheme_code <> 'RPS_CHALLENGE' OR override_cost_minor IS NULL),
        CONSTRAINT event_cost_shares_custom_inputs_check
          CHECK ((scheme_code = 'CUSTOM') = (custom_shares_json IS NOT NULL))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE event_state_transitions (
        id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        event_id        uuid        NOT NULL,
        subject         text        NOT NULL,
        participant_id  uuid,
        from_state      text        NOT NULL,
        to_state        text        NOT NULL,
        trigger         text        NOT NULL,
        actor_kind      text        NOT NULL,
        at              timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_state_transitions_subject_check
          CHECK ((subject = 'event' AND participant_id IS NULL)
              OR (subject = 'participant' AND participant_id IS NOT NULL)),
        -- Property 5: catalogued states and triggers for each subject.
        CONSTRAINT event_state_transitions_event_values_check CHECK (
          subject <> 'event'
          OR (from_state IN (${list(EVENT_STATES)}) AND to_state IN (${list(EVENT_STATES)})
              AND trigger IN (${list(EVENT_STATE_TRIGGERS)}))
        ),
        CONSTRAINT event_state_transitions_participant_values_check CHECK (
          subject <> 'participant'
          OR (from_state IN (${list(EVENT_PARTICIPANT_STATUSES)})
              AND to_state IN (${list(EVENT_PARTICIPANT_STATUSES)})
              AND trigger IN (${list(PARTICIPANT_TRIGGERS)}))
        ),
        CONSTRAINT event_state_transitions_moved_check CHECK (from_state <> to_state),
        -- Property 6.
        CONSTRAINT event_state_transitions_actor_check
          CHECK (actor_kind IN (${list(TRANSITION_ACTOR_KINDS)}))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX event_state_transitions_event_idx ON event_state_transitions (event_id, id)
    `);

    await queryRunner.query(`
      CREATE FUNCTION event_state_transitions_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'event_state_transitions is append-only; % is not permitted', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER event_state_transitions_no_mutation
        BEFORE UPDATE OR DELETE ON event_state_transitions
        FOR EACH ROW EXECUTE FUNCTION event_state_transitions_append_only()
    `);
    // Statement-level, because TRUNCATE never fires a row-level trigger.
    await queryRunner.query(`
      CREATE TRIGGER event_state_transitions_no_truncate
        BEFORE TRUNCATE ON event_state_transitions
        FOR EACH STATEMENT EXECUTE FUNCTION event_state_transitions_append_only()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_state_transitions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS event_state_transitions_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_cost_shares`);
    await queryRunner.query(`DROP TABLE IF EXISTS cost_share_schemes`);
  }
}
