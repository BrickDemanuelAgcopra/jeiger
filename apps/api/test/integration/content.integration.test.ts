/* oxlint-disable no-await-in-loop -- every loop here writes to PostgreSQL, most
   of them inside one transaction and all of them over a pool of five. Fanning
   them out would issue concurrent statements against rows the same transaction
   already holds locks on, and would make the ordering the sorts and the
   counters are asserted against nondeterministic. */
/**
 * Collections and reviews against a real PostgreSQL (`COL-1`, `REV-1`).
 *
 * Everything here is something a fake cannot prove, which is what decides what
 * is in this file and what is in `test/modules/content/`:
 *
 * 1. **The migration's own properties** — the eleven its header numbers. A
 *    constraint either refuses or it does not, and only PostgreSQL can say. Two
 *    of them are the foundation of features asserted elsewhere: the partial
 *    unique index that makes the `user.registered` handler safe to redeliver,
 *    and the one-review-per-person index that makes the average an average over
 *    people.
 * 2. **`recomputeAggregate`**, which is one statement with a `generate_series`,
 *    a `LEFT JOIN LATERAL` and an `array_agg` — exactly the sort of SQL that
 *    reads correct and is not. Its idempotency is the safety property the whole
 *    aggregate design rests on.
 * 3. **`UNIQUE NULLS NOT DISTINCT`**, whose entire point is that PostgreSQL's
 *    *default* behaviour would let one person report the same review an
 *    unbounded number of times. A fake would enforce whichever semantics it was
 *    written with.
 * 4. **The cascades**, which are the database deleting rows this code never
 *    names.
 * 5. **`liveSlots`**, for the reason the P21 self-review recorded about
 *    `FeaturedSlotService`: a unit test over a fake repository cannot tell a
 *    predicate that matches everything from one that matches nothing.
 *
 * The schema is built once and rows are truncated between tests, the
 * arrangement `business.integration.test.ts` explains.
 */

import { DataSource, type QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { AddEmailChangeTokens1789002100000 } from '../../src/migrations/1789002100000-AddEmailChangeTokens.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { CreateProductTables1789001300000 } from '../../src/migrations/1789001300000-CreateProductTables.js';
import { CreateSearchTables1789001400000 } from '../../src/migrations/1789001400000-CreateSearchTables.js';
import { CreateCollectionsAndReviews1789001500000 } from '../../src/migrations/1789001500000-CreateCollectionsAndReviews.js';
import { CollectionItemVariant1789018230000 } from '../../src/migrations/1789018230000-CollectionItemVariant.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { CreateReviewRecognition1789006900000 } from '../../src/migrations/1789006900000-CreateReviewRecognition.js';
import { CollectionStore } from '../../src/modules/content/collections/collection.store.js';
import { ReviewAggregateService } from '../../src/modules/content/reviews/review-aggregate.service.js';
import { ReviewRecommendationService } from '../../src/modules/content/reviews/recognition/review-recommendation.service.js';
import { ReviewStore } from '../../src/modules/content/reviews/review.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const COUNTRY = 'cccccccc-0000-4000-8000-00000000000a';
const CITY = 'cccccccc-0000-4000-8000-00000000000c';
const OTHER_CITY = 'cccccccc-0000-4000-8000-00000000000d';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';
const BUSINESS = '55555555-5555-4555-8555-555555555555';
const PRODUCT = '66666666-6666-4666-8666-666666666666';
/** A third reviewable entity, for P85c's first-to-review and pool assertions. */
const OTHER_ENTITY = '77777777-7777-4777-8777-777777777777';
const SCALE = 5;

/** The message of a constraint violation, or `''` when the write succeeded. */
async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    return (error as QueryFailedError).message;
  }
}

describe('collections and reviews', () => {
  let dataSource: DataSource;
  let collections: CollectionStore;
  let reviews: ReviewStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      // P30 gives `user_tokens` its payload columns, which the `UserToken`
      // entity now declares — a chain that stops short fails on the first
      // `issue()` with "column payload_encrypted does not exist".
      await new AddEmailChangeTokens1789002100000().up(runner);
      await new CreateBusinessTables1789001200000().up(runner);
      // P82 · `PAGE-1`: `BusinessRow` declares `logo_media_id`, `cta_json` and
      // `slideshow_media_ids`, so a suite that maps the entity needs the columns
      // whether or not it reads them (the P69 rule — nine suites needed it then).
      await new CreateBusinessPageUpgrades1789006300000().up(runner);
      await new CreateProductTables1789001300000().up(runner);
      await new CreateSearchTables1789001400000().up(runner);
      await new CreateCollectionsAndReviews1789001500000().up(runner);
      await new CollectionItemVariant1789018230000().up(runner);
      // P85c · `REV-2`, `REV-3`: the four `recommendation_*` columns the
      // `ReviewRow` entity now declares and the `review_of_the_day` table — a
      // suite that maps the entity needs the columns whether or not it reads
      // them (the P69 rule).
      await new CreateReviewRecognition1789006900000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE collections, review_aggregates, review_of_the_day, reviews, collection_editorial_slots CASCADE',
    );
    await dataSource.query('DELETE FROM locations');

    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code) VALUES ($1, 'country', 'United Kingdom', 'united-kingdom', 'GB')`,
      [COUNTRY],
    );
    for (const [id, name, slug] of [
      [CITY, 'London', 'london'],
      [OTHER_CITY, 'Bristol', 'bristol'],
    ] as const) {
      await dataSource.query(
        `INSERT INTO locations (id, kind, parent_id, name, slug) VALUES ($1, 'city', $2, $3, $4)`,
        [id, COUNTRY, name, slug],
      );
    }

    collections = new CollectionStore(dataSource);
    reviews = new ReviewStore(dataSource);
  });

  /* ------------------------------------------------------------ collections */

  describe('the migration’s collection properties', () => {
    it('gives an account exactly one of each default kind (property 1)', async () => {
      // The partial unique index, which is what makes the `user.registered`
      // handler safe to redeliver — ADR-003 makes every consumer at-least-once,
      // so the handler *will* run twice.
      expect(await collections.ensureDefaults(OWNER, 'private')).toBe(2);
      expect(await collections.ensureDefaults(OWNER, 'private')).toBe(0);
      expect(await collections.ensureDefaults(OWNER, 'private')).toBe(0);

      const owned = await collections.listOwned(OWNER);
      expect(owned.map((row) => row.kind)).toEqual(['want_to_go', 'wishlist']);

      // And a second insert of one default is refused outright, not silently
      // ignored by some service rule.
      const message = await refusal(async () =>
        dataSource.query(
          `INSERT INTO collections (owner_id, kind, name) VALUES ($1, 'wishlist', 'Second')`,
          [OWNER],
        ),
      );
      expect(message).toContain('collections_owner_default_key');
    });

    it('leaves `custom` unconstrained, so a person may hold many', async () => {
      for (const name of ['Lisbon', 'Porto', 'Faro']) {
        await collections.create({
          ownerId: OWNER,
          kind: 'custom',
          name,
          description: null,
          visibility: 'private',
          shareSlug: null,
        });
      }
      expect(await collections.countCustom(OWNER)).toBe(3);
    });

    it('refuses a share link on a private collection (property 2)', async () => {
      const message = await refusal(async () =>
        dataSource.query(
          `INSERT INTO collections (owner_id, name, visibility, share_slug)
           VALUES ($1, 'Nope', 'private', 'aaaaaaaa11111111')`,
          [OWNER],
        ),
      );
      expect(message).toContain('collections_share_slug_check');
    });

    it('refuses two collections at one share link (property 3)', async () => {
      const slug = CollectionStore.mintShareSlug();
      await collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name: 'First',
        description: null,
        visibility: 'unlisted',
        shareSlug: slug,
      });

      const message = await refusal(async () =>
        collections.create({
          ownerId: OTHER,
          kind: 'custom',
          name: 'Second',
          description: null,
          visibility: 'unlisted',
          shareSlug: slug,
        }),
      );
      expect(message).toContain('collections_share_slug_key');
    });

    it('lets many private collections have no slug, which the unique index must allow', async () => {
      // A non-partial unique index would refuse the second null.
      for (const name of ['One', 'Two']) {
        await collections.create({
          ownerId: OWNER,
          kind: 'custom',
          name,
          description: null,
          visibility: 'private',
          shareSlug: null,
        });
      }
      expect(await collections.countCustom(OWNER)).toBe(2);
    });

    it('refuses a blank name and an unknown kind or visibility', async () => {
      expect(
        await refusal(async () =>
          dataSource.query(`INSERT INTO collections (owner_id, name) VALUES ($1, '   ')`, [OWNER]),
        ),
      ).toContain('collections_name_check');

      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO collections (owner_id, name, kind) VALUES ($1, 'X', 'favourites')`,
            [OWNER],
          ),
        ),
      ).toContain('collections_kind_check');

      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO collections (owner_id, name, visibility) VALUES ($1, 'X', 'secret')`,
            [OWNER],
          ),
        ),
      ).toContain('collections_visibility_check');
    });

    it('saves the same thing once per collection (property 4)', async () => {
      const collection = await collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name: 'Lisbon',
        description: null,
        visibility: 'private',
        shareSlug: null,
      });

      const first = await dataSource.transaction(async (manager) =>
        collections.addItem(
          {
            collectionId: collection.id,
            entityType: 'product',
            entityId: PRODUCT,
            note: null,
            addedBy: OWNER,
          },
          manager,
        ),
      );
      const second = await dataSource.transaction(async (manager) =>
        collections.addItem(
          {
            collectionId: collection.id,
            entityType: 'product',
            entityId: PRODUCT,
            note: null,
            addedBy: OWNER,
          },
          manager,
        ),
      );

      expect(first).not.toBeNull();
      // `ON CONFLICT DO NOTHING`: the second insert wrote nothing, so the
      // counter did not move either.
      expect(second).toBeNull();
      expect(await collections.countItems(collection.id)).toBe(1);
      expect((await collections.require(collection.id)).itemCount).toBe(1);
    });

    it('refuses a counter below zero rather than clamping it', async () => {
      // A `CHECK (>= 0)` turns a decrement bug into a failed transaction rather
      // than a silently clamped number nobody investigates.
      const collection = await collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name: 'Lisbon',
        description: null,
        visibility: 'private',
        shareSlug: null,
      });

      const message = await refusal(async () =>
        dataSource.query('UPDATE collections SET item_count = item_count - 1 WHERE id = $1', [
          collection.id,
        ]),
      );
      expect(message).toContain('collections_item_count_check');
    });

    it('keeps a collaborator’s answer and its timestamp together', async () => {
      const collection = await collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name: 'Lisbon',
        description: null,
        visibility: 'private',
        shareSlug: null,
      });

      const message = await refusal(async () =>
        dataSource.query(
          `INSERT INTO collection_collaborators (collection_id, user_id, status, invited_by, responded_at)
           VALUES ($1, $2, 'pending', $3, now())`,
          [collection.id, OTHER, OWNER],
        ),
      );
      expect(message).toContain('collection_collaborators_responded_check');
    });

    it('takes items, collaborators, follows and reports with the collection', async () => {
      const collection = await collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name: 'Lisbon',
        description: null,
        visibility: 'public',
        shareSlug: null,
      });

      await dataSource.transaction(async (manager) => {
        await collections.addItem(
          {
            collectionId: collection.id,
            entityType: 'product',
            entityId: PRODUCT,
            note: null,
            addedBy: OWNER,
          },
          manager,
        );
        await collections.upsertCollaborator(
          { collectionId: collection.id, userId: OTHER, invitedBy: OWNER },
          manager,
        );
        await collections.follow(collection.id, THIRD, manager);
      });
      await collections.upsertReport({
        collectionId: collection.id,
        reporterId: THIRD,
        reason: 'spam',
        detail: null,
      });

      await collections.delete(collection.id);

      for (const table of [
        'collection_items',
        'collection_collaborators',
        'collection_follows',
        'collection_reports',
      ]) {
        const rows = (await dataSource.query(`SELECT count(*)::int AS n FROM ${table}`)) as {
          n: number;
        }[];
        expect(rows[0]?.n, table).toBe(0);
      }
    });

    it('records one report per person and refreshes it rather than adding a second', async () => {
      const collection = await collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name: 'Lisbon',
        description: null,
        visibility: 'public',
        shareSlug: null,
      });

      await collections.upsertReport({
        collectionId: collection.id,
        reporterId: THIRD,
        reason: 'spam',
        detail: null,
      });
      await collections.upsertReport({
        collectionId: collection.id,
        reporterId: THIRD,
        reason: 'off-topic',
        detail: 'nothing to do with food',
      });

      const rows = (await dataSource.query(
        'SELECT reason, detail, created_at, updated_at FROM collection_reports',
      )) as { reason: string; detail: string; created_at: Date; updated_at: Date }[];
      expect(rows).toHaveLength(1);
      expect(rows[0]?.reason).toBe('off-topic');
      // "Reported again after the last review" stays visible.
      expect(rows[0]?.updated_at.getTime()).toBeGreaterThanOrEqual(
        rows[0]?.created_at.getTime() ?? 0,
      );
    });
  });

  describe('editorial slots', () => {
    async function publicCollection(name = 'Best coffee') {
      return collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name,
        description: null,
        visibility: 'public',
        shareSlug: null,
      });
    }

    async function pin(
      collectionId: string,
      overrides: Partial<{
        kind: string;
        locationId: string | null;
        startsAt: Date | null;
        endsAt: Date | null;
        position: number;
      }> = {},
    ) {
      return dataSource.transaction(async (manager) =>
        collections.createSlot(
          {
            kind: (overrides.kind ?? 'featured') as 'featured',
            collectionId,
            locationId: overrides.locationId ?? null,
            position: overrides.position ?? 0,
            reason: 'Editors’ pick',
            startsAt: overrides.startsAt ?? null,
            endsAt: overrides.endsAt ?? null,
            createdBy: OWNER,
          },
          manager,
        ),
      );
    }

    it('requires a city for a city slot (property 11)', async () => {
      const collection = await publicCollection();
      const message = await refusal(async () => pin(collection.id, { kind: 'city' }));
      expect(message).toContain('collection_editorial_slots_city_check');

      await expect(pin(collection.id, { kind: 'city', locationId: CITY })).resolves.toBeDefined();
    });

    it('refuses a window that ends before it starts', async () => {
      const collection = await publicCollection();
      const message = await refusal(async () =>
        pin(collection.id, {
          startsAt: new Date('2026-03-02T00:00:00Z'),
          endsAt: new Date('2026-03-01T00:00:00Z'),
        }),
      );
      expect(message).toContain('collection_editorial_slots_window_check');
    });

    it('pins one collection to one place once, treating two nulls as the same global slot', async () => {
      // `NULLS NOT DISTINCT`: the default would let the same list be pinned
      // globally an unbounded number of times.
      const collection = await publicCollection();
      await pin(collection.id);

      const message = await refusal(async () => pin(collection.id));
      expect(message).toContain('collection_editorial_slots_unique_key');

      // A different city is a different slot, and so is a different kind.
      await expect(pin(collection.id, { locationId: CITY })).resolves.toBeDefined();
      await expect(pin(collection.id, { kind: 'explore_weekly' })).resolves.toBeDefined();
    });

    it('takes a place-scoped slot with its place, and never blocks the place’s deletion', async () => {
      // `SET NULL` here would violate the city CHECK and make PostgreSQL refuse
      // the *location's* deletion — an editorial pin blocking a geography edit.
      // This test is what found that. Cascading is also the better rule: a slot
      // scoped to a place loses its meaning when the place goes.
      const scoped = await publicCollection('Scoped');
      const global = await publicCollection('Global');
      const cityScoped = await pin(scoped.id, { kind: 'city', locationId: OTHER_CITY });
      const featuredThere = await pin(scoped.id, { locationId: OTHER_CITY });
      const everywhere = await pin(global.id);

      await expect(
        dataSource.query('DELETE FROM locations WHERE id = $1', [OTHER_CITY]),
      ).resolves.toBeDefined();

      expect(await collections.slotById(cityScoped.id)).toBeNull();
      expect(await collections.slotById(featuredThere.id)).toBeNull();
      // A slot that named no place is untouched.
      expect(await collections.slotById(everywhere.id)).not.toBeNull();
    });

    it('answers liveSlots with the global ones as well as this place’s', async () => {
      // The predicate a unit test over a fake repository cannot tell from one
      // that matches everything — the P21 self-review's finding about
      // `FeaturedSlotService`, one section along.
      const global = await publicCollection('Global');
      const here = await publicCollection('Here');
      const elsewhere = await publicCollection('Elsewhere');
      await pin(global.id, { position: 0 });
      await pin(here.id, { locationId: CITY, position: 1 });
      await pin(elsewhere.id, { locationId: OTHER_CITY, position: 2 });

      const live = await collections.liveSlots('featured', CITY, new Date());
      expect(live.map((slot) => slot.collectionId)).toEqual([global.id, here.id]);
    });

    it('honours both ends of the window, and an open one', async () => {
      const past = await publicCollection('Past');
      const future = await publicCollection('Future');
      const open = await publicCollection('Open');
      const now = new Date('2026-06-01T12:00:00Z');

      await pin(past.id, { endsAt: new Date('2026-05-01T00:00:00Z') });
      await pin(future.id, { startsAt: new Date('2026-07-01T00:00:00Z') });
      await pin(open.id);

      const live = await collections.liveSlots('featured', null, now);
      expect(live.map((slot) => slot.collectionId)).toEqual([open.id]);
    });

    it('takes a slot with its collection', async () => {
      const collection = await publicCollection();
      const slot = await pin(collection.id);
      await collections.delete(collection.id);
      expect(await collections.slotById(slot.id)).toBeNull();
    });
  });

  describe('the erasure sweep', () => {
    it('removes what a person owns and contributed, and recounts what survives', async () => {
      const mine = await collections.create({
        ownerId: OWNER,
        kind: 'custom',
        name: 'Mine',
        description: null,
        visibility: 'public',
        shareSlug: null,
      });
      const theirs = await collections.create({
        ownerId: OTHER,
        kind: 'custom',
        name: 'Theirs',
        description: null,
        visibility: 'public',
        shareSlug: null,
      });

      await dataSource.transaction(async (manager) => {
        // Their list, my contribution.
        await collections.addItem(
          {
            collectionId: theirs.id,
            entityType: 'product',
            entityId: PRODUCT,
            note: 'good one',
            addedBy: OWNER,
          },
          manager,
        );
        await collections.addItem(
          {
            collectionId: theirs.id,
            entityType: 'business',
            entityId: BUSINESS,
            note: null,
            addedBy: OTHER,
          },
          manager,
        );
        await collections.upsertCollaborator(
          { collectionId: theirs.id, userId: OWNER, invitedBy: OTHER },
          manager,
        );
        await collections.setCollaboratorStatus(theirs.id, OWNER, 'accepted', manager);
        await collections.follow(theirs.id, OWNER, manager);
      });

      expect((await collections.require(theirs.id)).itemCount).toBe(2);
      expect((await collections.require(theirs.id)).collaboratorCount).toBe(1);
      expect((await collections.require(theirs.id)).followerCount).toBe(1);

      const removed = await dataSource.transaction(async (manager) =>
        collections.eraseFor(OWNER, manager),
      );

      expect(removed).toEqual({
        collections: 1,
        collection_items: 1,
        collection_collaborators: 1,
        collection_follows: 1,
        collection_reports: 0,
      });
      expect(await collections.findById(mine.id)).toBeNull();

      // Their list survives, without this person's entry, and its counters are
      // recomputed from the rows rather than decremented.
      const survivor = await collections.require(theirs.id);
      expect(survivor.itemCount).toBe(1);
      expect(survivor.collaboratorCount).toBe(0);
      expect(survivor.followerCount).toBe(0);
      expect((await collections.listItems(theirs.id)).map((item) => item.entityType)).toEqual([
        'business',
      ]);
    });

    it('is idempotent, so a redelivered erasure succeeds with nothing left to do', async () => {
      await collections.ensureDefaults(OWNER, 'private');

      const first = await dataSource.transaction(async (manager) =>
        collections.eraseFor(OWNER, manager),
      );
      const second = await dataSource.transaction(async (manager) =>
        collections.eraseFor(OWNER, manager),
      );

      expect(first['collections']).toBe(2);
      expect(second['collections']).toBe(0);
    });
  });

  /* ---------------------------------------------------------------- reviews */

  describe('the migration’s review properties', () => {
    it('allows one review per person per entity (property 5)', async () => {
      await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId: OWNER,
            rating: 4,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );

      const message = await refusal(async () =>
        dataSource.transaction(async (manager) =>
          reviews.create(
            {
              entityType: 'business',
              entityId: BUSINESS,
              userId: OWNER,
              rating: 1,
              text: null,
              mediaIds: [],
              status: 'published',
            },
            manager,
          ),
        ),
      );
      expect(message).toContain('reviews_author_key');

      // A different person, and the same person on a different entity, are both
      // fine — the index is on the triple.
      await expect(
        dataSource.transaction(async (manager) =>
          reviews.create(
            {
              entityType: 'business',
              entityId: BUSINESS,
              userId: OTHER,
              rating: 5,
              text: null,
              mediaIds: [],
              status: 'published',
            },
            manager,
          ),
        ),
      ).resolves.toBeDefined();
      await expect(
        dataSource.transaction(async (manager) =>
          reviews.create(
            {
              entityType: 'product',
              entityId: PRODUCT,
              userId: OWNER,
              rating: 5,
              text: null,
              mediaIds: [],
              status: 'published',
            },
            manager,
          ),
        ),
      ).resolves.toBeDefined();
    });

    it('bounds a rating by the schema’s range, not by the configured scale (property 6)', async () => {
      // The CHECK is 1..10 so raising `review.rating_scale_max` needs no
      // migration; `ReviewService` enforces the configured maximum.
      for (const rating of [0, 11, -1]) {
        expect(
          await refusal(async () =>
            dataSource.query(
              `INSERT INTO reviews (entity_type, entity_id, user_id, rating) VALUES ('business', $1, $2, $3)`,
              [BUSINESS, OWNER, rating],
            ),
          ),
          String(rating),
        ).toContain('reviews_rating_check');
      }

      await expect(
        dataSource.query(
          `INSERT INTO reviews (entity_type, entity_id, user_id, rating) VALUES ('business', $1, $2, 10)`,
          [BUSINESS, OWNER],
        ),
      ).resolves.toBeDefined();
    });

    it('takes a rating with no words and refuses blank ones (property 7)', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO reviews (entity_type, entity_id, user_id, rating, text) VALUES ('business', $1, $2, 4, NULL)`,
          [BUSINESS, OWNER],
        ),
      ).resolves.toBeDefined();

      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO reviews (entity_type, entity_id, user_id, rating, text) VALUES ('business', $1, $2, 4, '   ')`,
            [BUSINESS, OTHER],
          ),
        ),
      ).toContain('reviews_text_check');
    });

    it('keeps a moderation decision and its author together', async () => {
      expect(
        await refusal(async () =>
          dataSource.query(
            `INSERT INTO reviews (entity_type, entity_id, user_id, rating, status, moderated_at)
             VALUES ('business', $1, $2, 1, 'removed', now())`,
            [BUSINESS, OWNER],
          ),
        ),
      ).toContain('reviews_moderated_check');
    });

    it('counts one helpful vote per person and takes the thread with the review (properties 8, 9)', async () => {
      const review = await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId: OWNER,
            rating: 4,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );

      const counts = await dataSource.transaction(async (manager) => [
        await reviews.addVote(review.id, OTHER, manager),
        await reviews.addVote(review.id, OTHER, manager),
        await reviews.addVote(review.id, THIRD, manager),
      ]);
      expect(counts).toEqual([1, 1, 2]);

      const reply = await dataSource.transaction(async (manager) =>
        reviews.createReply(
          { reviewId: review.id, authorId: THIRD, visibility: 'public', body: 'Sorry about that.' },
          manager,
        ),
      );
      await dataSource.transaction(async (manager) =>
        reviews.setFeedback(review.id, [{ kind: 'liked', key: 'friendly-staff' }], manager),
      );
      await reviews.upsertReport({
        reviewId: review.id,
        replyId: reply.id,
        reporterId: OTHER,
        reason: 'spam',
        detail: null,
      });

      await dataSource.transaction(async (manager) => reviews.delete(review.id, manager));

      for (const table of ['review_votes', 'review_replies', 'review_feedback', 'review_reports']) {
        const rows = (await dataSource.query(`SELECT count(*)::int AS n FROM ${table}`)) as {
          n: number;
        }[];
        expect(rows[0]?.n, table).toBe(0);
      }
    });

    it('takes a report with its reply when only the reply is deleted', async () => {
      const review = await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId: OWNER,
            rating: 4,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );
      const reply = await dataSource.transaction(async (manager) =>
        reviews.createReply(
          { reviewId: review.id, authorId: THIRD, visibility: 'public', body: 'Sorry.' },
          manager,
        ),
      );
      await reviews.upsertReport({
        reviewId: review.id,
        replyId: reply.id,
        reporterId: OTHER,
        reason: 'spam',
        detail: null,
      });

      await dataSource.transaction(async (manager) => reviews.deleteReply(reply.id, manager));
      expect(await reviews.reportCount(review.id)).toBe(0);
      // The review itself is untouched.
      expect(await reviews.findById(review.id)).not.toBeNull();
    });

    it('treats two null reply ids as the same report target (NULLS NOT DISTINCT)', async () => {
      // The whole point of the modifier: PostgreSQL's default would let one
      // person report the same review an unbounded number of times, and each of
      // those would be a queue item for one complaint.
      const review = await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId: OWNER,
            rating: 1,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );

      await reviews.upsertReport({
        reviewId: review.id,
        replyId: null,
        reporterId: OTHER,
        reason: 'spam',
        detail: null,
      });
      await reviews.upsertReport({
        reviewId: review.id,
        replyId: null,
        reporterId: OTHER,
        reason: 'abuse',
        detail: null,
      });

      expect(await reviews.reportCount(review.id)).toBe(1);
      const rows = (await dataSource.query('SELECT reason FROM review_reports')) as {
        reason: string;
      }[];
      expect(rows[0]?.reason).toBe('abuse');
    });

    it('bounds the aggregate by its own count (property 10)', async () => {
      await dataSource.query(
        `INSERT INTO review_aggregates (entity_type, entity_id, review_count, rating_sum)
         VALUES ('business', $1, 2, 8)`,
        [BUSINESS],
      );

      // A sum a recomputation doubled.
      expect(
        await refusal(async () =>
          dataSource.query('UPDATE review_aggregates SET rating_sum = 21 WHERE entity_id = $1', [
            BUSINESS,
          ]),
        ),
      ).toContain('review_aggregates_sum_check');

      // And a subtraction that ran without its addition.
      expect(
        await refusal(async () =>
          dataSource.query('UPDATE review_aggregates SET rating_sum = 1 WHERE entity_id = $1', [
            BUSINESS,
          ]),
        ),
      ).toContain('review_aggregates_sum_check');

      expect(
        await refusal(async () =>
          dataSource.query(
            'UPDATE review_aggregates SET recommended_count = 3 WHERE entity_id = $1',
            [BUSINESS],
          ),
        ),
      ).toContain('review_aggregates_recommended_check');
    });
  });

  describe('recomputeAggregate', () => {
    async function write(userId: string, rating: number, status = 'published') {
      return dataSource.transaction(async (manager) => {
        const review = await reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId,
            rating,
            text: null,
            mediaIds: [],
            status: status as 'published',
          },
          manager,
        );
        await reviews.recomputeAggregate('business', BUSINESS, SCALE, manager);
        return review;
      });
    }

    it('builds the sum, the count, the histogram and the recommended tally from one scan', async () => {
      await write(OWNER, 5);
      await write(OTHER, 3);
      await write(THIRD, 5);

      const aggregate = await reviews.aggregate('business', BUSINESS);
      expect(aggregate).toMatchObject({
        reviewCount: 3,
        ratingSum: 13,
        recommendedCount: 3,
        // Index 0 is a rating of 1. A bucket per point on the configured scale,
        // even where no review has that rating.
        histogram: [0, 0, 1, 0, 2],
      });
    });

    it('is idempotent, so a retried transaction cannot double a rating', async () => {
      await write(OWNER, 4);

      await dataSource.transaction(async (manager) => {
        await reviews.recomputeAggregate('business', BUSINESS, SCALE, manager);
        await reviews.recomputeAggregate('business', BUSINESS, SCALE, manager);
        await reviews.recomputeAggregate('business', BUSINESS, SCALE, manager);
      });

      expect(await reviews.aggregate('business', BUSINESS)).toMatchObject({
        reviewCount: 1,
        ratingSum: 4,
      });
    });

    it('counts only published reviews', async () => {
      await write(OWNER, 5);
      await write(OTHER, 1, 'pending');
      await write(THIRD, 1, 'removed');

      expect(await reviews.aggregate('business', BUSINESS)).toMatchObject({
        reviewCount: 1,
        ratingSum: 5,
        histogram: [0, 0, 0, 0, 1],
      });
    });

    it('writes a zeroed row with a full-width histogram for an entity whose reviews all went', async () => {
      const review = await write(OWNER, 5);
      await dataSource.transaction(async (manager) => {
        await reviews.delete(review.id, manager);
        await reviews.recomputeAggregate('business', BUSINESS, SCALE, manager);
      });

      // Zero, not absent, and not a histogram with holes in it — a consumer
      // indexing defensively is a consumer that will get it wrong once.
      expect(await reviews.aggregate('business', BUSINESS)).toMatchObject({
        reviewCount: 0,
        ratingSum: 0,
        recommendedCount: 0,
        histogram: [0, 0, 0, 0, 0],
      });
    });

    it('produces a histogram as wide as the configured scale', async () => {
      await write(OWNER, 5);
      await dataSource.transaction(async (manager) =>
        reviews.recomputeAggregate('business', BUSINESS, 10, manager),
      );
      expect((await reviews.aggregate('business', BUSINESS))?.histogram).toHaveLength(10);
    });

    it('separates entities of the same id but different type', async () => {
      // `(entity_type, entity_id)` is the key. A business and a product could
      // share an id only by accident, but the aggregate must not merge them.
      await write(OWNER, 5);
      await dataSource.transaction(async (manager) => {
        await reviews.create(
          {
            entityType: 'product',
            entityId: BUSINESS,
            userId: OWNER,
            rating: 1,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        );
        await reviews.recomputeAggregate('product', BUSINESS, SCALE, manager);
      });

      expect((await reviews.aggregate('business', BUSINESS))?.ratingSum).toBe(5);
      expect((await reviews.aggregate('product', BUSINESS))?.ratingSum).toBe(1);
    });

    it('answers many entities at once, omitting the ones with no row', async () => {
      await write(OWNER, 4);
      const found = await reviews.aggregates('business', [BUSINESS, PRODUCT]);
      expect(found.map((row) => row.entityId)).toEqual([BUSINESS]);
      expect(await reviews.aggregates('business', [])).toEqual([]);
    });
  });

  describe('the review erasure sweep', () => {
    it('removes reviews, replies, votes and reports, and corrects the counters that survive', async () => {
      const theirs = await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId: OTHER,
            rating: 5,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );
      const mine = await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId: OWNER,
            rating: 1,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );

      await dataSource.transaction(async (manager) => {
        await reviews.addVote(theirs.id, OWNER, manager);
        await reviews.createReply(
          { reviewId: theirs.id, authorId: OWNER, visibility: 'public', body: 'Agreed.' },
          manager,
        );
        await reviews.recomputeAggregate('business', BUSINESS, SCALE, manager);
      });
      await reviews.upsertReport({
        reviewId: theirs.id,
        replyId: null,
        reporterId: OWNER,
        reason: 'spam',
        detail: null,
      });

      expect((await reviews.require(theirs.id)).helpfulCount).toBe(1);

      const outcome = await dataSource.transaction(async (manager) => {
        const result = await reviews.eraseFor(OWNER, manager);
        for (const entity of result.touched) {
          await reviews.recomputeAggregate(entity.entityType, entity.entityId, SCALE, manager);
        }
        return result;
      });

      expect(outcome.removed).toEqual({
        reviews: 1,
        review_replies: 1,
        review_votes: 1,
        review_reports: 1,
      });
      expect(outcome.touched).toEqual([{ entityType: 'business', entityId: BUSINESS }]);
      expect(await reviews.findById(mine.id)).toBeNull();

      // The vote counter on the review that survives is corrected first, so it
      // stays recomputable from its own rows.
      expect((await reviews.require(theirs.id)).helpfulCount).toBe(0);
      // And the business's average no longer counts the erased one-star.
      expect(await reviews.aggregate('business', BUSINESS)).toMatchObject({
        reviewCount: 1,
        ratingSum: 5,
      });
    });

    it('is idempotent', async () => {
      await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: BUSINESS,
            userId: OWNER,
            rating: 4,
            text: null,
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );

      const first = await dataSource.transaction(async (manager) =>
        reviews.eraseFor(OWNER, manager),
      );
      const second = await dataSource.transaction(async (manager) =>
        reviews.eraseFor(OWNER, manager),
      );

      expect(first.removed['reviews']).toBe(1);
      expect(second.removed['reviews']).toBe(0);
      expect(second.touched).toEqual([]);
    });
  });

  describe('the four sorts and the filters', () => {
    beforeEach(async () => {
      await dataSource.transaction(async (manager) => {
        for (const [userId, rating, votes, text] of [
          [OWNER, 1, 9, 'Cold coffee, long queue, and the music was far too loud.'],
          [OTHER, 5, 1, null],
          [THIRD, 3, 5, 'Perfectly fine, nothing to write home about really.'],
        ] as const) {
          const review = await reviews.create(
            {
              entityType: 'business',
              entityId: BUSINESS,
              userId,
              rating,
              text,
              mediaIds: [],
              status: 'published',
            },
            manager,
          );
          await manager.query('UPDATE reviews SET helpful_count = $2 WHERE id = $1', [
            review.id,
            votes,
          ]);
        }
      });
    });

    const filter = (overrides: Record<string, unknown> = {}) =>
      ({
        entityType: 'business' as const,
        entityId: BUSINESS,
        sort: 'default' as const,
        limit: 20,
        offset: 0,
        ...overrides,
      }) as Parameters<ReviewStore['list']>[0];

    it('orders by helpful votes then recency by default', async () => {
      const rows = await reviews.list(filter());
      expect(rows.map((row) => row.rating)).toEqual([1, 3, 5]);
    });

    it('orders by rating for highest and lowest', async () => {
      expect((await reviews.list(filter({ sort: 'highest' }))).map((row) => row.rating)).toEqual([
        5, 3, 1,
      ]);
      expect((await reviews.list(filter({ sort: 'lowest' }))).map((row) => row.rating)).toEqual([
        1, 3, 5,
      ]);
    });

    it('filters by rating range, by text and by media', async () => {
      expect(await reviews.count(filter({ minRating: 3 }))).toBe(2);
      expect(await reviews.count(filter({ minRating: 2, maxRating: 4 }))).toBe(1);
      expect(await reviews.count(filter({ hasText: true }))).toBe(2);
      expect(await reviews.count(filter({ hasText: false }))).toBe(1);
      // `cardinality(media_ids)` — every review here has an empty array.
      expect(await reviews.count(filter({ hasMedia: true }))).toBe(0);
      expect(await reviews.count(filter({ hasMedia: false }))).toBe(3);
    });

    it('filters by a feedback key with an EXISTS, so a review with two tags appears once', async () => {
      const [first] = await reviews.list(filter({ sort: 'lowest' }));
      await dataSource.transaction(async (manager) =>
        reviews.setFeedback(
          first?.id ?? '',
          [
            { kind: 'went_wrong', key: 'too-loud' },
            { kind: 'went_wrong', key: 'slow-service' },
          ],
          manager,
        ),
      );

      // A join would return the review once per matching tag.
      expect(await reviews.count(filter({ feedbackKey: 'too-loud' }))).toBe(1);
      expect((await reviews.list(filter({ feedbackKey: 'too-loud' }))).length).toBe(1);
      expect(await reviews.count(filter({ feedbackKey: 'nobody-said-this' }))).toBe(0);
    });

    it('excludes anything that is not published', async () => {
      const [worst] = await reviews.list(filter({ sort: 'lowest' }));
      await dataSource.transaction(async (manager) =>
        reviews.update(worst?.id ?? '', { status: 'removed' }, manager),
      );
      expect(await reviews.count(filter())).toBe(2);
    });

    it('counts and lists the same set — a page that says 47 and shows three is the failure', async () => {
      for (const overrides of [
        {},
        { minRating: 3 },
        { hasText: true },
        { sort: 'highest' as const },
      ]) {
        const listed = await reviews.list(filter(overrides));
        expect(await reviews.count(filter(overrides)), JSON.stringify(overrides)).toBe(
          listed.length,
        );
      }
    });

    it('replaces a review’s tags wholesale on an edit', async () => {
      const [review] = await reviews.list(filter({ sort: 'lowest' }));
      await dataSource.transaction(async (manager) =>
        reviews.setFeedback(review?.id ?? '', [{ kind: 'went_wrong', key: 'too-loud' }], manager),
      );
      await dataSource.transaction(async (manager) =>
        reviews.setFeedback(review?.id ?? '', [{ kind: 'liked', key: 'good-cake' }], manager),
      );

      const tags = await reviews.listFeedback([review?.id ?? '']);
      expect(tags.map((tag) => tag.key)).toEqual(['good-cake']);
    });

    it('tallies the feedback over published reviews only', async () => {
      const rows = await reviews.list(filter());
      await dataSource.transaction(async (manager) => {
        for (const row of rows) {
          await reviews.setFeedback(row.id, [{ kind: 'liked', key: 'good-cake' }], manager);
        }
        await reviews.update(rows[0]?.id ?? '', { status: 'removed' }, manager);
      });

      expect(await reviews.feedbackTally('business', BUSINESS)).toEqual([
        { kind: 'liked', key: 'good-cake', count: 2 },
      ]);
    });
  });

  /* ------------------------------------------------ P85c · REV-2 and REV-3 */

  describe('recommendation, recognition and the day’s review', () => {
    /** Just enough `ConfigStore` for the two services constructed below. */
    const config = {
      get: async (key: string) => {
        if (key === 'review.rating_scale_max') return SCALE;
        if (key === 'review.min_reviews_for_display') return 1;
        if (key === 'review.recommendation_thresholds') return { fake_review: 0.8 };
        throw new Error(`the integration suite has no value for ${key}`);
      },
    } as never;

    async function write(
      userId: string,
      over: {
        rating?: number;
        text?: string | null;
        entityId?: string;
        helpful?: number;
        media?: boolean;
        createdAt?: Date;
      } = {},
    ) {
      const row = await dataSource.transaction(async (manager) =>
        reviews.create(
          {
            entityType: 'business',
            entityId: over.entityId ?? BUSINESS,
            userId,
            rating: over.rating ?? 5,
            text: over.text ?? 'A long and genuinely useful review of this bakery.',
            mediaIds: [],
            status: 'published',
          },
          manager,
        ),
      );
      if (over.helpful !== undefined) {
        await dataSource.query('UPDATE reviews SET helpful_count = $2 WHERE id = $1', [
          row.id,
          over.helpful,
        ]);
      }
      if (over.media === true) {
        await dataSource.query(
          'UPDATE reviews SET media_ids = ARRAY[gen_random_uuid()] WHERE id = $1',
          [row.id],
        );
      }
      if (over.createdAt !== undefined) {
        await dataSource.query('UPDATE reviews SET created_at = $2 WHERE id = $1', [
          row.id,
          over.createdAt,
        ]);
      }
      return row;
    }

    it('refuses a score with no kind, and a decided_at with no decider', async () => {
      const row = await write(OWNER);

      expect(
        await refusal(() =>
          dataSource.query('UPDATE reviews SET recommendation_score = 0.9 WHERE id = $1', [row.id]),
        ),
      ).toContain('reviews_recommendation_score_check');

      expect(
        await refusal(() =>
          dataSource.query('UPDATE reviews SET recommendation_decided_at = now() WHERE id = $1', [
            row.id,
          ]),
        ),
      ).toContain('reviews_recommendation_decided_check');

      // A *recommended* review carrying a finding is legal, and deliberately:
      // that is a moderator putting back what a detector turned down, and a
      // CHECK written as an equivalence would refuse it (the P82b rule).
      expect(
        await refusal(() =>
          dataSource.query(
            `UPDATE reviews
                SET recommended = true, recommendation_kind = 'fake_review',
                    recommendation_score = 0.91,
                    recommendation_decided_by = $2, recommendation_decided_at = now()
              WHERE id = $1`,
            [row.id, OTHER],
          ),
        ),
      ).toBe('');
    });

    it('refuses a finding kind that is not catalogued', async () => {
      const row = await write(OWNER);
      expect(
        await refusal(() =>
          dataSource.query("UPDATE reviews SET recommendation_kind = 'self_harm' WHERE id = $1", [
            row.id,
          ]),
        ),
      ).toContain('reviews_recommendation_kind_check');
    });

    it('writes the detector’s verdict, and never over an administrator’s', async () => {
      const row = await write(OWNER);
      const service = new ReviewRecommendationService(
        dataSource,
        reviews,
        new ReviewAggregateService(reviews, config),
        config,
      );
      const subject = { reviewId: row.id, entityType: 'business' as const, entityId: BUSINESS };

      await service.applyScan(subject, {
        findings: [{ kind: 'fake_review', field: 'text', excerpt: 'buy', confidence: 0.91 }],
        score: 0.91,
      });
      expect(await reviews.aggregate('business', BUSINESS)).toMatchObject({
        reviewCount: 1,
        recommendedCount: 0,
      });

      // The moderator puts it back, which takes the row out of the detector's
      // reach for good — the `WHERE recommendation_decided_by IS NULL`.
      await dataSource.transaction(async (manager) =>
        reviews.setModeratedRecommendation(row.id, true, OTHER, manager),
      );
      await service.applyScan(subject, {
        findings: [{ kind: 'fake_review', field: 'text', excerpt: 'buy', confidence: 1 }],
        score: 1,
      });

      const after = await reviews.require(row.id);
      expect(after.recommended).toBe(true);
      expect(after.recommendationDecidedBy).toBe(OTHER);
    });

    it('answers the reviewer figures from one scan of the rows', async () => {
      const since = new Date(Date.now() - 86_400_000);
      await write(OWNER, { entityId: BUSINESS, helpful: 4, media: true });
      await write(OWNER, { entityId: PRODUCT, helpful: 1 });
      // Somebody else got there first on a third entity, so OWNER's review of
      // it is not a first-to-review.
      await write(OTHER, { entityId: OTHER_ENTITY, createdAt: new Date(Date.now() - 3_600_000) });
      await write(OWNER, { entityId: OTHER_ENTITY });

      expect(await reviews.reviewerStats(OWNER, since)).toEqual({
        recent: { reviews: 3, withPhotos: 1, helpfulVotes: 5, notRecommended: 0 },
        firstToReviewEver: 2,
      });

      // The population is recent authors ∪ badge holders.
      const ids = await reviews.reviewerIdsSince(since, ['elite_gold']);
      expect([...ids].toSorted()).toEqual([OTHER, OWNER].toSorted());
    });

    it('offers only what the pool allows, and never the same review twice', async () => {
      const pool = {
        since: new Date(Date.now() - 30 * 86_400_000),
        minLength: 10,
        minRating: 4,
        minHelpfulVotes: 0,
        requireMedia: false,
      };
      const good = await write(OWNER, { helpful: 2 });
      await write(OTHER, { entityId: PRODUCT, rating: 2 });
      await write(THIRD, { entityId: OTHER_ENTITY, text: 'Short.' });

      expect((await reviews.reviewOfTheDayCandidates(pool, 50)).map((row) => row.reviewId)).toEqual(
        [good.id],
      );

      expect(await reviews.saveReviewOfTheDay('2026-09-21', good.id, null)).toMatchObject({
        reviewId: good.id,
        score: null,
      });
      // The UNIQUE on `review_id` is the "never twice" rule: a second day
      // cannot take the same review, and the pool query has already dropped it.
      expect(await reviews.saveReviewOfTheDay('2026-09-22', good.id, null)).toBeNull();
      expect(await reviews.reviewOfTheDayCandidates(pool, 50)).toEqual([]);
    });

    it('takes the day’s pick with the review when the review goes', async () => {
      const row = await write(OWNER);
      await reviews.saveReviewOfTheDay('2026-09-21', row.id, null);

      await dataSource.transaction(async (manager) => reviews.delete(row.id, manager));

      expect(await reviews.reviewOfTheDay('2026-09-21')).toBeNull();
    });
  });
});
