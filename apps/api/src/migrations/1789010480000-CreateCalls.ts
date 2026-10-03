/**
 * Voice and video calls — TASK-104a (`SOC-3`; feature map §19 "Voice & video
 * calls (no number exchange), country availability, limits, abuse reporting,
 * quality monitoring"; ADR-155, ADR-156).
 *
 * PDD §4 gives "calls signaling" to the **social** module and names no table;
 * ADR-155 records the shapes. Two tables: the call, and each party's own
 * measurement of it.
 *
 * ## Properties the database holds
 *
 * 1. **Every catalogue column is a CHECK written from the catalogue** — media,
 *    status, end reason and provider.
 * 2. **An ended call says why and when, and only an ended call does** — two
 *    equivalences, not one over a conjunction: `(ended) = (reason AND time)`
 *    let a ringing row carry a reason with no time, which the integration
 *    suite caught.
 * 3. **An answered call carries its answer and its cap**; a ringing one
 *    carries neither. A `busy` row is born ended and never answered.
 * 4. **A duration exists only for a call that was answered and has ended.**
 * 5. **Nobody calls themselves.** Erasure nulls a party's id, so the
 *    inequality is written to hold with either side forgotten.
 * 6. **One measurement per party per call**, each figure bounded the way
 *    `CallQualityBodySchema` bounds it.
 *
 * ## What is deliberately absent
 *
 * - **Anything the call carried.** Media and its signalling are the
 *   self-hosted Jitsi's (ADR-156); JEIGER keeps no recording, no transcript
 *   and no address, and SOC-3 names no recording (PRD §12 q1059).
 * - **A uniqueness rule for "one live call per person".** A person is either
 *   party, and no index spans two columns that way; the service holds both
 *   people's advisory locks across the check and the insert instead, and the
 *   integration suite races it.
 * - **Any foreign key to `conversations` or `users`** — `conversations` is
 *   this module's own table, but a call outlives a deleted thread for
 *   Trust & Safety, and `users` is identity's.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { CALL_END_REASONS, CALL_MEDIA, CALL_STATUSES, RTC_PROVIDERS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateCalls1789010480000 implements MigrationInterface {
  name = 'CreateCalls1789010480000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE calls (
        id                uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id   uuid        NOT NULL,
        caller_id         uuid        NULL,
        callee_id         uuid        NULL,
        media             text        NOT NULL,
        status            text        NOT NULL,
        end_reason        text        NULL,
        provider          text        NOT NULL,
        caller_country    char(2)     NULL,
        ring_expires_at   timestamptz NOT NULL,
        answered_at       timestamptz NULL,
        ends_by           timestamptz NULL,
        ended_at          timestamptz NULL,
        duration_seconds  int         NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT calls_media_check CHECK (media IN (${list(CALL_MEDIA)})),
        CONSTRAINT calls_status_check CHECK (status IN (${list(CALL_STATUSES)})),
        CONSTRAINT calls_end_reason_check CHECK (end_reason IN (${list(CALL_END_REASONS)})),
        CONSTRAINT calls_provider_check CHECK (provider IN (${list(RTC_PROVIDERS)})),
        CONSTRAINT calls_ended_check CHECK ((status = 'ended') = (end_reason IS NOT NULL)),
        CONSTRAINT calls_ended_at_check CHECK ((status = 'ended') = (ended_at IS NOT NULL)),
        CONSTRAINT calls_answered_check
          CHECK (status <> 'active' OR (answered_at IS NOT NULL AND ends_by IS NOT NULL)),
        CONSTRAINT calls_ringing_check
          CHECK (status <> 'ringing' OR (answered_at IS NULL AND ends_by IS NULL)),
        CONSTRAINT calls_busy_check CHECK (end_reason IS DISTINCT FROM 'busy' OR answered_at IS NULL),
        CONSTRAINT calls_duration_check
          CHECK (duration_seconds IS NULL
                 OR (duration_seconds >= 0 AND answered_at IS NOT NULL AND status = 'ended')),
        CONSTRAINT calls_self_check CHECK (caller_id IS DISTINCT FROM callee_id OR caller_id IS NULL)
      )
    `);
    // A person's history and the daily ceiling, both by start.
    await queryRunner.query(
      `CREATE INDEX calls_caller_idx ON calls (caller_id, created_at DESC) WHERE caller_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX calls_callee_idx ON calls (callee_id, created_at DESC) WHERE callee_id IS NOT NULL`,
    );
    // "Is either person already in a call?" — the busy check under the locks.
    await queryRunner.query(
      `CREATE INDEX calls_live_caller_idx ON calls (caller_id) WHERE status <> 'ended'`,
    );
    await queryRunner.query(
      `CREATE INDEX calls_live_callee_idx ON calls (callee_id) WHERE status <> 'ended'`,
    );
    await queryRunner.query(
      `CREATE INDEX calls_conversation_idx ON calls (conversation_id, created_at DESC)`,
    );
    // The Super Admin's window of figures.
    await queryRunner.query(`CREATE INDEX calls_created_idx ON calls (created_at DESC)`);

    await queryRunner.query(`
      CREATE TABLE call_quality_reports (
        call_id          uuid         NOT NULL REFERENCES calls (id) ON DELETE CASCADE,
        user_id          uuid         NOT NULL,
        rtt_ms           int          NULL,
        jitter_ms        int          NULL,
        packet_loss_pct  numeric(5,2) NULL,
        bitrate_kbps     int          NULL,
        setup_ms         int          NULL,
        relayed          boolean      NULL,
        reported_at      timestamptz  NOT NULL DEFAULT now(),
        PRIMARY KEY (call_id, user_id),
        CONSTRAINT call_quality_rtt_check CHECK (rtt_ms IS NULL OR rtt_ms BETWEEN 0 AND 60000),
        CONSTRAINT call_quality_jitter_check
          CHECK (jitter_ms IS NULL OR jitter_ms BETWEEN 0 AND 60000),
        CONSTRAINT call_quality_loss_check
          CHECK (packet_loss_pct IS NULL OR packet_loss_pct BETWEEN 0 AND 100),
        CONSTRAINT call_quality_bitrate_check
          CHECK (bitrate_kbps IS NULL OR bitrate_kbps BETWEEN 0 AND 100000),
        CONSTRAINT call_quality_setup_check
          CHECK (setup_ms IS NULL OR setup_ms BETWEEN 0 AND 120000)
      )
    `);
    // Erasure and export by person; the figures by window.
    await queryRunner.query(
      `CREATE INDEX call_quality_reports_user_idx ON call_quality_reports (user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX call_quality_reports_reported_idx ON call_quality_reports (reported_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS call_quality_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS calls`);
  }
}
