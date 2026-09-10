/**
 * The social graph and conversation metadata — `SOC-1` and `INB-1`
 * (P24 · TASK-024).
 *
 * Six tables, and the split between this file and the CQL migrations beside it
 * is PDD §5.1's, not a preference: `conversations` is named under PostgreSQL
 * and `messages` / `conversation_timeline` under Cassandra. What decides which
 * store a fact lives in here is whether it is *negotiated* or *appended*. Who
 * is in a conversation, whether a business thread is spam, whether two people
 * are friends — those are read-modify-write facts with invariants, and an
 * invariant is what a relational database is for. A message is appended once
 * and never contended.
 *
 * ## Nine properties the database establishes
 *
 * 1. **A friendship is one row for a pair, normalised.**
 *    `CHECK (user_low_id < user_high_id)` plus `PRIMARY KEY (user_low_id,
 *    user_high_id)`. Two people cannot each hold a pending request to the
 *    other, "are we friends" is one lookup rather than two, and the second of
 *    two simultaneous requests is a primary-key conflict rather than a race the
 *    service has to notice. `friendshipPair()` in `@jeiger/contracts` is the
 *    one place the ordering is applied, so a caller cannot get it wrong.
 *
 * 2. **`requested_by` is one of the pair.**
 *    `CHECK (requested_by IN (user_low_id, user_high_id))`. The column decides
 *    which side sees "accept/decline", so a third id in it would render the
 *    buttons to nobody.
 *
 * 3. **You cannot follow, block or report yourself.** A `CHECK` on each of the
 *    three, because all three would otherwise be reachable by a client posting
 *    its own id and each produces a nonsense row a later query has to special-
 *    case forever.
 *
 * 4. **A follow is idempotent.** `PRIMARY KEY (follower_id, target_type,
 *    target_id)`. Following twice is one row, which is what makes the button
 *    safe to double-tap and the count a count of people.
 *
 * 5. **A block is idempotent and directional.** `PRIMARY KEY (blocker_id,
 *    blocked_id)`. Directional in the table and *symmetric in effect*: the
 *    service asks "is there a row either way", which is the only reading that
 *    satisfies feature map §19's "hides both directions". Storing it
 *    symmetrically instead would make unblocking ambiguous — whose block was
 *    it?
 *
 * 6. **Only a `user_business` conversation has a business.**
 *    `CHECK ((business_id IS NOT NULL) = (kind = 'user_business'))`. An
 *    equality rather than two implications, so the constraint says the whole
 *    rule: a business thread always names its business, and a group chat never
 *    does. The same shape governs `status`, which is §24's lead taxonomy and
 *    belongs to no other kind.
 *
 * 7. **A participant appears once.** `PRIMARY KEY (conversation_id, user_id)`.
 *    Leaving is `left_at`, not a delete, because the messages that person sent
 *    stay in the thread and a reader has to be able to resolve the name against
 *    something.
 *
 * 8. **The counters cannot go negative**, and `last_message_at` is maintained
 *    in the same transaction as the participant rows it orders. It is
 *    denormalised from Cassandra deliberately: the inbox list is sorted by it,
 *    and sorting a person's conversations by reading the last message of each
 *    would be one Cassandra query per row.
 *
 * 9. **A report names a reason the catalogue knows**, and cannot be filed twice
 *    for the same pair and conversation. `UNIQUE NULLS NOT DISTINCT
 *    (reporter_id, reported_user_id, conversation_id)` — the `collection_
 *    reports` shape, and for its reason: PostgreSQL's *default* treatment of
 *    nulls would let one person file the same context-free report an unbounded
 *    number of times.
 *
 * ## No foreign key to `users`, on any of the six
 *
 * The position `media`, `profiles`, `businesses`, `collections` and `reviews`
 * all take, for the reason `CreateCollectionsAndReviews` records: a
 * `REFERENCES users` would make an erasure's deletion order the database's
 * decision rather than `ErasureService`'s, which deletes PostgreSQL **last** so
 * a failure leaves an account that is still findable.
 * `SocialDataRightsContributor` is what actually removes these rows.
 *
 * There is no foreign key from `follows.target_id` either, and for the
 * `collection_items` reason: the column is polymorphic across three tables and
 * `FollowTargetRegistry` is where "does this exist and may this person see it"
 * is answered.
 *
 * `conversations.business_id` **is** a foreign key, which is the same position
 * `profiles`, `search_featured_slots` and `collection_editorial_slots` take
 * towards `locations`: the column is not polymorphic, the referenced row has no
 * erasure ordering to respect, and a business inbox thread whose business no
 * longer exists is a row nobody can open. It cascades for that reason.
 *
 * ## What is deliberately *not* here
 *
 * **No message table.** PDD §5.1 puts messages in Cassandra and this migration
 * does not second-guess it. **No `ai_summary` content.** The column exists
 * because §24 asks for an "AI lead summary" and P84 fills it; a nullable text
 * column now is what stops P84 from needing a migration on a table by then full
 * of live threads.
 *
 * **Nothing is seeded.** The `social.*` and `messaging.*` config rows arrive
 * through `insertConfigDefaults`, as every other key does.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  BUSINESS_THREAD_STATUSES,
  CONVERSATION_KINDS,
  CONVERSATION_PARTICIPANT_ROLES,
  FOLLOW_TARGET_TYPES,
  FRIENDSHIP_STATES,
  USER_REPORT_REASONS,
  USER_REPORT_STATES,
} from '@jeiger/contracts';

/** `'pending', 'accepted'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateSocialTables1789001700000 implements MigrationInterface {
  name = 'CreateSocialTables1789001700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ----------------------------------------------------------- friendships */

    await queryRunner.query(`
      CREATE TABLE friendships (
        user_low_id  uuid        NOT NULL,
        user_high_id uuid        NOT NULL,
        state        text        NOT NULL DEFAULT 'pending',
        requested_by uuid        NOT NULL,
        requested_at timestamptz NOT NULL DEFAULT now(),
        responded_at timestamptz,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT friendships_pkey PRIMARY KEY (user_low_id, user_high_id),
        -- Property 1. Strict inequality, so a self-friendship is impossible for
        -- the same reason a duplicate pair is.
        CONSTRAINT friendships_order_check CHECK (user_low_id < user_high_id),
        CONSTRAINT friendships_state_check CHECK (state IN (${list(FRIENDSHIP_STATES)})),
        -- Property 2.
        CONSTRAINT friendships_requested_by_check
          CHECK (requested_by IN (user_low_id, user_high_id)),
        CONSTRAINT friendships_responded_check
          CHECK (responded_at IS NULL OR responded_at >= requested_at)
      )
    `);

    /*
     * "My friends" and "requests waiting for me" from either side of the pair.
     * Two indexes rather than one because the pair is normalised: a person is
     * `user_low_id` in some of their friendships and `user_high_id` in the
     * others, and the primary key only serves the first.
     */
    await queryRunner.query(
      `CREATE INDEX friendships_high_idx ON friendships (user_high_id, state)`,
    );
    await queryRunner.query(
      `CREATE INDEX friendships_low_state_idx ON friendships (user_low_id, state)`,
    );
    // The pending-request counter and the "who asked me" list.
    await queryRunner.query(
      `CREATE INDEX friendships_requested_by_idx
         ON friendships (requested_by, requested_at DESC) WHERE state = 'pending'`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE friendships IS 'SOC-1 friendships, one row per pair. The pair is normalised (user_low_id < user_high_id) so "are we friends" is one lookup and two simultaneous requests collide on the primary key rather than racing. Feature map §19.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN friendships.state IS 'declined and removed are states rather than deletes: the row is what a re-request cool-off is measured from, and the pair is unique so a later request has to reuse it.'`,
    );

    /* --------------------------------------------------------------- follows */

    await queryRunner.query(`
      CREATE TABLE follows (
        follower_id uuid        NOT NULL,
        target_type text        NOT NULL,
        target_id   uuid        NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT follows_pkey PRIMARY KEY (follower_id, target_type, target_id),
        CONSTRAINT follows_target_type_check
          CHECK (target_type IN (${list(FOLLOW_TARGET_TYPES)})),
        -- Property 3.
        CONSTRAINT follows_self_check
          CHECK (target_type <> 'user' OR target_id <> follower_id)
      )
    `);

    // "Who follows this business/collection/person", newest first — the
    // follower list and the count behind it.
    await queryRunner.query(
      `CREATE INDEX follows_target_idx ON follows (target_type, target_id, created_at DESC)`,
    );
    // "What am I following", per type, for the tabbed following list.
    await queryRunner.query(
      `CREATE INDEX follows_follower_idx ON follows (follower_id, target_type, created_at DESC)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE follows IS 'SOC-1 follows: one row per direction, unlike friendships. Following is something one party does and the other is not asked about. Feature map §19 row 2.'`,
    );

    /* ----------------------------------------------------------- user_blocks */

    await queryRunner.query(`
      CREATE TABLE user_blocks (
        blocker_id uuid        NOT NULL,
        blocked_id uuid        NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_blocks_pkey PRIMARY KEY (blocker_id, blocked_id),
        -- Property 3.
        CONSTRAINT user_blocks_self_check CHECK (blocker_id <> blocked_id)
      )
    `);

    /*
     * The reverse-direction index, and it is the load-bearing one.
     *
     * Every read of this table asks "is there a row *either way*", because a
     * block hides both directions. The primary key answers the forward half;
     * without this index the other half is a sequential scan on the busiest
     * authorization check in the social surface.
     */
    await queryRunner.query(
      `CREATE INDEX user_blocks_blocked_idx ON user_blocks (blocked_id, blocker_id)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE user_blocks IS 'SOC-1 blocks. Stored directionally so unblocking is unambiguous, applied symmetrically because feature map §19 requires a block to hide both directions everywhere. Read through the SOCIAL_GRAPH port, never by another module.'`,
    );

    /* ---------------------------------------------------------- user_reports */

    await queryRunner.query(`
      CREATE TABLE user_reports (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        reporter_id      uuid        NOT NULL,
        reported_user_id uuid        NOT NULL,
        conversation_id  uuid,
        reason           text        NOT NULL,
        note             text,
        state            text        NOT NULL DEFAULT 'open',
        created_at       timestamptz NOT NULL DEFAULT now(),
        resolved_at      timestamptz,
        CONSTRAINT user_reports_self_check CHECK (reporter_id <> reported_user_id),
        CONSTRAINT user_reports_reason_check CHECK (reason IN (${list(USER_REPORT_REASONS)})),
        CONSTRAINT user_reports_state_check CHECK (state IN (${list(USER_REPORT_STATES)})),
        CONSTRAINT user_reports_resolved_check
          CHECK ((state = 'open') = (resolved_at IS NULL))
      )
    `);

    // Property 9. `NULLS NOT DISTINCT` because most reports carry no
    // conversation, and PostgreSQL's default would treat every one of those as
    // a distinct row.
    await queryRunner.query(
      `CREATE UNIQUE INDEX user_reports_unique_key
         ON user_reports (reporter_id, reported_user_id, conversation_id) NULLS NOT DISTINCT`,
    );
    // P25's queue: open reports about one account, newest first.
    await queryRunner.query(
      `CREATE INDEX user_reports_queue_idx
         ON user_reports (reported_user_id, created_at DESC) WHERE state = 'open'`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE user_reports IS 'SOC-1 "report user" intake. Not a moderation case: TS-1 (P25) opens cases, runs queues and records enforcement. This is the affordance and the evidence it produces.'`,
    );

    /* --------------------------------------------------------- conversations */

    await queryRunner.query(`
      CREATE TABLE conversations (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        kind            text        NOT NULL,
        business_id     uuid        REFERENCES businesses(id) ON DELETE CASCADE,
        subject_type    text,
        subject_id      uuid,
        title           text,
        status          text,
        ai_summary      text,
        created_by      uuid        NOT NULL,
        last_message_at timestamptz,
        message_count   integer     NOT NULL DEFAULT 0,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT conversations_kind_check CHECK (kind IN (${list(CONVERSATION_KINDS)})),
        -- Property 6, both halves of it.
        CONSTRAINT conversations_business_check
          CHECK ((business_id IS NOT NULL) = (kind = 'user_business')),
        CONSTRAINT conversations_status_check
          CHECK (
            (status IS NOT NULL) = (kind = 'user_business')
            AND (status IS NULL OR status IN (${list(BUSINESS_THREAD_STATUSES)}))
          ),
        CONSTRAINT conversations_subject_check
          CHECK ((subject_type IS NULL) = (subject_id IS NULL)),
        -- Property 8.
        CONSTRAINT conversations_message_count_check CHECK (message_count >= 0)
      )
    `);

    /*
     * The business inbox, which is the one listing that is not per person:
     * §24's inbox is "every thread for this business, by status, newest
     * first". Partial on the kind, because business threads are a slice of the
     * table and every other kind would only make the index larger.
     */
    await queryRunner.query(
      `CREATE INDEX conversations_business_inbox_idx
         ON conversations (business_id, status, last_message_at DESC NULLS LAST)
         WHERE kind = 'user_business'`,
    );
    // The retention sweep walks by age, oldest first, and by nothing else.
    await queryRunner.query(
      `CREATE INDEX conversations_last_message_idx ON conversations (last_message_at)`,
    );
    // P50 and P67 resolve "the conversation about this event / this match".
    await queryRunner.query(
      `CREATE UNIQUE INDEX conversations_subject_key
         ON conversations (subject_type, subject_id) WHERE subject_id IS NOT NULL`,
    );

    /*
     * A full-text index over the searchable text of a thread — §24's "search".
     *
     * It covers the title and the AI summary and *not* the messages, which are
     * in Cassandra: a `to_tsvector` over the bodies would mean copying every
     * message into PostgreSQL, which is the arrangement PDD §5.1 exists to
     * avoid. Searching message text is `SRCH-*` territory and belongs in the
     * OpenSearch index P21 built, which is where the P44 prompt puts it.
     */
    await queryRunner.query(
      `CREATE INDEX conversations_search_idx
         ON conversations USING gin (
           to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(ai_summary, ''))
         )`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN conversations.status IS 'INB-1 lead status (feature map §24): new -> open -> replied -> archived | spam. Present exactly on user_business threads (CHECK). replied is set by the system when the business side answers, so an "unanswered leads" number means something.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN conversations.ai_summary IS 'INB-1 AI lead summary. Filled by P84; the column exists now so that prompt does not need a migration on a table full of live threads.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN conversations.last_message_at IS 'Denormalised from Cassandra so the inbox list can be sorted in one query. Maintained in the same transaction as the participant rows it orders.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE conversations IS 'SOC-1 / INB-1 conversation metadata. The messages themselves are Cassandra (PDD §5.1); this table holds what has invariants — who is in it, what it is about, whether it is spam.'`,
    );

    /* --------------------------------------------- conversation_participants */

    await queryRunner.query(`
      CREATE TABLE conversation_participants (
        conversation_id      uuid        NOT NULL
                                         REFERENCES conversations(id) ON DELETE CASCADE,
        user_id              uuid        NOT NULL,
        role                 text        NOT NULL DEFAULT 'member',
        last_read_at         timestamptz,
        last_read_message_id uuid,
        archived_at          timestamptz,
        muted_until          timestamptz,
        left_at              timestamptz,
        joined_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT conversation_participants_pkey PRIMARY KEY (conversation_id, user_id),
        CONSTRAINT conversation_participants_role_check
          CHECK (role IN (${list(CONVERSATION_PARTICIPANT_ROLES)}))
      )
    `);

    /*
     * The inbox list: "my conversations, newest activity first, not archived".
     *
     * `last_message_at` lives on `conversations`, so the ordering is a join —
     * which is why `conversation_timeline` exists in Cassandra as well. This
     * index serves the *authorization* half ("am I in it") and the archived
     * filter; the ordering comes from the timeline.
     */
    await queryRunner.query(
      `CREATE INDEX conversation_participants_inbox_idx
         ON conversation_participants (user_id) WHERE left_at IS NULL AND archived_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX conversation_participants_user_idx ON conversation_participants (user_id)`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN conversation_participants.left_at IS 'Leaving is a timestamp, not a delete: the messages this person sent stay in the thread and a reader has to be able to resolve the sender against something.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN conversation_participants.last_read_at IS 'SOC-1 read state. A cursor rather than a stored unread count, because a counter and a cursor are two facts that can disagree and only the cursor is one the client can prove.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE conversation_participants IS 'SOC-1 per-person conversation state: read cursor, archive, mute, leave. Distinct from conversations.status, which is the business team''s shared CRM state.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Newest first, and everything that references a table before it.
    await queryRunner.query(`DROP TABLE IF EXISTS conversation_participants`);
    await queryRunner.query(`DROP TABLE IF EXISTS conversations`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_blocks`);
    await queryRunner.query(`DROP TABLE IF EXISTS follows`);
    await queryRunner.query(`DROP TABLE IF EXISTS friendships`);
  }
}
