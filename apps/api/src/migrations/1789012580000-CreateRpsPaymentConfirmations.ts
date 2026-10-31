/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338; PDD §9.1, §9.2): the loser
 * confirms before anybody pays.
 *
 * One row per question asked after a game: the result asks the loser, a split
 * asks the winner, the outage fallback asks both. The invariants, each
 * something the database holds:
 *
 *  1. `kind` and `answer` come from the catalogues (`${list(X)}` CHECKs,
 *     which `check-catalogues.test.ts` watches).
 *  2. An answer has a time and an open question has none.
 *  3. The loser's share asked about is 50–100 (`RPS_MIN_LOSER_PERCENT`).
 *  4. A result or a split names its loser; the fallback has none.
 *  5. At most one open question per (event, person) — a partial unique index,
 *     so a redelivered result job cannot ask twice.
 *
 * `event_id` cascades with its event. `user_id` and `loser_user_id` name
 * `users` without a foreign key, as the other account-owned tables do; erasure
 * deletes the rows (`CostShareDataRightsContributor`).
 *
 * Purely additive, so v0.7.11 runs against it unchanged: it never reads the
 * table, and nothing it does fires `rps_resolved` for a result that waits on
 * one of these rows.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  RPS_MIN_LOSER_PERCENT,
  RPS_PAYMENT_ANSWERS,
  RPS_PAYMENT_QUESTION_KINDS,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateRpsPaymentConfirmations1789012580000 implements MigrationInterface {
  name = 'CreateRpsPaymentConfirmations1789012580000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE rps_payment_confirmations (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id      uuid        NOT NULL REFERENCES events (id) ON DELETE CASCADE,
        user_id       uuid        NOT NULL,
        kind          text        NOT NULL,
        loser_user_id uuid        NULL,
        loser_pct     smallint    NOT NULL,
        answer        text        NULL,
        asked_at      timestamptz NOT NULL DEFAULT now(),
        answered_at   timestamptz NULL,
        CONSTRAINT rps_payment_confirmations_kind_check
          CHECK (kind IN (${list(RPS_PAYMENT_QUESTION_KINDS)})),
        CONSTRAINT rps_payment_confirmations_answer_check
          CHECK (answer IN (${list(RPS_PAYMENT_ANSWERS)})),
        CONSTRAINT rps_payment_confirmations_answered_check
          CHECK ((answer IS NULL) = (answered_at IS NULL)),
        CONSTRAINT rps_payment_confirmations_pct_check
          CHECK (loser_pct BETWEEN ${String(RPS_MIN_LOSER_PERCENT)} AND 100),
        CONSTRAINT rps_payment_confirmations_loser_check
          CHECK ((kind = 'fallback') = (loser_user_id IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX rps_payment_confirmations_open_key
         ON rps_payment_confirmations (event_id, user_id) WHERE answer IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX rps_payment_confirmations_event_idx
         ON rps_payment_confirmations (event_id, asked_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS rps_payment_confirmations`);
  }
}
