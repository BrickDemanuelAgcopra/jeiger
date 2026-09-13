/**
 * `groups`, `group_membership_questions`, `group_members` — feature map §10
 * (`GRP-1`, `GRP-2`, `GRP-3`; PDD §4 `group`, §5.1).
 *
 * Three tables, and the count is the design. Everything §10 asks for that is
 * *not* here is already somebody else's row, which is what keeps this module
 * from re-implementing four others:
 *
 * | §10 asks for | Where it lives |
 * |---|---|
 * | topics | `topic_assignments (entity_type='group')`, `modules/taxonomy` |
 * | category | `categories`, referenced by id |
 * | cover and albums | `media (owner_type='group')`, `modules/content` |
 * | organizer roles | `user_roles (scope_id = group id)`, `modules/config/rbac` |
 * | every decision made about a group | `admin_audit`, append-only |
 * | discussions, statistics, reputation | **P50** — `GRP-4`, not this prompt |
 *
 * ## Approval is a *status*, not a submissions table
 *
 * `business_submissions` is a table because feature map §8 has seven kinds of
 * submission over one listing. §10 has one: a group is created, a reviewer
 * approves or rejects it. So the state machine — `GROUP_STATUS_TRANSITIONS` in
 * `@jeiger/contracts` — runs on `groups.status`, and the reviewer's evidence
 * (`decision_note`, `duplicate_of_id`, `duplicate_score`, `policy_findings_json`)
 * sits on the same row as the thing being decided. A second table would mean
 * joining to find out whether a group is live.
 *
 * ## Seven properties this establishes
 *
 * 1. **A slug is unique and is never recycled.** `UNIQUE (slug)` over *every*
 *    row, `deleted` included. A deleted group keeps its URL out of circulation,
 *    because handing `/groups/berlin-bouldering` to somebody else is how a link
 *    in a two-year-old email quietly starts pointing at strangers.
 *
 * 2. **Privacy narrows once.** `privacy_locked` plus
 *    `CHECK (NOT (visibility = 'public' AND privacy_locked))` — §10 calls the
 *    change to private permanent, so the database refuses the state that would
 *    mean it had been undone. `GroupService` refuses the *transition*; this
 *    refuses the *row*, which is the pair every other invariant here takes.
 *
 * 3. **The hide options are a checked subset.** `hidden_sections text[]` with a
 *    `<@` containment check written from `GROUP_HIDDEN_SECTIONS`. A section
 *    nobody renders is a setting that silently does nothing, which is worse
 *    than a rejected write.
 *
 * 4. **A question belongs to exactly one group and has a stable place in the
 *    form.** `UNIQUE (group_id, position)`, `ON DELETE CASCADE`. The *count*
 *    limit is not here: `GRP-2`'s "up to 5" is
 *    `group.membership_questions_max`, a configurable rule, and a `CHECK`
 *    would make raising it a migration.
 *
 * 5. **One person has one standing with one group.** `UNIQUE (group_id,
 *    user_id)`. Rejoining after leaving updates the row rather than adding one,
 *    so a ban cannot be escaped by leaving and coming back — the row is the
 *    ban.
 *
 * 6. **Both queues are partial indexes.** The approval queue reads
 *    `status = 'pending'` and the join queue reads `status = 'pending'` per
 *    group; both are a small slice of a table that grows without bound, and a
 *    full index on `status` would be mostly `active` rows nobody queues.
 *
 * 7. **`member_count` is denormalised, and is written only inside the
 *    transaction that changes membership.** `SRCH-1` sorts groups by size and
 *    `group_index` carries the number, so counting on read would be a
 *    `COUNT(*)` per document per reindex. The trade is the one
 *    `review_aggregates` already makes.
 *
 * ## No foreign keys out of this module, and none to `users`
 *
 * `primary_organizer_id`, `group_members.user_id` and every `*_by` column are
 * account ids with no `REFERENCES users`: an erasure deletes PostgreSQL **last**
 * and in `ErasureService`'s order, and a foreign key would make that the
 * database's decision instead. `category_id`, `location_id` and
 * `cover_media_id` point at tables `modules/taxonomy`, `modules/geo` and
 * `modules/content` own, and a foreign key from here to those would be the
 * coupling CLAUDE.md's module rule forbids, expressed in the schema. The
 * position `event_drafts`, `collections`, `reviews` and `media` all take.
 *
 * **Nothing is seeded.** A group is somebody's, and there is no such thing as a
 * default one.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  GROUP_HIDDEN_SECTIONS,
  GROUP_MEMBER_STATUSES,
  GROUP_MEMBERSHIP_POLICIES,
  GROUP_STATUSES,
  GROUP_VISIBILITIES,
} from '@jeiger/contracts';

/** `'pending', 'approved', …` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The same values as a Postgres array literal, for the containment check. */
const arrayLiteral = (values: readonly string[]): string => `ARRAY[${list(values)}]::text[]`;

export class CreateGroupTables1789002400000 implements MigrationInterface {
  name = 'CreateGroupTables1789002400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE groups (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        slug                  text        NOT NULL,
        name                  text        NOT NULL,
        description           text,
        cover_media_id        uuid,
        category_id           uuid,
        location_id           uuid,
        currency              text        NOT NULL,
        social_links_json     jsonb       NOT NULL DEFAULT '[]'::jsonb,

        status                text        NOT NULL DEFAULT 'pending',
        visibility            text        NOT NULL DEFAULT 'public',
        hidden_sections       text[]      NOT NULL DEFAULT '{}'::text[],
        privacy_locked        boolean     NOT NULL DEFAULT false,

        membership_policy     text        NOT NULL DEFAULT 'open',
        photo_required        boolean     NOT NULL DEFAULT false,

        primary_organizer_id  uuid,
        member_count          integer     NOT NULL DEFAULT 0,

        -- The reviewer's evidence, on the row being reviewed. See the header.
        decision_note         text,
        decided_by            uuid,
        decided_at            timestamptz,
        duplicate_of_id       uuid,
        duplicate_score       double precision,
        policy_findings_json  jsonb       NOT NULL DEFAULT '[]'::jsonb,

        created_by            uuid,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),

        CONSTRAINT groups_status_check CHECK (status IN (${list(GROUP_STATUSES)})),
        CONSTRAINT groups_visibility_check CHECK (visibility IN (${list(GROUP_VISIBILITIES)})),
        CONSTRAINT groups_membership_policy_check
          CHECK (membership_policy IN (${list(GROUP_MEMBERSHIP_POLICIES)})),
        -- Property 3.
        CONSTRAINT groups_hidden_sections_check
          CHECK (hidden_sections <@ ${arrayLiteral(GROUP_HIDDEN_SECTIONS)}),
        -- Property 2: a locked group cannot be public, so the narrowing cannot
        -- have been undone.
        CONSTRAINT groups_privacy_lock_check
          CHECK (NOT (visibility = 'public' AND privacy_locked)),
        CONSTRAINT groups_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT groups_member_count_check CHECK (member_count >= 0),
        -- A group is not its own duplicate, whatever the scorer says.
        CONSTRAINT groups_duplicate_self_check CHECK (duplicate_of_id IS DISTINCT FROM id)
      )
    `);

    // Property 1. Over every row, `deleted` included.
    await queryRunner.query(`CREATE UNIQUE INDEX groups_slug_unique ON groups (slug)`);

    // Property 6: §10's approval queue, oldest first.
    await queryRunner.query(`
      CREATE INDEX groups_pending_idx
        ON groups (created_at)
        WHERE status = 'pending'
    `);

    // "The groups I run", and the transfer's own read.
    await queryRunner.query(`
      CREATE INDEX groups_primary_organizer_idx
        ON groups (primary_organizer_id)
        WHERE primary_organizer_id IS NOT NULL
    `);

    // The `groups.max` count and the erasure sweep.
    await queryRunner.query(`CREATE INDEX groups_created_by_idx ON groups (created_by)`);

    // The indexer's keyset walk, and the admin console's list.
    await queryRunner.query(
      `CREATE INDEX groups_status_created_idx ON groups (status, created_at)`,
    );

    /*
     * Duplicate detection's candidate query: trigram similarity over the name.
     *
     * `IF NOT EXISTS` rather than relying on the business migration having run
     * it — the same defensive line the product migration takes. A migration
     * that only works because an unrelated one happened to go first is one that
     * breaks the day somebody squashes the history.
     */
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
    await queryRunner.query(`
      CREATE INDEX groups_name_trgm_idx ON groups USING gin (name gin_trgm_ops)
    `);

    await queryRunner.query(`
      CREATE TABLE group_membership_questions (
        id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id   uuid        NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        position   integer     NOT NULL,
        prompt     text        NOT NULL,
        required   boolean     NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT group_questions_position_check CHECK (position >= 0)
      )
    `);

    // Property 4. Also the read order of the join form.
    await queryRunner.query(`
      CREATE UNIQUE INDEX group_questions_group_position_unique
        ON group_membership_questions (group_id, position)
    `);

    await queryRunner.query(`
      CREATE TABLE group_members (
        id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id       uuid        NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        user_id        uuid        NOT NULL,
        status         text        NOT NULL DEFAULT 'pending',
        custom_title   text,
        -- Question id → the answer somebody typed. On the membership rather than
        -- in its own table: the answers are read together, exactly once, by the
        -- organizer deciding the request.
        answers_json   jsonb       NOT NULL DEFAULT '{}'::jsonb,
        decision_note  text,
        decided_by     uuid,
        decided_at     timestamptz,
        joined_at      timestamptz,
        last_active_at timestamptz,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT group_members_status_check CHECK (status IN (${list(GROUP_MEMBER_STATUSES)}))
      )
    `);

    // Property 5. Rejoining updates; a ban is the row, so leaving does not shed it.
    await queryRunner.query(`
      CREATE UNIQUE INDEX group_members_group_user_unique ON group_members (group_id, user_id)
    `);

    // The member directory, newest first within a status.
    await queryRunner.query(`
      CREATE INDEX group_members_group_status_idx ON group_members (group_id, status, created_at)
    `);

    // Property 6: the per-group join queue.
    await queryRunner.query(`
      CREATE INDEX group_members_pending_idx
        ON group_members (group_id, created_at)
        WHERE status = 'pending'
    `);

    // "The groups I belong to", and the erasure sweep.
    await queryRunner.query(`CREATE INDEX group_members_user_idx ON group_members (user_id)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS group_members`);
    await queryRunner.query(`DROP TABLE IF EXISTS group_membership_questions`);
    await queryRunner.query(`DROP TABLE IF EXISTS groups`);
  }
}
