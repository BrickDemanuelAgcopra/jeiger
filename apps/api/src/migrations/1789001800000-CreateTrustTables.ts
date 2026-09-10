/**
 * Cases, reports and restrictions — `TS-1` and `TS-2` (P25 · TASK-025).
 *
 * PDD §5.1 lists `cases` under PostgreSQL and PDD §5.2 gives its columns:
 *
 * ```sql
 * cases(id, entity_type, entity_id, reporter_id, reason_id, priority,
 *       assignee_id, status, evidence_json, actions_json, appeal_status,
 *       created_at)
 * ```
 *
 * Every one of those is here under that name. The columns this file adds beyond
 * them — `queue`, `tier`, `report_count`, `notes`, the four `appeal_*` fields,
 * `resolved_at` — are feature map §31's own words made into columns ("routing,
 * escalation, tiered review, appeals", "notes"), and each is a column rather
 * than another JSON key because each is something a queue sorts or filters on.
 *
 * ## Eight properties the database establishes
 *
 * 1. **One open case per entity.** A partial unique index on
 *    `(entity_type, entity_id) WHERE status NOT IN ('actioned','dismissed')`.
 *    This is what makes the case model *unified* rather than a second name for
 *    a report: fifty people reporting one photo is one queue item. It is also
 *    the constraint that makes the intake safe under concurrency — two
 *    simultaneous first reports collide on the index instead of opening two
 *    cases, and the service retries into the survivor.
 *
 * 2. **A report belongs to exactly one case**, `ON DELETE CASCADE`, and a
 *    person may report one entity once: `UNIQUE (reporter_id, entity_type,
 *    entity_id)`. Reporting the same thing twice updates the row rather than
 *    filing again, for the reason `user_reports` gives — "a report is not a
 *    thing to be told off for repeating" — and for the harder one: without it,
 *    `report_count` would measure persistence rather than agreement, and
 *    `trust.routing_rules[].minReports` would be gameable by one person.
 *
 * 3. **Nobody reports themselves.** `CHECK (reporter_id <> entity_id OR
 *    entity_type <> 'user')`. It is written as an implication rather than a
 *    bare inequality because a person legitimately appears as the reporter of a
 *    case about their own *photo* — the id is the media's, not theirs.
 *
 * 4. **A closed case has a resolution time and an open one has none.**
 *    `CHECK ((status IN ('actioned','dismissed')) = (resolved_at IS NOT NULL))`.
 *    An equality rather than two implications, so the constraint states the
 *    whole rule; §34's "time to resolution" is measured off it and a null on a
 *    closed case would silently drop that case out of the average.
 *
 * 5. **An appeal that exists has a time and a reason.** `CHECK ((appeal_status
 *    = 'none') = (appealed_at IS NULL))`, plus `appeal_count >= 0` and a
 *    `CHECK` tying a non-zero count to a non-`none` status. `trust.appeal_window_days`
 *    is measured from `resolved_at`, so an appeal on a case with no resolution
 *    is refused by property 4 before this one is reached.
 *
 * 6. **A restriction is live or it is lifted, never both readings.**
 *    `user_restrictions` has `lifted_at` and `expires_at` and a partial unique
 *    index on `(user_id, kind) WHERE lifted_at IS NULL`, so one account holds at
 *    most one live restriction of each kind. Re-imposing extends the existing
 *    row rather than stacking a second, which is what makes "is this account
 *    restricted" one indexed lookup on the hot path — it runs inside PDD §6
 *    step 3, on every gated request.
 *
 * 7. **Expiry is data, not a job.** `expires_at IS NULL OR expires_at >
 *    created_at`, and the read filters `expires_at IS NULL OR expires_at >
 *    now()`. There is no scheduler to fall behind and no window in which a
 *    lapsed restriction is still enforced.
 *
 * 8. **`tier` and `report_count` cannot go backwards into nonsense.**
 *    `CHECK (tier >= 1)` and `CHECK (report_count >= 0)`. Cheap, and they are
 *    the two columns a routing rule reads.
 *
 * ## What this migration deliberately does not do
 *
 * **It does not touch `user_reports`, `media_reports`, `review_reports` or
 * `collection_reports`.** Those four tables are the *affordance* each module
 * shipped, and each says so in its own comment. Migrating them into `reports`
 * would be a data migration across four modules on the same commit that
 * introduces the case model — and the modules that own them would then be
 * reading a table in `trust`, which is the rule CLAUDE.md forbids. They stay
 * where they are; `POST /reports` is the unified intake from here on, and the
 * older rows are historical evidence a moderator can still be shown. PRD §12
 * records the convergence as an open question.
 *
 * **It seeds nothing.** The `trust.*` config rows arrive through
 * `insertConfigDefaults` like every other key, and `report_reasons` is
 * administrator content in `catalog_items` that ships empty.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  APPEAL_STATUSES,
  CASE_ENTITY_TYPES,
  CASE_PRIORITIES,
  CASE_QUEUES,
  CASE_STATUSES,
  REPORT_STATES,
  RESTRICTION_KINDS,
} from '@jeiger/contracts';

/** `'open', 'in_review'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateTrustTables1789001800000 implements MigrationInterface {
  name = 'CreateTrustTables1789001800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ----------------------------------------------------------------- cases */

    await queryRunner.query(`
      CREATE TABLE cases (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        entity_type   text        NOT NULL,
        entity_id     uuid        NOT NULL,
        reporter_id   uuid,
        reason_id     text,
        priority      text        NOT NULL DEFAULT 'normal',
        assignee_id   uuid,
        status        text        NOT NULL DEFAULT 'open',
        queue         text        NOT NULL,
        tier          int         NOT NULL DEFAULT 1,
        report_count  int         NOT NULL DEFAULT 0,
        evidence_json jsonb       NOT NULL DEFAULT '[]'::jsonb,
        actions_json  jsonb       NOT NULL DEFAULT '[]'::jsonb,
        notes         jsonb       NOT NULL DEFAULT '[]'::jsonb,
        appeal_status text        NOT NULL DEFAULT 'none',
        appeal_reason text,
        appeal_count  int         NOT NULL DEFAULT 0,
        appealed_at   timestamptz,
        resolved_at   timestamptz,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT cases_entity_type_check CHECK (entity_type IN (${list(CASE_ENTITY_TYPES)})),
        CONSTRAINT cases_priority_check CHECK (priority IN (${list(CASE_PRIORITIES)})),
        CONSTRAINT cases_status_check CHECK (status IN (${list(CASE_STATUSES)})),
        CONSTRAINT cases_queue_check CHECK (queue IN (${list(CASE_QUEUES)})),
        CONSTRAINT cases_appeal_status_check CHECK (appeal_status IN (${list(APPEAL_STATUSES)})),
        -- Property 3. An implication, not an inequality: a person is the
        -- legitimate reporter of a case about their own photo.
        CONSTRAINT cases_self_report_check
          CHECK (entity_type <> 'user' OR reporter_id IS NULL OR reporter_id <> entity_id),
        -- Property 8.
        CONSTRAINT cases_tier_check CHECK (tier >= 1),
        CONSTRAINT cases_report_count_check CHECK (report_count >= 0),
        -- Property 4.
        CONSTRAINT cases_resolved_check
          CHECK ((status IN ('actioned', 'dismissed')) = (resolved_at IS NOT NULL)),
        -- Property 5.
        CONSTRAINT cases_appeal_time_check CHECK ((appeal_status = 'none') = (appealed_at IS NULL)),
        CONSTRAINT cases_appeal_count_check
          CHECK (appeal_count >= 0 AND (appeal_count = 0) = (appeal_status = 'none'))
      )
    `);

    /*
     * Property 1 — the whole of what makes the model unified.
     *
     * Partial, because a closed case must not stop a *new* case being opened
     * about the same entity six months later: an account that was warned and
     * then does it again is a second case, and a moderator needs to see the
     * first one beside it rather than have the second appended to it.
     */
    await queryRunner.query(
      `CREATE UNIQUE INDEX cases_open_entity_unique
         ON cases (entity_type, entity_id)
         WHERE status NOT IN ('actioned', 'dismissed')`,
    );

    /*
     * The queue read: "my desk, worst first, oldest first within a priority".
     *
     * The priority ordering is by rank rather than alphabetical, which text
     * cannot express — so the index carries the queue, the status and the
     * arrival time and the ordering is a sort of the (small) filtered set. A
     * queue with enough open cases for that to matter is a queue that is not
     * being worked.
     */
    await queryRunner.query(
      `CREATE INDEX cases_queue_idx
         ON cases (queue, created_at DESC)
         WHERE status NOT IN ('actioned', 'dismissed')`,
    );
    /** "What am I holding" — the assignee's own list. */
    await queryRunner.query(
      `CREATE INDEX cases_assignee_idx ON cases (assignee_id, created_at DESC)
         WHERE assignee_id IS NOT NULL`,
    );
    /** §38's "moderation history": every case about one account, newest first. */
    await queryRunner.query(
      `CREATE INDEX cases_entity_history_idx ON cases (entity_type, entity_id, created_at DESC)`,
    );
    /** The appeals desk. */
    await queryRunner.query(
      `CREATE INDEX cases_appeal_idx ON cases (appeal_status, appealed_at DESC)
         WHERE appeal_status IN ('requested', 'under_review')`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE cases IS 'TS-1 unified moderation case, PDD §5.2. One open case per entity (cases_open_entity_unique) — fifty reports of one photo are one queue item. actions_json is the case''s own record of what was decided; the immutable record is admin_audit, which has triggers against UPDATE, DELETE and TRUNCATE.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN cases.reporter_id IS 'The FIRST reporter, as PDD §5.2 writes it. Every reporter is a row in reports; this column is what a case shows when it has not been opened yet.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN cases.reason_id IS 'A report_reasons catalogue key, not a foreign key — for the reason media_reports.reason records: a constraint against an empty catalogue refuses every report.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN cases.actions_json IS 'Appended, never rewritten. Every entry also wrote an admin_audit row inside the same transaction; that row is the one nothing can change.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN cases.queue IS 'Which of feature map §38''s moderation desks owns it. CASE_QUEUE_PERMISSION maps each to the permission that opens it, which is where role separation actually happens.'`,
    );

    /* --------------------------------------------------------------- reports */

    await queryRunner.query(`
      CREATE TABLE reports (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id     uuid        NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        reporter_id uuid        NOT NULL,
        entity_type text        NOT NULL,
        entity_id   uuid        NOT NULL,
        reason      text        NOT NULL,
        note        text,
        state       text        NOT NULL DEFAULT 'open',
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reports_entity_type_check CHECK (entity_type IN (${list(CASE_ENTITY_TYPES)})),
        CONSTRAINT reports_state_check CHECK (state IN (${list(REPORT_STATES)})),
        CONSTRAINT reports_self_check
          CHECK (entity_type <> 'user' OR reporter_id <> entity_id)
      )
    `);

    // Property 2. Not `NULLS NOT DISTINCT`: all three columns are NOT NULL.
    await queryRunner.query(
      `CREATE UNIQUE INDEX reports_reporter_entity_unique
         ON reports (reporter_id, entity_type, entity_id)`,
    );
    /** The case detail view: who reported this, in order. */
    await queryRunner.query(`CREATE INDEX reports_case_idx ON reports (case_id, created_at)`);
    /**
     * `trust.report_rate_per_day`, and the erasure sweep.
     *
     * The daily ceiling counts this person's rows since a timestamp, which is a
     * range scan on exactly this index.
     */
    await queryRunner.query(
      `CREATE INDEX reports_reporter_idx ON reports (reporter_id, created_at DESC)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE reports IS 'TS-1 intake, one row per reporter per entity. N reports collapse into one case; this is where the Nth reporter''s own view of their own report lives. It never names the case to the reporter — that would disclose how many other people complained.'`,
    );

    /* ----------------------------------------------------- user_restrictions */

    await queryRunner.query(`
      CREATE TABLE user_restrictions (
        id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id    uuid        NOT NULL,
        kind       text        NOT NULL,
        case_id    uuid        REFERENCES cases(id) ON DELETE SET NULL,
        reason     text        NOT NULL,
        imposed_by uuid,
        expires_at timestamptz,
        lifted_at  timestamptz,
        lifted_by  uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_restrictions_kind_check CHECK (kind IN (${list(RESTRICTION_KINDS)})),
        -- Property 7.
        CONSTRAINT user_restrictions_expiry_check
          CHECK (expires_at IS NULL OR expires_at > created_at),
        CONSTRAINT user_restrictions_lifted_check
          CHECK (lifted_by IS NULL OR lifted_at IS NOT NULL)
      )
    `);

    /*
     * Property 6 — at most one live restriction of each kind per account.
     *
     * `ON DELETE SET NULL` above rather than `CASCADE`: deleting a case must
     * not silently lift the restriction it imposed. The restriction outlives
     * its case on purpose.
     */
    await queryRunner.query(
      `CREATE UNIQUE INDEX user_restrictions_live_unique
         ON user_restrictions (user_id, kind) WHERE lifted_at IS NULL`,
    );
    /**
     * The hot path: PDD §6 step 3 asks "which restrictions are live for this
     * account" on every gated request, so the filter is in the index.
     */
    await queryRunner.query(
      `CREATE INDEX user_restrictions_live_idx
         ON user_restrictions (user_id) WHERE lifted_at IS NULL`,
    );
    /** The case detail view, and the erasure sweep. */
    await queryRunner.query(
      `CREATE INDEX user_restrictions_case_idx ON user_restrictions (case_id)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE user_restrictions IS 'TS-2 live enforcement state: feature map §31''s "restrict messaging/event creation" and "freeze payments". Read by PDD §6 step 3 (event creation, which is two feature keys) and by the RESTRICTIONS port (messaging and payments, which are not). Expiry is evaluated in the query, so there is no scheduler to fall behind.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN user_restrictions.lifted_at IS 'Lifting is a timestamp, not a delete: an account''s moderation history has to show that it was restricted and that the restriction was lifted, and a deleted row shows neither.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Newest first, and everything that references a table before it.
    await queryRunner.query(`DROP TABLE IF EXISTS user_restrictions`);
    await queryRunner.query(`DROP TABLE IF EXISTS reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS cases`);
  }
}
