/**
 * Dates powered by Bee — P105b · TASK-105b (`DATE-7`; feature map §15; ADR-161).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `bee_questions` | one question of Bee's questionnaire, curated at `/admin/dating/bee/questions` |
 * | `bee_answers` | one person's answer to one question |
 * | `bee_proposals` | one pair Bee proposed to each other, and each side's answer |
 * | `bee_proposal_runs` | that Bee drew one person's proposals for one UTC day |
 *
 * plus `'bee'` in `matches.origin`.
 *
 * ## What the database holds
 *
 * 1. **A question's life is its timestamps.** `(state = 'draft') = (published_at
 *    IS NULL)` and `(state = 'retired') = (retired_at IS NOT NULL)`: a live
 *    question says when it went live, and nothing can claim to be retired
 *    without saying when. Kinds and states are the contracts catalogues, in
 *    the watched `${list(X)}` form.
 * 2. **An answer names a question that exists** (`REFERENCES bee_questions`,
 *    both tables this module's), so only a draft — which nobody can answer —
 *    can ever be deleted.
 * 3. **A pair is proposed once, ever.** `UNIQUE (user_a, user_b)` with
 *    `user_a < user_b`, the `matches` order: a declined or expired proposal is
 *    not drawn again tomorrow.
 * 4. **The status is the two answers.** `matched` ⇔ both accepted ⇔ a match id;
 *    `declined` ⇔ either declined. One equivalence per column (P104a: a CHECK
 *    over a conjunction let a live row carry a reason). `expired` is never
 *    stored — it is an open row past `expires_at`.
 * 5. **Whose draw it was** (`proposed_for`) is one of the pair, so the
 *    per-day count of what Bee proposed to somebody is a fact of the row.
 * 6. **A reason is a sentence or nothing**: 1–280 characters, never blank.
 *
 * ## No foreign keys across modules
 *
 * `user_a`, `user_b`, `proposed_for` and `bee_answers.user_id` name accounts,
 * and `match_id` a match — the P43 position. The module's data-rights
 * contributor removes an erased account's answers, proposals and runs.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BEE_DECISIONS,
  BEE_QUESTION_KINDS,
  BEE_QUESTION_STATES,
  BEE_RANKERS,
  BEE_STORED_PROPOSAL_STATUSES,
  MATCH_ORIGINS,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** What `matches_origin_check` held before this migration — `down` restores it. */
const PRE_P105B_MATCH_ORIGINS = ['mutual_like', 'event_qr'] as const;

export class BeePilot1789010600000 implements MigrationInterface {
  name = 'BeePilot1789010600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE bee_questions (
        key           text        PRIMARY KEY,
        kind          text        NOT NULL,
        prompt_json   jsonb       NOT NULL,
        options_json  jsonb       NOT NULL DEFAULT '[]'::jsonb,
        required      boolean     NOT NULL,
        position      integer     NOT NULL,
        state         text        NOT NULL DEFAULT 'draft',
        published_at  timestamptz,
        retired_at    timestamptz,
        created_by    uuid,
        updated_by    uuid,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT bee_questions_key_check CHECK (key ~ '^[a-z][a-z0-9_]{1,62}$'),
        CONSTRAINT bee_questions_kind_check CHECK (kind IN (${list(BEE_QUESTION_KINDS)})),
        CONSTRAINT bee_questions_state_check CHECK (state IN (${list(BEE_QUESTION_STATES)})),
        CONSTRAINT bee_questions_position_check CHECK (position BETWEEN 0 AND 500),
        CONSTRAINT bee_questions_options_check CHECK (jsonb_typeof(options_json) = 'array'),
        CONSTRAINT bee_questions_published_check
          CHECK ((state = 'draft') = (published_at IS NULL)),
        CONSTRAINT bee_questions_retired_check
          CHECK ((state = 'retired') = (retired_at IS NOT NULL))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE bee_answers (
        user_id       uuid        NOT NULL,
        question_key  text        NOT NULL REFERENCES bee_questions (key),
        value_json    jsonb       NOT NULL,
        answered_at   timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, question_key)
      )
    `);
    // "How many people answered" for the console, and an answer's question for its owner.
    await queryRunner.query(`CREATE INDEX bee_answers_question_idx ON bee_answers (question_key)`);

    await queryRunner.query(`
      CREATE TABLE bee_proposals (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_a        uuid        NOT NULL,
        user_b        uuid        NOT NULL,
        proposed_for  uuid        NOT NULL,
        day           date        NOT NULL,
        decision_a    text        NOT NULL DEFAULT 'pending',
        decision_b    text        NOT NULL DEFAULT 'pending',
        status        text        NOT NULL DEFAULT 'open',
        ranked_by     text        NOT NULL,
        reason        text,
        match_id      uuid,
        expires_at    timestamptz NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT bee_proposals_pair_key UNIQUE (user_a, user_b),
        CONSTRAINT bee_proposals_order_check CHECK (user_a < user_b),
        CONSTRAINT bee_proposals_for_check CHECK (proposed_for IN (user_a, user_b)),
        CONSTRAINT bee_proposals_decision_a_check CHECK (decision_a IN (${list(BEE_DECISIONS)})),
        CONSTRAINT bee_proposals_decision_b_check CHECK (decision_b IN (${list(BEE_DECISIONS)})),
        CONSTRAINT bee_proposals_status_check
          CHECK (status IN (${list(BEE_STORED_PROPOSAL_STATUSES)})),
        CONSTRAINT bee_proposals_ranked_by_check CHECK (ranked_by IN (${list(BEE_RANKERS)})),
        CONSTRAINT bee_proposals_reason_check
          CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 1 AND 280),
        CONSTRAINT bee_proposals_matched_check
          CHECK ((status = 'matched') = (decision_a = 'accepted' AND decision_b = 'accepted')),
        CONSTRAINT bee_proposals_match_id_check
          CHECK ((status = 'matched') = (match_id IS NOT NULL)),
        CONSTRAINT bee_proposals_declined_check
          CHECK ((status = 'declined') = (decision_a = 'declined' OR decision_b = 'declined'))
      )
    `);
    // A person's proposals from either side (user_a leads the pair key already).
    await queryRunner.query(`CREATE INDEX bee_proposals_user_b_idx ON bee_proposals (user_b)`);
    // "How many did Bee propose to people today" — the load bound on a candidate.
    await queryRunner.query(`CREATE INDEX bee_proposals_day_idx ON bee_proposals (day)`);

    await queryRunner.query(`
      CREATE TABLE bee_proposal_runs (
        user_id    uuid        NOT NULL,
        day        date        NOT NULL,
        drawn_at   timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, day)
      )
    `);

    await queryRunner.query(`ALTER TABLE matches DROP CONSTRAINT IF EXISTS matches_origin_check`);
    await queryRunner.query(`
      ALTER TABLE matches
        ADD CONSTRAINT matches_origin_check CHECK (origin IN (${list(MATCH_ORIGINS)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Refuses while a `bee` match exists, which is right: dropping the value
    // would leave a row the restored CHECK says cannot be.
    await queryRunner.query(`ALTER TABLE matches DROP CONSTRAINT IF EXISTS matches_origin_check`);
    await queryRunner.query(
      `ALTER TABLE matches ADD CONSTRAINT matches_origin_check ` +
        `CHECK (origin IN (${list(PRE_P105B_MATCH_ORIGINS)}))`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS bee_proposal_runs`);
    await queryRunner.query(`DROP TABLE IF EXISTS bee_proposals`);
    await queryRunner.query(`DROP TABLE IF EXISTS bee_answers`);
    await queryRunner.query(`DROP TABLE IF EXISTS bee_questions`);
  }
}
