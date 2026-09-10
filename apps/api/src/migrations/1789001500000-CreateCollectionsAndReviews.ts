/**
 * Collections and reviews — `COL-1` and `REV-1` (P22 · TASK-022).
 *
 * Twelve tables, and PDD §5.1 files both families under PostgreSQL: `reviews`
 * and `collections` are named there beside `businesses` and `events` as
 * transactional truth. Nothing here is high-write time series, so nothing here
 * is Cassandra — the append-only log of *taps* on a masonry card already lives
 * there (`product_action_log`, P20) and this is what those taps mean.
 *
 * ## Eleven properties the database establishes
 *
 * 1. **A person has exactly one "Want to go" and one Wishlist.**
 *    `UNIQUE (owner_id, kind) WHERE kind <> 'custom'`. This is the whole reason
 *    the registration hook is safe: the event bus is at-least-once (ADR-003),
 *    so the handler that creates the two rows *will* run twice, and the second
 *    run has to be a no-op established by the schema rather than by a
 *    `SELECT` the next redelivery can race. It is also what lets `COL-2` find
 *    "the Wishlist" after the owner has renamed it.
 *
 * 2. **A private collection has no share link.**
 *    `CHECK (share_slug IS NULL OR visibility <> 'private')`. A link that
 *    outlived the switch back to private would be a collection somebody
 *    believes they have taken back and has not, which is the failure the whole
 *    visibility column exists to prevent. Making it private nulls the slug, and
 *    re-sharing mints a new one — so revocation is real rather than cosmetic.
 *
 * 3. **A slug is unique where it exists.** `UNIQUE (share_slug)`, partial. Two
 *    collections reachable at one URL is one of them being unreachable.
 *
 * 4. **Saving the same thing twice is idempotent.**
 *    `UNIQUE (collection_id, entity_type, entity_id)`. The masonry's wishlist
 *    icon is a tap people repeat, and a second card is not what they meant.
 *
 * 5. **One review per person per entity.**
 *    `UNIQUE (entity_type, entity_id, user_id)`. The cardinality decision the
 *    user took, as a constraint rather than as a service's memory: two tabs
 *    racing produce a 409, not two opinions. It is also what makes the average
 *    an average over *people*.
 *
 * 6. **A rating is a whole number inside the schema's bounds.**
 *    `CHECK (rating BETWEEN 1 AND 10)`, written from `RATING_FLOOR` and
 *    `RATING_CEILING` — **not** from `review.rating_scale_max`. A `CHECK` is
 *    evaluated against the row and cannot be re-evaluated when a config row
 *    changes, so a constraint written from the configured scale would refuse
 *    legal writes the moment an operator raised it. The configured maximum is
 *    enforced in `ReviewService`, where a config read is possible.
 *
 * 7. **Words are optional and stars are not.** `text` is nullable and `rating`
 *    is `NOT NULL`. `HOME-3`'s masonry card sends a bare star;
 *    `review.min_length` is a service rule that applies only when text is
 *    present. See `packages/contracts/src/reviews.ts`.
 *
 * 8. **A vote is one person's, once.** `PRIMARY KEY (review_id, user_id)` on
 *    `review_votes`, and `helpful_count` on the review is maintained from it in
 *    the same transaction — a counter that could drift from its own rows would
 *    be a number nobody could recompute.
 *
 * 9. **A review's thread goes with it.** Replies, votes, feedback tags and
 *    reports all `ON DELETE CASCADE` from `reviews`. A reply to a review that
 *    no longer exists is unreadable, and a report of one is a queue item nobody
 *    can act on — the argument `media_reports` already makes.
 *
 * 10. **The aggregate cannot go negative and cannot exceed its own count.**
 *     `rating_sum` is bounded above by `review_count * RATING_CEILING`, which
 *     is what catches a recomputation that added a rating twice. The histogram
 *     is an `integer[]` rather than five columns, because its length is
 *     `review.rating_scale_max` and an operator may raise it to ten.
 *
 * 11. **An editorial slot points at something a curator may pin.**
 *     `CHECK (kind <> 'city' OR location_id IS NOT NULL)`, and a window that
 *     ends after it starts — the `search_featured_slots` shape, because it is
 *     the same editorial idea one section along.
 *
 *     It differs from that table in one place, and the integration suite is
 *     what found it: `location_id` is `ON DELETE **CASCADE**`, not `SET NULL`.
 *     `search_featured_slots` has no `kind` and so no slot that *must* name a
 *     place; here, nulling the column on a `city` slot violates the CHECK, and
 *     PostgreSQL then refuses the **location's** deletion — an editorial pin
 *     blocking a geography edit. Cascading is also the better rule on its own
 *     terms: a slot scoped to a place loses its meaning when the place goes,
 *     and silently widening a city pick to the whole platform is a promotion
 *     nobody chose.
 *
 * ## No foreign key to `users`, on any of the twelve
 *
 * `owner_id`, `user_id`, `added_by`, `author_id`, `reporter_id` and
 * `invited_by` are all account ids, and a `REFERENCES users` would make an
 * erasure's deletion order the database's decision rather than
 * `ErasureService`'s — which deletes PostgreSQL **last**, deliberately, so a
 * failure leaves an account that is still findable. `media`, `profiles` and
 * `businesses` all take the same position for the same reason, and
 * `CollectionDataRightsContributor` / `ReviewDataRightsContributor` are what
 * actually remove these rows.
 *
 * ## No foreign key to the reviewed or saved entity either
 *
 * `(entity_type, entity_id)` is polymorphic across four tables, two of which do
 * not exist yet — `events` is P43 and `groups` is P42. A partial foreign key
 * per type would be four constraints, two of them unwritable today and all four
 * making `modules/content` depend on tables CLAUDE.md forbids it to read.
 * `ContentSubjectRegistry` is where "does this entity exist, and may this person
 * see it" is answered, and an entity type nobody has claimed refuses every
 * write — which is the same failure mode a missing foreign key would give, with
 * a log line naming the module that has to register.
 *
 * **Nothing is seeded.** There is no collection until an account exists and no
 * review until somebody writes one. The twenty `review.*` and `collection.*`
 * config rows arrive through `insertConfigDefaults`, which `pnpm db:seed`
 * applies — no migration of their own, as with every other key.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  COLLECTION_EDITORIAL_KINDS,
  COLLECTION_ENTITY_TYPES,
  COLLECTION_INVITE_STATUSES,
  COLLECTION_KINDS,
  COLLECTION_VISIBILITIES,
  RATING_CEILING,
  RATING_FLOOR,
  REPLY_VISIBILITIES,
  REVIEW_ENTITY_TYPES,
  REVIEW_FEEDBACK_KINDS,
  REVIEW_STATUSES,
} from '@jeiger/contracts';

/** `'business', 'product'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateCollectionsAndReviews1789001500000 implements MigrationInterface {
  name = 'CreateCollectionsAndReviews1789001500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ----------------------------------------------------------- collections */

    await queryRunner.query(`
      CREATE TABLE collections (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id           uuid        NOT NULL,
        kind               text        NOT NULL DEFAULT 'custom',
        name               text        NOT NULL,
        description        text,
        visibility         text        NOT NULL DEFAULT 'private',
        share_slug         text,
        item_count         integer     NOT NULL DEFAULT 0,
        follower_count     integer     NOT NULL DEFAULT 0,
        collaborator_count integer     NOT NULL DEFAULT 0,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT collections_kind_check CHECK (kind IN (${list(COLLECTION_KINDS)})),
        CONSTRAINT collections_visibility_check
          CHECK (visibility IN (${list(COLLECTION_VISIBILITIES)})),
        CONSTRAINT collections_name_check CHECK (length(btrim(name)) > 0),
        -- Property 2.
        CONSTRAINT collections_share_slug_check
          CHECK (share_slug IS NULL OR visibility <> 'private'),
        CONSTRAINT collections_item_count_check CHECK (item_count >= 0),
        CONSTRAINT collections_follower_count_check CHECK (follower_count >= 0),
        CONSTRAINT collections_collaborator_count_check CHECK (collaborator_count >= 0)
      )
    `);

    // Property 1. Partial, so a person may hold many `custom` collections and
    // exactly one of each default.
    await queryRunner.query(
      `CREATE UNIQUE INDEX collections_owner_default_key
         ON collections (owner_id, kind) WHERE kind <> 'custom'`,
    );
    // Property 3.
    await queryRunner.query(
      `CREATE UNIQUE INDEX collections_share_slug_key
         ON collections (share_slug) WHERE share_slug IS NOT NULL`,
    );
    // "My collections", newest first — the list every consumer surface opens with.
    await queryRunner.query(
      `CREATE INDEX collections_owner_idx ON collections (owner_id, created_at DESC)`,
    );
    // The public listing and the editorial console's picker. Partial, because
    // `public` is the small slice.
    await queryRunner.query(
      `CREATE INDEX collections_public_idx
         ON collections (updated_at DESC) WHERE visibility = 'public'`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN collections.kind IS 'COL-1. want_to_go and wishlist are the two the platform creates on registration and a person holds exactly one of; everything else is custom. COL-2 finds "the Wishlist" by this rather than by a name the owner may have changed.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN collections.share_slug IS 'The opaque half of the share URL. Null on a private collection (CHECK), and regenerated rather than reused when a link is revoked — so revocation is real.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE collections IS 'COL-1 saved lists. Feature map §18.'`,
    );

    /* ------------------------------------------------------ collection_items */

    await queryRunner.query(`
      CREATE TABLE collection_items (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        collection_id uuid        NOT NULL,
        entity_type   text        NOT NULL,
        entity_id     uuid        NOT NULL,
        note          text,
        added_by      uuid        NOT NULL,
        position      integer     NOT NULL DEFAULT 0,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        -- Property 4.
        CONSTRAINT collection_items_entity_key UNIQUE (collection_id, entity_type, entity_id),
        CONSTRAINT collection_items_entity_type_check
          CHECK (entity_type IN (${list(COLLECTION_ENTITY_TYPES)})),
        CONSTRAINT collection_items_position_check CHECK (position >= 0),
        CONSTRAINT collection_items_collection_fkey FOREIGN KEY (collection_id)
          REFERENCES collections (id) ON DELETE CASCADE
      )
    `);
    // Reading one collection in its display order.
    await queryRunner.query(
      `CREATE INDEX collection_items_order_idx ON collection_items (collection_id, position, created_at)`,
    );
    // "Which of my collections is this product already in?" — the state the
    // masonry card's wishlist icon renders, and `COL-2`'s gift lookup.
    await queryRunner.query(
      `CREATE INDEX collection_items_entity_idx ON collection_items (entity_type, entity_id)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE collection_items IS 'COL-1 saved entries. (entity_type, entity_id) is polymorphic across businesses, products and events and deliberately carries no foreign key — see the migration header.'`,
    );

    /* ---------------------------------------------- collection_collaborators */

    await queryRunner.query(`
      CREATE TABLE collection_collaborators (
        collection_id uuid        NOT NULL,
        user_id       uuid        NOT NULL,
        status        text        NOT NULL DEFAULT 'pending',
        invited_by    uuid        NOT NULL,
        invited_at    timestamptz NOT NULL DEFAULT now(),
        responded_at  timestamptz,
        CONSTRAINT collection_collaborators_pkey PRIMARY KEY (collection_id, user_id),
        CONSTRAINT collection_collaborators_status_check
          CHECK (status IN (${list(COLLECTION_INVITE_STATUSES)})),
        -- A row that has answered says when. Without this an accepted
        -- invitation with no timestamp would be indistinguishable from a
        -- pending one that somebody had stamped by mistake.
        CONSTRAINT collection_collaborators_responded_check
          CHECK ((status = 'pending') = (responded_at IS NULL)),
        CONSTRAINT collection_collaborators_collection_fkey FOREIGN KEY (collection_id)
          REFERENCES collections (id) ON DELETE CASCADE
      )
    `);
    // "Collections shared with me" — the invitee's side of the relation.
    await queryRunner.query(
      `CREATE INDEX collection_collaborators_user_idx ON collection_collaborators (user_id, status)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE collection_collaborators IS 'COL-1 collaborative collections (feature map §18, "invite/remove"). The owner is collections.owner_id and is never a row here, which is why there is no role column.'`,
    );

    /* ---------------------------------------------------- collection_follows */

    await queryRunner.query(`
      CREATE TABLE collection_follows (
        collection_id uuid        NOT NULL,
        user_id       uuid        NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT collection_follows_pkey PRIMARY KEY (collection_id, user_id),
        CONSTRAINT collection_follows_collection_fkey FOREIGN KEY (collection_id)
          REFERENCES collections (id) ON DELETE CASCADE
      )
    `);
    // "Collections I follow", newest first.
    await queryRunner.query(
      `CREATE INDEX collection_follows_user_idx ON collection_follows (user_id, created_at DESC)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE collection_follows IS 'COL-1 follows (feature map §18, §19 "Follow collections"). P24 owns following a user or a business; this is the collection half, because the row hangs off a collection.'`,
    );

    /* ---------------------------------------------------- collection_reports */

    await queryRunner.query(`
      CREATE TABLE collection_reports (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        collection_id uuid        NOT NULL,
        reporter_id   uuid        NOT NULL,
        reason        text        NOT NULL,
        detail        text,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        -- One person reporting the same collection five times is one report;
        -- updated_at is refreshed instead, so "reported again" is visible.
        CONSTRAINT collection_reports_reporter_key UNIQUE (collection_id, reporter_id),
        CONSTRAINT collection_reports_collection_fkey FOREIGN KEY (collection_id)
          REFERENCES collections (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX collection_reports_created_idx ON collection_reports (created_at)`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN collection_reports.reason IS 'A report_reasons catalogue key. Not a foreign key and not an enum: P16 shipped that catalogue empty, so a constraint would refuse every report — the media_reports position.'`,
    );

    /* -------------------------------------------- collection_editorial_slots */

    await queryRunner.query(`
      CREATE TABLE collection_editorial_slots (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        kind          text        NOT NULL,
        collection_id uuid        NOT NULL,
        location_id   uuid,
        position      integer     NOT NULL DEFAULT 0,
        reason        text        NOT NULL,
        starts_at     timestamptz,
        ends_at       timestamptz,
        created_by    uuid,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT collection_editorial_slots_kind_check
          CHECK (kind IN (${list(COLLECTION_EDITORIAL_KINDS)})),
        CONSTRAINT collection_editorial_slots_position_check CHECK (position >= 0),
        CONSTRAINT collection_editorial_slots_reason_check CHECK (length(btrim(reason)) > 0),
        -- Property 11.
        CONSTRAINT collection_editorial_slots_city_check
          CHECK (kind <> 'city' OR location_id IS NOT NULL),
        CONSTRAINT collection_editorial_slots_window_check
          CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
        -- One collection may hold one slot of a kind in one place. Pinning the
        -- same list twice to the same city is one pin.
        CONSTRAINT collection_editorial_slots_unique_key UNIQUE NULLS NOT DISTINCT
          (kind, collection_id, location_id),
        CONSTRAINT collection_editorial_slots_collection_fkey FOREIGN KEY (collection_id)
          REFERENCES collections (id) ON DELETE CASCADE,
        -- CASCADE, and deliberately not the SET NULL that businesses.location_id
        -- and search_featured_slots both take. Those rows have no notion of a
        -- slot that *must* name a place; this one does, and widening a
        -- city-scoped editorial pick to the whole platform is a promotion
        -- nobody chose. It would also fight the city CHECK above and make
        -- deleting a location fail outright — which is how the integration
        -- suite found this.
        CONSTRAINT collection_editorial_slots_location_fkey FOREIGN KEY (location_id)
          REFERENCES locations (id) ON DELETE CASCADE
      )
    `);
    // "What is featured here, right now" — the consumer read.
    await queryRunner.query(
      `CREATE INDEX collection_editorial_slots_live_idx
         ON collection_editorial_slots (kind, location_id, position)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE collection_editorial_slots IS 'COL-1 featured/city collections and Explore Weekly (feature map §18 row 3). The editorial half; the recommendation engine that row also names is P83.'`,
    );

    /* --------------------------------------------------------------- reviews */

    await queryRunner.query(`
      CREATE TABLE reviews (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        entity_type     text        NOT NULL,
        entity_id       uuid        NOT NULL,
        user_id         uuid        NOT NULL,
        rating          smallint    NOT NULL,
        text            text,
        media_ids       uuid[]      NOT NULL DEFAULT '{}'::uuid[],
        status          text        NOT NULL DEFAULT 'published',
        recommended     boolean     NOT NULL DEFAULT true,
        helpful_count   integer     NOT NULL DEFAULT 0,
        moderation_note text,
        moderated_by    uuid,
        moderated_at    timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        edited_at       timestamptz,
        -- Property 5. The cardinality decision, as a constraint.
        CONSTRAINT reviews_author_key UNIQUE (entity_type, entity_id, user_id),
        CONSTRAINT reviews_entity_type_check
          CHECK (entity_type IN (${list(REVIEW_ENTITY_TYPES)})),
        -- Property 6. Written from the schema's absolute bounds, never from
        -- review.rating_scale_max — see the migration header.
        CONSTRAINT reviews_rating_check
          CHECK (rating BETWEEN ${RATING_FLOOR} AND ${RATING_CEILING}),
        CONSTRAINT reviews_status_check CHECK (status IN (${list(REVIEW_STATUSES)})),
        -- Property 7. Words are optional; blank words are not words.
        CONSTRAINT reviews_text_check CHECK (text IS NULL OR length(btrim(text)) > 0),
        CONSTRAINT reviews_helpful_count_check CHECK (helpful_count >= 0),
        -- A moderated review says who and when. A status of removed with no
        -- moderator is a decision nobody can appeal against.
        CONSTRAINT reviews_moderated_check
          CHECK ((moderated_at IS NULL) = (moderated_by IS NULL))
      )
    `);

    // The entity's review list, in recency order — the default read and the one
    // the aggregate is recomputed from.
    await queryRunner.query(
      `CREATE INDEX reviews_entity_idx ON reviews (entity_type, entity_id, status, created_at DESC)`,
    );
    // "Reviews I have written" — the profile tab, and the erasure sweep.
    await queryRunner.query(`CREATE INDEX reviews_user_idx ON reviews (user_id, created_at DESC)`);
    // The §40 moderation queue: one status, oldest first.
    await queryRunner.query(
      `CREATE INDEX reviews_status_created_idx ON reviews (status, created_at)`,
    );
    // The `default` sort — helpful votes, then recency — over one entity's
    // published reviews. Partial, because nothing else is ever sorted this way.
    await queryRunner.query(
      `CREATE INDEX reviews_helpful_idx
         ON reviews (entity_type, entity_id, helpful_count DESC, created_at DESC)
         WHERE status = 'published'`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN reviews.rating IS 'REV-1 1..review.rating_scale_max. The CHECK is the schema''s absolute bound (1..10) because a CHECK cannot be re-evaluated when the config row changes; ReviewService enforces the configured maximum.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN reviews.text IS 'Nullable: HOME-3''s masonry card sends a rating with no words. review.min_length applies only when text is present.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN reviews.recommended IS 'REV-2''s recommended/not-recommended split, default true. P85 owns the fake-review detector that may set it false; until then every review is recommended, which is the honest state — nothing has assessed it.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN reviews.media_ids IS 'MED-1 media ids whose owner is (review, reviews.id), in display order. This column is the selection and the ordering, not the ownership.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE reviews IS 'REV-1 reviews across businesses, products, events and groups. One per person per entity (reviews_author_key); a second submission is an edit.'`,
    );

    /* --------------------------------------------------------- review_replies */

    await queryRunner.query(`
      CREATE TABLE review_replies (
        id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        review_id  uuid        NOT NULL,
        author_id  uuid        NOT NULL,
        visibility text        NOT NULL,
        body       text        NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        edited_at  timestamptz,
        CONSTRAINT review_replies_visibility_check
          CHECK (visibility IN (${list(REPLY_VISIBILITIES)})),
        CONSTRAINT review_replies_body_check CHECK (length(btrim(body)) > 0),
        -- Property 9.
        CONSTRAINT review_replies_review_fkey FOREIGN KEY (review_id)
          REFERENCES reviews (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX review_replies_review_idx ON review_replies (review_id, created_at)`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN review_replies.visibility IS 'REV-1 public/private owner reply. A private reply is readable by its author, the review''s author and a moderator, and is not a DM — SOC-1 conversations are P24''s.'`,
    );

    /* ----------------------------------------------------------- review_votes */

    await queryRunner.query(`
      CREATE TABLE review_votes (
        review_id  uuid        NOT NULL,
        user_id    uuid        NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        -- Property 8.
        CONSTRAINT review_votes_pkey PRIMARY KEY (review_id, user_id),
        CONSTRAINT review_votes_review_fkey FOREIGN KEY (review_id)
          REFERENCES reviews (id) ON DELETE CASCADE
      )
    `);
    // The erasure sweep, and "which of these have I already found helpful"
    // when a page of reviews is rendered.
    await queryRunner.query(`CREATE INDEX review_votes_user_idx ON review_votes (user_id)`);
    await queryRunner.query(
      `COMMENT ON TABLE review_votes IS 'REV-1 helpful votes (feature map §16, "useful/helpful votes"). reviews.helpful_count is maintained from these rows in the same transaction, so it can always be recomputed.'`,
    );

    /* -------------------------------------------------------- review_feedback */

    await queryRunner.query(`
      CREATE TABLE review_feedback (
        review_id uuid NOT NULL,
        kind      text NOT NULL,
        key       text NOT NULL,
        CONSTRAINT review_feedback_pkey PRIMARY KEY (review_id, kind, key),
        CONSTRAINT review_feedback_kind_check CHECK (kind IN (${list(REVIEW_FEEDBACK_KINDS)})),
        CONSTRAINT review_feedback_review_fkey FOREIGN KEY (review_id)
          REFERENCES reviews (id) ON DELETE CASCADE
      )
    `);
    // "How many people said the music was too loud" — feature map §16's review
    // analytics, and the `feedbackKey` filter. A `text[]` column on `reviews`
    // would need a GIN index to answer either and could not be grouped.
    await queryRunner.query(`CREATE INDEX review_feedback_key_idx ON review_feedback (kind, key)`);
    await queryRunner.query(
      `COMMENT ON TABLE review_feedback IS 'REV-1 "what people liked / went wrong" tags (feature map §16). key is a review_liked / review_went_wrong catalog_items key; not a foreign key, because both catalogues ship empty.'`,
    );

    /* --------------------------------------------------------- review_reports */

    await queryRunner.query(`
      CREATE TABLE review_reports (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        review_id   uuid        NOT NULL,
        reply_id    uuid,
        reporter_id uuid        NOT NULL,
        reason      text        NOT NULL,
        detail      text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        -- Feature map §16 is "Report review / **response**", so one table with
        -- an optional reply. NULLS NOT DISTINCT is what makes "this person
        -- already reported the review itself" a conflict rather than an
        -- unbounded number of identical rows — the default NULLS DISTINCT
        -- would treat every null reply_id as unique.
        CONSTRAINT review_reports_reporter_key UNIQUE NULLS NOT DISTINCT
          (review_id, reply_id, reporter_id),
        CONSTRAINT review_reports_review_fkey FOREIGN KEY (review_id)
          REFERENCES reviews (id) ON DELETE CASCADE,
        CONSTRAINT review_reports_reply_fkey FOREIGN KEY (reply_id)
          REFERENCES review_replies (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX review_reports_created_idx ON review_reports (created_at)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE review_reports IS 'REV-1 reports (feature map §16, "Report review / response"). P25 owns the case; this is the raw report, the media_reports split.'`,
    );

    /* ------------------------------------------------------ review_aggregates */

    await queryRunner.query(`
      CREATE TABLE review_aggregates (
        entity_type       text        NOT NULL,
        entity_id         uuid        NOT NULL,
        review_count      integer     NOT NULL DEFAULT 0,
        rating_sum        integer     NOT NULL DEFAULT 0,
        histogram         integer[]   NOT NULL DEFAULT '{}'::integer[],
        recommended_count integer     NOT NULL DEFAULT 0,
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT review_aggregates_pkey PRIMARY KEY (entity_type, entity_id),
        CONSTRAINT review_aggregates_entity_type_check
          CHECK (entity_type IN (${list(REVIEW_ENTITY_TYPES)})),
        CONSTRAINT review_aggregates_count_check CHECK (review_count >= 0),
        CONSTRAINT review_aggregates_recommended_check
          CHECK (recommended_count >= 0 AND recommended_count <= review_count),
        -- Property 10. The upper bound is what catches a recomputation that
        -- counted a rating twice; the lower one catches a subtraction that ran
        -- without its addition.
        CONSTRAINT review_aggregates_sum_check
          CHECK (rating_sum >= review_count * ${RATING_FLOOR}
                 AND rating_sum <= review_count * ${RATING_CEILING})
      )
    `);
    await queryRunner.query(
      `COMMENT ON COLUMN review_aggregates.rating_sum IS 'REV-1. A sum and a count rather than a stored average: recomputing from the sum is exact, where repeatedly re-averaging a rounded number is not. visibleAggregate() in @jeiger/contracts applies review.min_reviews_for_display to the pair.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN review_aggregates.histogram IS 'Counts for ratings 1..review.rating_scale_max, index 0 being a rating of 1. An array rather than five columns, because an operator may raise the scale to ten.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE review_aggregates IS 'REV-1 materialised per-entity rating, recomputed in the same transaction as the review write so a card never reads a stale average.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Newest first, and everything that references a table before it.
    await queryRunner.query(`DROP TABLE IF EXISTS review_aggregates`);
    await queryRunner.query(`DROP TABLE IF EXISTS review_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS review_feedback`);
    await queryRunner.query(`DROP TABLE IF EXISTS review_votes`);
    await queryRunner.query(`DROP TABLE IF EXISTS review_replies`);
    await queryRunner.query(`DROP TABLE IF EXISTS reviews`);
    await queryRunner.query(`DROP TABLE IF EXISTS collection_editorial_slots`);
    await queryRunner.query(`DROP TABLE IF EXISTS collection_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS collection_follows`);
    await queryRunner.query(`DROP TABLE IF EXISTS collection_collaborators`);
    await queryRunner.query(`DROP TABLE IF EXISTS collection_items`);
    await queryRunner.query(`DROP TABLE IF EXISTS collections`);
  }
}
