/**
 * The AI Receptionist / Host (P99a · `AIP-1`; ADR-133).
 *
 * **`receptionist_settings`** — one row per business that ever saved anything:
 * on/off, when the AI answers, its name, voice and languages, the business's
 * greetings, FAQ and lead questions, whether calls are recorded, and the
 * number it transfers to — sealed through `CONTACT_VAULT`, because it is often
 * somebody's own mobile. A business with no row reads the contracts' defaults.
 *
 * **`receptionist_numbers`** — the dedicated number a business was given at a
 * telephony provider. One live number per business and one business per live
 * number; a released number keeps its row (`released_at`), so an old call
 * still names the number it came in on.
 *
 * **`receptionist_calls`** — one call. Unique per provider call id, which is
 * what makes a redelivered webhook land once. The caller's number is sealed
 * with a blind index beside it (the spam check counts by index and the block
 * list stores only the index). `state` is the call-flow machine's position
 * between webhooks and `version` the optimistic check two webhooks for one
 * call race on. The words — `state`'s history, the message, lead answers,
 * transcript and summary — and the caller's number are erased after
 * `receptionist.retention.transcriptDays` (`redacted_at`); the recording is
 * deleted at the provider after `recordingDays` (`recording_deleted_at`). The
 * row stays, as a count.
 *
 * **`receptionist_blocked_callers`** — a business's block list, by blind
 * index only: blocking somebody must not become a list of their numbers.
 *
 * No foreign key to `businesses`: another module's table (P97a's rule).
 */

import {
  RECEPTIONIST_CALL_STATUSES,
  RECEPTIONIST_MODES,
  RECEPTIONIST_OUTCOMES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateReceptionist1789009200000 implements MigrationInterface {
  name = 'CreateReceptionist1789009200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE receptionist_settings (
        business_id              uuid        PRIMARY KEY,
        enabled                  boolean     NOT NULL DEFAULT false,
        mode                     text        NOT NULL DEFAULT 'always',
        agent_name               text        NOT NULL,
        voice                    text        NOT NULL,
        locale                   text        NOT NULL,
        languages                text[]      NOT NULL DEFAULT '{}',
        greetings                jsonb       NOT NULL DEFAULT '[]'::jsonb,
        faq                      jsonb       NOT NULL DEFAULT '[]'::jsonb,
        lead_questions           jsonb       NOT NULL DEFAULT '[]'::jsonb,
        transfer_phone_encrypted bytea,
        recording                boolean     NOT NULL DEFAULT false,
        appointment_url          text,
        updated_by               uuid,
        created_at               timestamptz NOT NULL DEFAULT now(),
        updated_at               timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT receptionist_settings_mode_check CHECK (mode IN (${list(RECEPTIONIST_MODES)}))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE receptionist_numbers (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id  uuid        NOT NULL,
        number       text        NOT NULL,
        provider     text        NOT NULL,
        provider_ref text        NOT NULL,
        created_by   uuid,
        created_at   timestamptz NOT NULL DEFAULT now(),
        released_at  timestamptz,
        CONSTRAINT receptionist_numbers_number_check CHECK (number ~ '^\\+[1-9][0-9]{1,14}$')
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX receptionist_numbers_live_number_idx ON receptionist_numbers (number)
         WHERE released_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX receptionist_numbers_live_business_idx ON receptionist_numbers (business_id)
         WHERE released_at IS NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE receptionist_calls (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id           uuid        NOT NULL,
        number_id             uuid        NOT NULL REFERENCES receptionist_numbers (id),
        provider              text        NOT NULL,
        provider_call_id      text        NOT NULL,
        caller_phone_encrypted bytea,
        caller_index          text,
        status                text        NOT NULL DEFAULT 'in_progress',
        outcome               text,
        language              text        NOT NULL,
        state                 jsonb,
        last_actions          jsonb       NOT NULL DEFAULT '[]'::jsonb,
        version               integer     NOT NULL DEFAULT 0,
        caller_name           text,
        message               text,
        lead                  jsonb       NOT NULL DEFAULT '[]'::jsonb,
        links                 text[]      NOT NULL DEFAULT '{}',
        skills                text[]      NOT NULL DEFAULT '{}',
        transferred           boolean     NOT NULL DEFAULT false,
        recording_ref         text,
        recording_deleted_at  timestamptz,
        transcript            text,
        summary               text,
        summarised_at         timestamptz,
        redacted_at           timestamptz,
        started_at            timestamptz NOT NULL DEFAULT now(),
        ended_at              timestamptz,
        duration_seconds      integer,
        CONSTRAINT receptionist_calls_provider_call_key UNIQUE (provider, provider_call_id),
        CONSTRAINT receptionist_calls_status_check CHECK (status IN (${list(RECEPTIONIST_CALL_STATUSES)})),
        CONSTRAINT receptionist_calls_outcome_check CHECK (outcome IN (${list(RECEPTIONIST_OUTCOMES)})),
        CONSTRAINT receptionist_calls_duration_check CHECK (duration_seconds IS NULL OR duration_seconds >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX receptionist_calls_business_idx ON receptionist_calls (business_id, started_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX receptionist_calls_caller_idx ON receptionist_calls (business_id, caller_index, started_at)
         WHERE caller_index IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX receptionist_calls_recording_retention_idx ON receptionist_calls (started_at)
         WHERE recording_ref IS NOT NULL AND recording_deleted_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX receptionist_calls_word_retention_idx ON receptionist_calls (started_at)
         WHERE redacted_at IS NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE receptionist_blocked_callers (
        business_id  uuid        NOT NULL,
        caller_index text        NOT NULL,
        blocked_by   uuid,
        created_at   timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (business_id, caller_index)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE receptionist_blocked_callers');
    await queryRunner.query('DROP TABLE receptionist_calls');
    await queryRunner.query('DROP TABLE receptionist_numbers');
    await queryRunner.query('DROP TABLE receptionist_settings');
  }
}
