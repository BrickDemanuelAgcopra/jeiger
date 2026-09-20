/**
 * `business_posts`, `portfolio_albums` and `portfolio_items` (P82 · TASK-082a;
 * `PAGE-1`, feature map §25 rows 2 and 3; ADR-090).
 *
 * Three invariants are the database's rather than the service's, because each
 * is a claim the row makes about itself that no amount of careful code keeps
 * true across a redelivered job or a hand-written `UPDATE`:
 *
 *  1. **A tombstone has no body.** `(status = 'removed') = (body IS NULL AND
 *     cardinality(media_ids) = 0)` — the P50 rule. A takedown that left the
 *     text behind would be a status change nobody enforced.
 *  2. **A post that has been live has an instant, and keeps it.** Only `draft`
 *     and `scheduled` have no `published_at`; `expired` keeps the instant it
 *     went live, so the public read can order by one column and a post that
 *     came down still says when it was up. (Written the other way round at
 *     first — `(status = 'published') = (published_at IS NOT NULL)` — which the
 *     integration suite refused the moment a post expired.)
 *  3. **An expiry is after its publication**, measured against `publish_at` —
 *     the instant the *author* chose, not the instant the job ran. A post whose
 *     publish job was late would otherwise violate its own window on the way
 *     through, which the same suite found.
 *
 * The catalogues are written from `@jeiger/contracts` (`${list(X)}`), which is
 * what `check-catalogues.test.ts` snapshots — and the P75 rule applies to every
 * one of them: a CHECK built this way never widens on a database created
 * earlier, so changing `BUSINESS_POST_STATUSES` later means a migration that
 * drops and re-adds the constraint.
 *
 * No foreign key leaves the module. `business_id` references `businesses`
 * (same module, `ON DELETE CASCADE` — a listing that goes away takes its own
 * page with it); `media_ids` and `product_id` are plain ids, for the reason
 * `service_projects.photo_media_ids` records.
 */

import {
  BUSINESS_POST_KINDS,
  BUSINESS_POST_REVIEW_STATUSES,
  BUSINESS_POST_STATUSES,
  PORTFOLIO_ALBUM_STATUSES,
  PORTFOLIO_ITEM_ROLES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateBusinessPostsAndPortfolio1789006310000 implements MigrationInterface {
  name = 'CreateBusinessPostsAndPortfolio1789006310000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE business_posts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        kind text NOT NULL,
        status text NOT NULL DEFAULT 'draft',
        review_status text NOT NULL DEFAULT 'approved',
        review_note text,
        reviewed_by uuid,
        reviewed_at timestamptz,
        title text NOT NULL,
        body text,
        media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
        cta_json jsonb,
        product_id uuid,
        publish_at timestamptz,
        expires_at timestamptz,
        published_at timestamptz,
        promote_followers boolean NOT NULL DEFAULT false,
        promoted_count integer,
        removal_reason text,
        removed_by uuid,
        removed_at timestamptz,
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_posts_kind_check CHECK (kind IN (${list(BUSINESS_POST_KINDS)})),
        CONSTRAINT business_posts_status_check CHECK (status IN (${list(BUSINESS_POST_STATUSES)})),
        CONSTRAINT business_posts_review_check
          CHECK (review_status IN (${list(BUSINESS_POST_REVIEW_STATUSES)})),
        CONSTRAINT business_posts_cta_shape_check CHECK (
          cta_json IS NULL
          OR (cta_json ? 'action' AND cta_json ? 'label' AND NOT (cta_json ? 'url'))
        ),
        -- 1. A tombstone has no body. An **implication**, not an equivalence:
        -- a post with no body is not a tombstone, and "Closed Monday" with no
        -- paragraph and no photo is the shortest useful thing §25 row 2 sells.
        -- Shipped as an equivalence and corrected by P82b's own migration,
        -- which is what a database that has already run this one applies.
        CONSTRAINT business_posts_tombstone_check CHECK (
          status <> 'removed' OR (body IS NULL AND cardinality(media_ids) = 0)
        ),
        -- 2. "Live" and "when it went live" cannot disagree -- but an expired
        -- post did go live, and keeps the instant it did. Only a post that has
        -- never been published has no published_at; removed is outside both
        -- halves, because a draft and a live post can both be taken down.
        CONSTRAINT business_posts_published_at_check CHECK (
          (status IN ('draft', 'scheduled') AND published_at IS NULL)
          OR (status IN ('published', 'expired') AND published_at IS NOT NULL)
          OR status = 'removed'
        ),
        -- 3. A window cannot close before it opens, measured against publish_at
        -- -- the instant the AUTHOR chose, not the instant the job ran. A post
        -- whose publish job was late (or whose sweep picked it up an hour after
        -- its slot) would otherwise violate its own window on the way through.
        CONSTRAINT business_posts_window_check CHECK (
          expires_at IS NULL
          OR COALESCE(publish_at, published_at) IS NULL
          OR expires_at > COALESCE(publish_at, published_at)
        ),
        CONSTRAINT business_posts_removed_at_check CHECK (
          (status = 'removed') = (removed_at IS NOT NULL)
        ),
        CONSTRAINT business_posts_media_size_check CHECK (cardinality(media_ids) <= 20)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX business_posts_business_status_idx
        ON business_posts (business_id, status, published_at DESC)
    `);
    // The sweep's two questions. Partial, because the rows it looks for are a
    // small minority of a table the public read walks constantly.
    await queryRunner.query(`
      CREATE INDEX business_posts_publish_due_idx
        ON business_posts (publish_at) WHERE status = 'scheduled' AND publish_at IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX business_posts_expiry_due_idx
        ON business_posts (expires_at) WHERE status = 'published' AND expires_at IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX business_posts_review_idx
        ON business_posts (review_status, created_at)
    `);
    await queryRunner.query(`
      COMMENT ON TABLE business_posts IS
        'P82 PAGE-1: feature map §25 row 2 (Yelp "Connect"). Publication is status; review_status is what a moderator said.'
    `);

    await queryRunner.query(`
      CREATE TABLE portfolio_albums (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        status text NOT NULL DEFAULT 'draft',
        title text NOT NULL,
        description text,
        cost_min_minor bigint,
        cost_max_minor bigint,
        cost_currency text,
        timeline_days integer,
        cta_json jsonb,
        labels text[] NOT NULL DEFAULT '{}'::text[],
        position integer NOT NULL DEFAULT 0,
        removal_reason text,
        removed_by uuid,
        removed_at timestamptz,
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT portfolio_albums_status_check
          CHECK (status IN (${list(PORTFOLIO_ALBUM_STATUSES)})),
        -- A cost needs its currency, and a range needs min <= max.
        CONSTRAINT portfolio_albums_cost_currency_check CHECK (
          (cost_min_minor IS NULL AND cost_max_minor IS NULL) = (cost_currency IS NULL)
        ),
        CONSTRAINT portfolio_albums_cost_range_check CHECK (
          cost_min_minor IS NULL OR cost_max_minor IS NULL OR cost_min_minor <= cost_max_minor
        ),
        CONSTRAINT portfolio_albums_cost_sign_check CHECK (
          COALESCE(cost_min_minor, 0) >= 0 AND COALESCE(cost_max_minor, 0) >= 0
        ),
        CONSTRAINT portfolio_albums_timeline_check CHECK (
          timeline_days IS NULL OR (timeline_days >= 1 AND timeline_days <= 3650)
        ),
        CONSTRAINT portfolio_albums_cta_shape_check CHECK (
          cta_json IS NULL
          OR (cta_json ? 'action' AND cta_json ? 'label' AND NOT (cta_json ? 'url'))
        ),
        CONSTRAINT portfolio_albums_removed_at_check CHECK (
          (status = 'removed') = (removed_at IS NOT NULL)
        )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX portfolio_albums_business_idx
        ON portfolio_albums (business_id, status, position)
    `);
    await queryRunner.query(`
      COMMENT ON TABLE portfolio_albums IS
        'P82 PAGE-1: feature map §25 row 3. Cost is a range in integer minor units; timeline is days, not dates.'
    `);

    await queryRunner.query(`
      CREATE TABLE portfolio_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        album_id uuid NOT NULL REFERENCES portfolio_albums(id) ON DELETE CASCADE,
        media_id uuid NOT NULL,
        role text NOT NULL DEFAULT 'photo',
        caption text,
        position integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT portfolio_items_role_check CHECK (role IN (${list(PORTFOLIO_ITEM_ROLES)}))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX portfolio_items_album_idx ON portfolio_items (album_id, position)
    `);
    // One photo can only be in an album once; a duplicate would render twice and
    // break the before/after count.
    await queryRunner.query(`
      CREATE UNIQUE INDEX portfolio_items_album_media_key ON portfolio_items (album_id, media_id)
    `);
    await queryRunner.query(`
      COMMENT ON TABLE portfolio_items IS
        'P82 PAGE-1: an album''s photos, in its order. A before needs an after — enforced by the service, which counts both.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS portfolio_items');
    await queryRunner.query('DROP TABLE IF EXISTS portfolio_albums');
    await queryRunner.query('DROP TABLE IF EXISTS business_posts');
  }
}
