/**
 * Business Q&A — P83a · TASK-083a (`QA-1`; feature map §20; ADR-091).
 *
 * PDD §4 files `QA-*` under the **content** module, beside reviews, and names
 * no table; ADR-091 records the shapes. Four tables: the question, its answers,
 * the helpful vote on an answer, and the follow on a question.
 *
 * ## Properties the database holds
 *
 * 1. **A status is a catalogue value**, written from `COMMUNITY_POST_STATUSES`
 *    — the same three a comment and a discussion use, because a moderator
 *    reading a third queue should not meet a third spelling of "removed".
 * 2. **A tombstone has no text, and only a tombstone.** `published` ⇔ a body.
 * 3. **A removal carries its reason**; nothing else does.
 * 4. **One helpful vote and one follow per person**, by primary key.
 * 5. **Counts are never negative.** `answer_count` and `helpful_count` are
 *    maintained in the write's transaction and can always be recomputed from
 *    the rows beneath them — the `reviews.helpful_count` arrangement.
 *
 * ## What is deliberately absent
 *
 * **A report table.** P50 gave event comments and group discussions one
 * because a report there has a *second* reader — the organizer, who moderates
 * their own event. A question is *about* the business, so a queue on the
 * business's own console would hand the subject of the complaint the power to
 * make it disappear. Q&A reports therefore go to Trust & Safety alone, through
 * `TRUST_REPORTS`, and come back as `trust.action` `remove_content`;
 * `CASE_ENTITY_TYPES` already contains `qa`, so nothing here widens a
 * catalogue and no CHECK has to be rewritten. PRD §12 q558.
 *
 * **A vote on a question.** A helpful vote ranks answers, and a question has
 * nothing to rank. PRD §12 q559.
 *
 * **Any foreign key to `businesses` or `users`** — module boundaries, as
 * `CreateRsvpTables` and `CommunityContentAndReputation`. `author_id` is
 * nullable because erasure detaches it (`AUTH-6`) and leaves the thread
 * standing.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { COMMUNITY_POST_STATUSES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/**
 * The columns both post tables share (properties 1–3, 5).
 *
 * `counter` is the denormalised count each one keeps: a question counts its
 * answers, an answer counts its helpful votes. Deliberately not P50's
 * `postColumns`, which hard-codes `like_count` — there is no like on a Q&A
 * post, and a column named for something that does not exist would be read as
 * one that does.
 */
function qaPostColumns(table: string, counter: string): string {
  return `
        author_id       uuid        NULL,
        body            text        NULL,
        status          text        NOT NULL DEFAULT 'published',
        ${counter.padEnd(15)} int         NOT NULL DEFAULT 0,
        edited_at       timestamptz NULL,
        removed_by      uuid        NULL,
        removal_reason  text        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ${table}_status_check CHECK (status IN (${list(COMMUNITY_POST_STATUSES)})),
        CONSTRAINT ${table}_tombstone_check CHECK ((status = 'published') = (body IS NOT NULL)),
        CONSTRAINT ${table}_removal_check CHECK ((status = 'removed') = (removal_reason IS NOT NULL)),
        CONSTRAINT ${table}_${counter}_check CHECK (${counter} >= 0)`;
}

export class CreateBusinessQa1789006400000 implements MigrationInterface {
  name = 'CreateBusinessQa1789006400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE business_questions (
        id           uuid NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id  uuid NOT NULL,
        ${qaPostColumns('business_questions', 'answer_count')}
      )
    `);
    // The business page: a listing's questions, newest first.
    await queryRunner.query(
      `CREATE INDEX business_questions_business_idx
         ON business_questions (business_id, created_at DESC)`,
    );
    // The author's own questions — the profile tab, and the erasure sweep.
    await queryRunner.query(
      `CREATE INDEX business_questions_author_idx ON business_questions (author_id)
         WHERE author_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE business_answers (
        id           uuid NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
        question_id  uuid NOT NULL REFERENCES business_questions (id) ON DELETE CASCADE,
        business_id  uuid NOT NULL,
        ${qaPostColumns('business_answers', 'helpful_count')}
      )
    `);
    /*
     * `compareQaAnswers` in one index: most helpful first, then most recent.
     * `business_id` is denormalised onto the answer so the moderation console
     * can page a listing's answers without joining, and so an answer's
     * author's role can be resolved without reading its question.
     */
    await queryRunner.query(
      `CREATE INDEX business_answers_helpful_idx
         ON business_answers (question_id, helpful_count DESC, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX business_answers_business_idx
         ON business_answers (business_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX business_answers_author_idx ON business_answers (author_id)
         WHERE author_id IS NOT NULL`,
    );

    // Property 4.
    for (const [table, column, target] of [
      ['business_answer_votes', 'answer_id', 'business_answers'],
      ['business_question_follows', 'question_id', 'business_questions'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(`
        CREATE TABLE ${table} (
          ${column}   uuid        NOT NULL REFERENCES ${target} (id) ON DELETE CASCADE,
          user_id     uuid        NOT NULL,
          created_at  timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (${column}, user_id)
        )
      `);
      // The erasure sweep reads by person, not by post.
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(`CREATE INDEX ${table}_user_idx ON ${table} (user_id)`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS business_question_follows');
    await queryRunner.query('DROP TABLE IF EXISTS business_answer_votes');
    await queryRunner.query('DROP TABLE IF EXISTS business_answers');
    await queryRunner.query('DROP TABLE IF EXISTS business_questions');
  }
}
