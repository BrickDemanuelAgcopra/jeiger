/**
 * The Talk forum — P88b · TASK-088b (`SOC-4`; feature map §19 "Talk forum
 * (categories/cities, threads, replies, report)"; ADR-113).
 *
 * PDD §4 gives `SOC-*` to the **social** module and names no table; ADR-113
 * records the shapes. Two tables: the thread and its replies.
 *
 * ## Properties the database holds
 *
 * 1. **A status is a catalogue value**, written from `COMMUNITY_POST_STATUSES`
 *    — the vocabulary event comments, group discussions and Q&A already use.
 * 2. **A tombstone has no text, and only a tombstone.** A published thread has
 *    a title and a body; a deleted or removed one has neither. Both halves are
 *    required on a thread, so the equivalence is safe here — unlike a post
 *    whose title is optional, where it would refuse a title-only row (P82b).
 * 3. **A removal carries its reason**; nothing else does.
 * 4. **A lock names nobody without a time.** `locked_by` is nullable because
 *    erasing a moderator forgets them and keeps the lock.
 * 5. **Counts are never negative**, and `reply_count` is recomputed in the
 *    transaction of every write that moves it.
 *
 * ## What is deliberately absent
 *
 * **A report table.** A forum post has no second reader: §19 gives the
 * Business/Organizer column "—", so nobody but Trust & Safety and the Super
 * Admin moderates it. Reports go to trust through `TRUST_REPORTS` as
 * `talk_post` (already in `CASE_ENTITY_TYPES`, so no catalogue CHECK widens),
 * and come back as `trust.action` `remove_content` — Q&A's arrangement, not
 * P50's.
 *
 * **Likes and follows.** §19's row names threads, replies and report; §10's
 * discussion row names likes and follows. PRD §12 q698.
 *
 * **Any foreign key to `locations`, `categories` or `users`** — module
 * boundaries. `location_id` and `category_id` are checked by the service
 * against `modules/geo` and `modules/taxonomy` when a thread is written; a
 * thread whose category is later deleted keeps its id and loses its label.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { COMMUNITY_POST_STATUSES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateTalkForum1789007800000 implements MigrationInterface {
  name = 'CreateTalkForum1789007800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE forum_threads (
        id                uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
        location_id       uuid        NOT NULL,
        category_id       uuid        NOT NULL,
        author_id         uuid        NULL,
        title             text        NULL,
        body              text        NULL,
        status            text        NOT NULL DEFAULT 'published',
        reply_count       int         NOT NULL DEFAULT 0,
        last_activity_at  timestamptz NOT NULL DEFAULT now(),
        locked_at         timestamptz NULL,
        locked_by         uuid        NULL,
        edited_at         timestamptz NULL,
        removed_by        uuid        NULL,
        removal_reason    text        NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT forum_threads_status_check CHECK (status IN (${list(COMMUNITY_POST_STATUSES)})),
        CONSTRAINT forum_threads_tombstone_check
          CHECK ((status = 'published') = (body IS NOT NULL AND title IS NOT NULL)),
        CONSTRAINT forum_threads_untitled_tombstone_check
          CHECK (status = 'published' OR (body IS NULL AND title IS NULL)),
        CONSTRAINT forum_threads_removal_check
          CHECK ((status = 'removed') = (removal_reason IS NOT NULL)),
        CONSTRAINT forum_threads_lock_check CHECK (locked_by IS NULL OR locked_at IS NOT NULL),
        CONSTRAINT forum_threads_reply_count_check CHECK (reply_count >= 0)
      )
    `);
    // A city's board, and a category's board across cities, both by activity.
    await queryRunner.query(
      `CREATE INDEX forum_threads_city_idx ON forum_threads (location_id, last_activity_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX forum_threads_category_idx
         ON forum_threads (category_id, last_activity_at DESC)`,
    );
    // The unfiltered board and the moderation console.
    await queryRunner.query(
      `CREATE INDEX forum_threads_activity_idx ON forum_threads (last_activity_at DESC)`,
    );
    // The daily allowance, and the erasure sweep.
    await queryRunner.query(
      `CREATE INDEX forum_threads_author_idx ON forum_threads (author_id, created_at DESC)
         WHERE author_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE forum_replies (
        id              uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
        thread_id       uuid        NOT NULL REFERENCES forum_threads (id) ON DELETE CASCADE,
        author_id       uuid        NULL,
        body            text        NULL,
        status          text        NOT NULL DEFAULT 'published',
        edited_at       timestamptz NULL,
        removed_by      uuid        NULL,
        removal_reason  text        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT forum_replies_status_check CHECK (status IN (${list(COMMUNITY_POST_STATUSES)})),
        CONSTRAINT forum_replies_tombstone_check
          CHECK ((status = 'published') = (body IS NOT NULL)),
        CONSTRAINT forum_replies_removal_check
          CHECK ((status = 'removed') = (removal_reason IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX forum_replies_thread_idx ON forum_replies (thread_id, created_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX forum_replies_author_idx ON forum_replies (author_id, created_at DESC)
         WHERE author_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS forum_replies');
    await queryRunner.query('DROP TABLE IF EXISTS forum_threads');
  }
}
