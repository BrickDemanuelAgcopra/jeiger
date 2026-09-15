/**
 * Event comments, group discussions, group statistics and organizer reputation
 * — P50 · TASK-050 (`EVT-9`, `SOC-4`, `GRP-4`; feature map §10, §11, §19;
 * ADR-058).
 *
 * PDD §4 files discussions and reputation under `group` and names no table, so
 * ADR-058 records the shapes. Event photos, event reviews and event chat need no
 * table of their own: they are `media` (owner `event`), `reviews` (entity
 * `event`) and `conversations` (kind `event`, subject `event`, already unique
 * through `conversations_subject_key`) — `event_chats` only records which events have
 * one, so the retention sweep need not ask social about every event that ended.
 *
 * ## Properties the database holds
 *
 * 1. **A status is a catalogue value** (`COMMUNITY_POST_STATUSES`,
 *    `COMMUNITY_REPORT_STATUSES`), written from the catalogue.
 * 2. **A tombstone has no text, and only a tombstone.** `published` ⇔ a body
 *    (and, for a discussion, a title). A deleted or removed post that kept its
 *    words would be a removal in name only.
 * 3. **A removal carries its reason**; nothing else does.
 * 4. **A thread is well-formed**: a top-level comment has depth 0, no parent
 *    and no root; a reply has all three. Replies cascade with their parent, so
 *    a retention delete of a top-level comment cannot orphan a subtree.
 * 5. **One like, one follow and one open report per person per post** —
 *    primary keys and a `NULLS NOT DISTINCT` unique index.
 * 6. **Only a locked discussion names a locker** (the name goes on erasure), and **a suppressed organizer holds no
 *    recognition** — the admin's revocation is a row property, not a promise
 *    the scoring job keeps.
 * 7. **Counts are never negative; a score is 0–100.**
 *
 * No foreign key reaches `events`, `groups` or `users` (module boundaries, as
 * `CreateRsvpTables`). The comment tables belong to `modules/event`; the rest to
 * `modules/group`.
 *
 * ## Templates
 *
 * `reviews_content.comment`, `.like` and `.discussion` gain their copy through
 * `fillTemplatePlaceholders`, touching a row only while it is untouched.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  COMMENT_DEPTH_CEILING,
  COMMUNITY_POST_STATUSES,
  COMMUNITY_REPORT_STATUSES,
} from '@jeiger/contracts';

import { fillTemplatePlaceholders } from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const P50_TEMPLATE_KEYS = [
  'reviews_content.comment',
  'reviews_content.like',
  'reviews_content.discussion',
] as const;

/** The columns every post table shares, and the checks on them (properties 1–3, 7). */
function postColumns(table: string, titled: boolean): string {
  const text = titled ? 'body IS NOT NULL AND title IS NOT NULL' : 'body IS NOT NULL';
  return `
        author_id       uuid        NULL,
        ${titled ? 'title           text        NULL,' : ''}
        body            text        NULL,
        status          text        NOT NULL DEFAULT 'published',
        like_count      int         NOT NULL DEFAULT 0,
        edited_at       timestamptz NULL,
        removed_by      uuid        NULL,
        removal_reason  text        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ${table}_status_check CHECK (status IN (${list(COMMUNITY_POST_STATUSES)})),
        CONSTRAINT ${table}_tombstone_check CHECK ((status = 'published') = (${text})),
        CONSTRAINT ${table}_removal_check CHECK ((status = 'removed') = (removal_reason IS NOT NULL)),
        CONSTRAINT ${table}_like_count_check CHECK (like_count >= 0)`;
}

/** A report table for an organizer's queue (properties 1, 5). */
function reportColumns(table: string): string {
  return `
        reporter_id     uuid        NOT NULL,
        reason          text        NOT NULL,
        note            text        NULL,
        status          text        NOT NULL DEFAULT 'open',
        case_id         uuid        NULL,
        decided_by      uuid        NULL,
        decided_at      timestamptz NULL,
        decision_reason text        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ${table}_status_check CHECK (status IN (${list(COMMUNITY_REPORT_STATUSES)})),
        CONSTRAINT ${table}_decision_check
          CHECK ((status = 'open') = (decided_at IS NULL))`;
}

export class CommunityContentAndReputation1789003200000 implements MigrationInterface {
  name = 'CommunityContentAndReputation1789003200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* -------------------------------------------------------- event comments */

    await queryRunner.query(`
      CREATE TABLE event_comments (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id        uuid        NOT NULL,
        parent_id       uuid        NULL REFERENCES event_comments (id) ON DELETE CASCADE,
        root_id         uuid        NULL REFERENCES event_comments (id) ON DELETE CASCADE,
        depth           int         NOT NULL DEFAULT 0,
        reply_count     int         NOT NULL DEFAULT 0,
        ${postColumns('event_comments', false)},
        -- Property 4.
        CONSTRAINT event_comments_thread_check CHECK (
          ((parent_id IS NULL) = (depth = 0)) AND ((parent_id IS NULL) = (root_id IS NULL))
        ),
        CONSTRAINT event_comments_depth_check CHECK (depth BETWEEN 0 AND ${COMMENT_DEPTH_CEILING}),
        CONSTRAINT event_comments_reply_count_check CHECK (reply_count >= 0)
      )
    `);
    // The event page: top-level comments, newest or oldest first.
    await queryRunner.query(
      `CREATE INDEX event_comments_event_top_idx ON event_comments (event_id, created_at)
         WHERE parent_id IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX event_comments_parent_idx ON event_comments (parent_id, created_at)
         WHERE parent_id IS NOT NULL`,
    );
    await queryRunner.query(`CREATE INDEX event_comments_root_idx ON event_comments (root_id)`);
    await queryRunner.query(
      `CREATE INDEX event_comments_author_idx ON event_comments (author_id) WHERE author_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE event_comment_likes (
        comment_id  uuid        NOT NULL REFERENCES event_comments (id) ON DELETE CASCADE,
        user_id     uuid        NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (comment_id, user_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_comment_likes_user_idx ON event_comment_likes (user_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE event_comment_reports (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        comment_id  uuid        NOT NULL REFERENCES event_comments (id) ON DELETE CASCADE,
        event_id    uuid        NOT NULL,
        ${reportColumns('event_comment_reports')}
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX event_comment_reports_open_unique
         ON event_comment_reports (comment_id, reporter_id) WHERE status = 'open'`,
    );
    await queryRunner.query(
      `CREATE INDEX event_comment_reports_queue_idx
         ON event_comment_reports (event_id, created_at) WHERE status = 'open'`,
    );
    await queryRunner.query(
      `CREATE INDEX event_comment_reports_reporter_idx ON event_comment_reports (reporter_id)`,
    );

    /*
     * The event chats that exist. The conversation is social's; this row is how
     * the event module finds, for retention, the ended events that have one —
     * without asking social about every event that ever ended.
     */
    await queryRunner.query(`
      CREATE TABLE event_chats (
        event_id         uuid        PRIMARY KEY,
        conversation_id  uuid        NOT NULL,
        created_at       timestamptz NOT NULL DEFAULT now()
      )
    `);

    /* ----------------------------------------------------- group discussions */

    await queryRunner.query(`
      CREATE TABLE group_discussions (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id          uuid        NOT NULL,
        reply_count       int         NOT NULL DEFAULT 0,
        locked_at         timestamptz NULL,
        locked_by         uuid        NULL,
        last_activity_at  timestamptz NOT NULL DEFAULT now(),
        ${postColumns('group_discussions', true)},
        -- Property 6.
        CONSTRAINT group_discussions_lock_check CHECK (locked_by IS NULL OR locked_at IS NOT NULL),
        CONSTRAINT group_discussions_reply_count_check CHECK (reply_count >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX group_discussions_activity_idx
         ON group_discussions (group_id, last_activity_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX group_discussions_created_idx ON group_discussions (group_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX group_discussions_author_idx ON group_discussions (author_id)
         WHERE author_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE group_discussion_replies (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        discussion_id    uuid        NOT NULL REFERENCES group_discussions (id) ON DELETE CASCADE,
        group_id         uuid        NOT NULL,
        parent_reply_id  uuid        NULL REFERENCES group_discussion_replies (id) ON DELETE CASCADE,
        ${postColumns('group_discussion_replies', false)}
      )
    `);
    await queryRunner.query(
      `CREATE INDEX group_discussion_replies_discussion_idx
         ON group_discussion_replies (discussion_id, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX group_discussion_replies_author_idx ON group_discussion_replies (author_id)
         WHERE author_id IS NOT NULL`,
    );

    for (const [table, column, target] of [
      ['group_discussion_likes', 'discussion_id', 'group_discussions'],
      ['group_discussion_reply_likes', 'reply_id', 'group_discussion_replies'],
      ['group_discussion_follows', 'discussion_id', 'group_discussions'],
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
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(`CREATE INDEX ${table}_user_idx ON ${table} (user_id)`);
    }

    await queryRunner.query(`
      CREATE TABLE group_discussion_reports (
        id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id       uuid        NOT NULL,
        discussion_id  uuid        NOT NULL REFERENCES group_discussions (id) ON DELETE CASCADE,
        reply_id       uuid        NULL REFERENCES group_discussion_replies (id) ON DELETE CASCADE,
        ${reportColumns('group_discussion_reports')}
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX group_discussion_reports_open_unique
         ON group_discussion_reports (discussion_id, reply_id, reporter_id) NULLS NOT DISTINCT
         WHERE status = 'open'`,
    );
    await queryRunner.query(
      `CREATE INDEX group_discussion_reports_queue_idx
         ON group_discussion_reports (group_id, created_at) WHERE status = 'open'`,
    );
    await queryRunner.query(
      `CREATE INDEX group_discussion_reports_reporter_idx ON group_discussion_reports (reporter_id)`,
    );

    /* ----------------------------------------------------- group statistics */

    await queryRunner.query(`
      CREATE TABLE group_statistics (
        group_id             uuid        PRIMARY KEY,
        members_active       int         NOT NULL DEFAULT 0,
        members_joined_30d   int         NOT NULL DEFAULT 0,
        members_left_30d     int         NOT NULL DEFAULT 0,
        discussions          int         NOT NULL DEFAULT 0,
        discussion_replies   int         NOT NULL DEFAULT 0,
        events_upcoming      int         NOT NULL DEFAULT 0,
        events_past          int         NOT NULL DEFAULT 0,
        events_cancelled     int         NOT NULL DEFAULT 0,
        attendance           int         NOT NULL DEFAULT 0,
        rating               numeric(6, 3) NULL,
        review_count         int         NOT NULL DEFAULT 0,
        computed_at          timestamptz NOT NULL DEFAULT now(),
        -- Property 7.
        CONSTRAINT group_statistics_counts_check CHECK (
          LEAST(members_active, members_joined_30d, members_left_30d, discussions,
                discussion_replies, events_upcoming, events_past, events_cancelled,
                attendance, review_count) >= 0
        )
      )
    `);

    /* -------------------------------------------------- organizer reputation */

    await queryRunner.query(`
      CREATE TABLE organizer_reputation (
        user_id            uuid        PRIMARY KEY,
        score              int         NOT NULL DEFAULT 0,
        components_json    jsonb       NOT NULL DEFAULT '{}'::jsonb,
        events_held        int         NOT NULL DEFAULT 0,
        events_cancelled   int         NOT NULL DEFAULT 0,
        rating_count       int         NOT NULL DEFAULT 0,
        groups_run         int         NOT NULL DEFAULT 0,
        active_members     int         NOT NULL DEFAULT 0,
        super_organizer    boolean     NOT NULL DEFAULT false,
        featured           boolean     NOT NULL DEFAULT false,
        suppressed         boolean     NOT NULL DEFAULT false,
        suppressed_reason  text        NULL,
        suppressed_by      uuid        NULL,
        suppressed_at      timestamptz NULL,
        computed_at        timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT organizer_reputation_score_check CHECK (score BETWEEN 0 AND 100),
        CONSTRAINT organizer_reputation_counts_check CHECK (
          LEAST(events_held, events_cancelled, rating_count, groups_run, active_members) >= 0
        ),
        -- Property 6.
        CONSTRAINT organizer_reputation_suppressed_check CHECK (
          (suppressed = (suppressed_reason IS NOT NULL))
          AND (suppressed = (suppressed_at IS NOT NULL))
          AND (NOT suppressed OR (NOT super_organizer AND NOT featured))
        ),
        CONSTRAINT organizer_reputation_components_check
          CHECK (jsonb_typeof(components_json) = 'object')
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organizer_reputation_featured_idx ON organizer_reputation (score DESC)
         WHERE featured`,
    );
    await queryRunner.query(
      `CREATE INDEX organizer_reputation_score_idx ON organizer_reputation (score DESC)`,
    );

    await fillTemplatePlaceholders(queryRunner, P50_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The copy stays, for the reason `CreateRsvpTables` gives.
    for (const table of [
      'organizer_reputation',
      'group_statistics',
      'group_discussion_reports',
      'group_discussion_follows',
      'group_discussion_reply_likes',
      'group_discussion_likes',
      'group_discussion_replies',
      'group_discussions',
      'event_chats',
      'event_comment_reports',
      'event_comment_likes',
      'event_comments',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(`DROP TABLE IF EXISTS ${table}`);
    }
  }
}
