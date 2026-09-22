/**
 * `REV-3` · P85d — the guest experience survey (ADR-102; feature map §16 row 8).
 *
 * Two tables, and the second is only there because the first one's prose is
 * expensive to write.
 *
 * ## 1. `guest_surveys` — one survey per completed visit
 *
 * `reservation_id` is **UNIQUE**, which is what makes "send the survey for this
 * visit" idempotent without a lock: the delayed job inserts and a redelivery
 * conflicts. It is `ON DELETE CASCADE` because a survey about a booking that no
 * longer exists is a row pointing at nothing — the same decision
 * `review_of_the_day` made about its review one prompt ago.
 *
 * `token_hash` is the whole credential, stored the ADR-054 way (256 bits from
 * the CSPRNG, only the SHA-256 kept) and UNIQUE, so a guess is a miss rather
 * than a collision. There is **no `user_id` foreign key** and no contact column:
 * the guest is reached through the reservation's own sealed phone and address,
 * so this table never holds a second copy of somebody's number.
 *
 * `template` freezes the survey **as it was asked**. An administrator editing
 * `survey.template` afterwards must not change what a sent survey asked, or the
 * dashboard would tally answers under questions nobody saw (P67's rule).
 *
 * The CHECKs say three things the code would otherwise have to remember:
 *
 * - a row is `answered` exactly when `answered_at` is set — an equivalence
 *   rather than an implication (P82b) because the transition table makes
 *   `answered` terminal, so an answered survey can never later expire;
 * - **a row that has not been answered carries no answers.** Ratings, a score,
 *   a comment and a sentiment on a `sent` row would be a survey claiming
 *   somebody said something they have not;
 * - a `sentiment_score` needs a `sentiment` (the implication P85c wrote), and
 *   a `sentiment` needs a comment to have been about.
 *
 * The sentiment vocabulary is a CHECK **of its own**, in the plain
 * `col IN (${list(CATALOGUE)})` form rather than folded into the comment rule:
 * `test/quality/check-catalogues.test.ts` finds a drifting catalogue only in
 * that shape, and a nullable column needs no `IS NULL` branch anyway
 * (`NULL IN (…)` is NULL, which a CHECK accepts). Two rules, two constraints,
 * and the one that is a vocabulary is the one that is watched.
 *
 * ## 2. `guest_survey_summaries` — one written paragraph per venue
 *
 * A model's prose about a venue's recent comments, one row per business, keyed
 * by `business_id` so a refresh is an upsert and no reader ever sees two builds
 * at once. `summary` is **nullable and that is the shipped state**: both prompt
 * keys point at prompts nobody has written, so until somebody does, the
 * dashboard's figures are arithmetic and its paragraph is absent.
 *
 * `computed_at` is on the row rather than inferred, because the read **drops a
 * summary older than `survey.summary_window_days`** — a paragraph about
 * comments that have since left the window is worse than no paragraph.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { GUEST_SURVEY_STATUSES, SENTIMENTS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateGuestSurveys1789007000000 implements MigrationInterface {
  name = 'CreateGuestSurveys1789007000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE guest_surveys (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id     uuid        NOT NULL,
        reservation_id  uuid        NOT NULL UNIQUE REFERENCES reservations (id) ON DELETE CASCADE,
        user_id         uuid,
        status          text        NOT NULL DEFAULT 'sent',
        token_hash      text        NOT NULL UNIQUE,
        template        jsonb       NOT NULL,
        sent_at         timestamptz NOT NULL DEFAULT now(),
        expires_at      timestamptz NOT NULL,
        answered_at     timestamptz,
        ratings         jsonb       NOT NULL DEFAULT '{}'::jsonb,
        nps             int,
        answers         jsonb       NOT NULL DEFAULT '[]'::jsonb,
        comment         text,
        sentiment       text,
        sentiment_score numeric(4,3),
        analysed_at     timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT guest_surveys_status_check
          CHECK (status IN (${list(GUEST_SURVEY_STATUSES)})),
        CONSTRAINT guest_surveys_answered_check
          CHECK ((status = 'answered') = (answered_at IS NOT NULL)),
        CONSTRAINT guest_surveys_unanswered_check
          CHECK (status = 'answered'
                 OR (ratings = '{}'::jsonb AND answers = '[]'::jsonb
                     AND nps IS NULL AND comment IS NULL AND sentiment IS NULL)),
        CONSTRAINT guest_surveys_nps_check CHECK (nps IS NULL OR (nps >= 0 AND nps <= 10)),
        CONSTRAINT guest_surveys_sentiment_check CHECK (sentiment IN (${list(SENTIMENTS)})),
        CONSTRAINT guest_surveys_sentiment_comment_check
          CHECK (sentiment IS NULL OR comment IS NOT NULL),
        CONSTRAINT guest_surveys_sentiment_score_check
          CHECK (sentiment_score IS NULL
                 OR (sentiment IS NOT NULL AND sentiment_score >= 0 AND sentiment_score <= 1)),
        CONSTRAINT guest_surveys_expiry_check CHECK (expires_at > sent_at)
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE guest_surveys IS
        'REV-3 · P85d: one guest experience survey per completed visit. The token is the only credential and only its SHA-256 is kept; the guest is reached through the reservation''s own sealed contact, never a copy here.'`,
    );
    // The dashboard's one query: this venue's surveys inside a window, newest
    // first. Partial on `answered` because every figure is over answers, and a
    // busy venue's `sent` rows outnumber them.
    await queryRunner.query(
      `CREATE INDEX guest_surveys_answered_idx ON guest_surveys (business_id, answered_at DESC)
         WHERE status = 'answered'`,
    );
    await queryRunner.query(
      `CREATE INDEX guest_surveys_business_idx ON guest_surveys (business_id, sent_at DESC)`,
    );
    // The expiry sweep: the live rows that are past their date, and nothing else.
    await queryRunner.query(
      `CREATE INDEX guest_surveys_expiring_idx ON guest_surveys (expires_at) WHERE status = 'sent'`,
    );
    await queryRunner.query(
      `CREATE INDEX guest_surveys_user_idx ON guest_surveys (user_id) WHERE user_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE guest_survey_summaries (
        business_id    uuid        PRIMARY KEY,
        window_days    int         NOT NULL,
        responses      int         NOT NULL,
        summary        text,
        prompt_key     text,
        prompt_version int,
        computed_at    timestamptz NOT NULL DEFAULT now(),
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT guest_survey_summaries_responses_check CHECK (responses >= 0),
        CONSTRAINT guest_survey_summaries_window_check CHECK (window_days >= 1),
        CONSTRAINT guest_survey_summaries_prompt_check
          CHECK ((summary IS NULL) OR (prompt_key IS NOT NULL AND prompt_version IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE guest_survey_summaries IS
        'REV-3 · P85d: the written summary of a venue''s recent survey comments. A null summary is the shipped state — survey.summary_prompt_key points at a prompt nobody has written. Replaced whole on every refresh; never appended to.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS guest_survey_summaries');
    await queryRunner.query('DROP TABLE IF EXISTS guest_surveys');
  }
}
