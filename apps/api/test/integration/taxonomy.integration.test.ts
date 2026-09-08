/**
 * The taxonomy module against a real PostgreSQL and Redis (`TAX-1`..`TAX-4`,
 * `PROF-3`).
 *
 * Everything here needs the database, and each of the four groups is something
 * a fake cannot prove:
 *
 * 1. **The migration's own properties** — the kind trigger, the ancestor guard,
 *    `NULLS NOT DISTINCT`, the merged-topic CHECK, the cascades — because a
 *    constraint either refuses or it does not, and only PostgreSQL can say.
 * 2. **The two seeds**, executed rather than inspected, including the
 *    `ON CONFLICT DO NOTHING` re-run that must leave an administrator's edit
 *    alone. **This is where the P16 field-catalogue limits (2/3/3/10) are
 *    asserted on rows that actually exist.**
 * 3. **The merge**, against the real `ON CONFLICT` re-point and the real
 *    `WITH RECURSIVE` ancestor walk — the P16 criterion "topic merge test
 *    re-points references", proved on stored rows.
 * 4. **`can()` denies with reason `mode`** when a category is not eligible,
 *    through the real `EntitlementResolver` and the real
 *    `ModeEligibilityRegistry`.
 *
 * **The schema is built once and the rows are truncated between tests**, the
 * arrangement `geo.integration.test.ts` explains: re-running a migration per
 * test is slow and, for a table with triggers, needlessly fragile.
 */

import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PROFILE_FIELDS } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ModeEligibilityRegistry } from '../../src/modules/entitlement/mode/mode-eligibility.registry.js';
import { insertProfileFieldDefaults } from '../../src/modules/profile/seed/profile-field-defaults.js';
import { CategoryService } from '../../src/modules/taxonomy/categories/category.service.js';
import { CategoryStore } from '../../src/modules/taxonomy/categories/category.store.js';
import { CategoryEligibilityHook } from '../../src/modules/taxonomy/eligibility/category-eligibility.hook.js';
import { CategoryEligibilityService } from '../../src/modules/taxonomy/eligibility/category-eligibility.service.js';
import { insertAttributeGroupDefaults } from '../../src/modules/taxonomy/seed/attribute-group-defaults.js';
import { CATEGORY_ELIGIBILITY_CACHE_KEY } from '../../src/modules/taxonomy/taxonomy.constants.js';
import type { TaxonomyEvents } from '../../src/modules/taxonomy/taxonomy.events.js';
import { TopicService } from '../../src/modules/taxonomy/topics/topic.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { FakeConfigStore, RecordingTaxonomyEvents } from '../modules/taxonomy/support/fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const EVENT_A = 'eeeeeeee-0000-4000-8000-00000000000a';
const EVENT_B = 'eeeeeeee-0000-4000-8000-00000000000b';

describe('the taxonomy module', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let store: CategoryStore;
  let audit: AuditService;
  let events: RecordingTaxonomyEvents;
  let config: FakeConfigStore;
  let categories: CategoryService;
  let topics: TopicService;
  let eligibility: CategoryEligibilityService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');

    const runner = dataSource.createQueryRunner();
    try {
      // `admin_audit` first: every taxonomy mutation writes to it, and P16's
      // migration does not create it.
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
    } finally {
      await runner.release();
    }
  });

  beforeEach(async () => {
    // `admin_audit` is append-only through triggers on UPDATE, DELETE and
    // TRUNCATE, so it is left alone; nothing here asserts on its total.
    await dataSource.query(
      'TRUNCATE catalog_items, category_feature_eligibility, category_attribute_groups, ' +
        'attribute_options, attributes, topic_assignments, topics CASCADE',
    );
    await dataSource.query('TRUNCATE categories CASCADE');
    await redis.flushdb();

    store = new CategoryStore(dataSource);
    audit = new AuditService(dataSource);
    events = new RecordingTaxonomyEvents();
    config = new FakeConfigStore();

    categories = new CategoryService(dataSource, store, audit, events as unknown as TaxonomyEvents);
    topics = new TopicService(
      dataSource,
      config as unknown as ConfigStore,
      audit,
      events as unknown as TaxonomyEvents,
    );
    eligibility = new CategoryEligibilityService(
      dataSource,
      redis,
      store,
      audit,
      events as unknown as TaxonomyEvents,
    );
  });

  /* ------------------------------------------------------------- migration */

  describe('the migration', () => {
    it('creates ten tables, and every one that ships empty is empty', async () => {
      const rows: { table_name: string }[] = await dataSource.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );

      expect(rows.map((row) => row.table_name)).toEqual(
        expect.arrayContaining([
          'categories',
          'topics',
          'topic_assignments',
          'attribute_groups',
          'attributes',
          'attribute_options',
          'category_attribute_groups',
          'category_feature_eligibility',
          'catalog_items',
          'profile_fields',
        ]),
      );

      for (const table of [
        'categories',
        'topics',
        'topic_assignments',
        'attributes',
        'attribute_options',
        'category_feature_eligibility',
        'catalog_items',
      ]) {
        /* Sequential so a failure names the table it was counting. */
        // oxlint-disable-next-line no-await-in-loop
        const counted: { count: string }[] = await dataSource.query(
          `SELECT count(*)::text AS count FROM ${table}`,
        );
        expect(counted[0]?.count, table).toBe('0');
      }
    });

    it('keeps a child in its parent’s kind', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');

      await expect(
        dataSource.query(
          `INSERT INTO categories (kind, parent_id, name, slug) VALUES ('event', $1, 'Gigs', 'gigs')`,
          [food],
        ),
      ).rejects.toThrow(/may not be the parent/u);
    });

    it('refuses a category that is its own parent', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');

      await expect(
        dataSource.query('UPDATE categories SET parent_id = id WHERE id = $1', [food]),
      ).rejects.toThrow(/own parent/u);
    });

    it('refuses a cycle further up the chain', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');
      const cafes = await insertCategory('business', food, 'Cafés', 'cafes');

      await expect(
        dataSource.query('UPDATE categories SET parent_id = $2 WHERE id = $1', [food, cafes]),
      ).rejects.toThrow(/own ancestor/u);
    });

    it('makes two roots of one kind share no slug, and two kinds share one freely', async () => {
      // `NULLS NOT DISTINCT`: without it PostgreSQL treats NULL parents as
      // distinct and `/c/food` would have two answers.
      await insertCategory('business', null, 'Food', 'food');

      await expect(insertCategory('business', null, 'Food again', 'food')).rejects.toThrow(
        /categories_parent_slug_key/u,
      );
      await expect(insertCategory('product', null, 'Food', 'food')).resolves.toBeTypeOf('string');
    });

    it('refuses to delete a category that has children', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');
      await insertCategory('business', food, 'Cafés', 'cafes');

      await expect(
        dataSource.query('DELETE FROM categories WHERE id = $1', [food]),
      ).rejects.toThrow(/categories_parent_fkey/u);
    });

    it('cascades a deleted category to its eligibility rules and group bindings', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');
      await eligibility.upsert({ categoryId: food, featureKey: 'raq', enabled: true }, null);
      await dataSource.query('DELETE FROM categories WHERE id = $1', [food]);

      const counted: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM category_feature_eligibility',
      );
      expect(counted[0]?.count).toBe('0');
    });

    it('ties a merged topic to its target, in both directions', async () => {
      const music = await insertTopic('Music', 'music');

      // `merged` with no target…
      await expect(
        dataSource.query("UPDATE topics SET status = 'merged' WHERE id = $1", [music]),
      ).rejects.toThrow(/topics_merged_check/u);

      // …and a target on a live topic.
      const live = await insertTopic('Live music', 'live-music');
      await expect(
        dataSource.query('UPDATE topics SET merged_into_id = $2 WHERE id = $1', [live, music]),
      ).rejects.toThrow(/topics_merged_check/u);
    });

    it('lets a topic be attached to one entity exactly once', async () => {
      const music = await insertTopic('Music', 'music');
      await assign(music, EVENT_A);

      await expect(assign(music, EVENT_A)).rejects.toThrow(/topic_assignments_pkey/u);
    });

    it('reverts cleanly', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateTaxonomyAndCatalogs1789000900000().down(runner);
        const rows: { table_name: string }[] = await dataSource.query(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
        );
        expect(rows.map((row) => row.table_name)).not.toContain('categories');

        await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });

  /* ----------------------------------------------------------------- seeds */

  describe('the seeds', () => {
    beforeEach(async () => {
      await dataSource.query('TRUNCATE profile_fields, attribute_groups CASCADE');
    });

    it('writes the four limits PROF-2 states, as rows', async () => {
      // The P16 acceptance criterion, on rows that exist rather than on the
      // catalogue they came from.
      await insertProfileFieldDefaults(dataSource);

      const rows: { key: string; max_selections: number | null }[] = await dataSource.query(
        `SELECT key, max_selections FROM profile_fields
          WHERE key IN ('intentions', 'prompts', 'opening_moves', 'spotify_artists')
          ORDER BY key`,
      );

      expect(Object.fromEntries(rows.map((row) => [row.key, row.max_selections]))).toEqual({
        intentions: 2,
        opening_moves: 3,
        prompts: 3,
        spotify_artists: 10,
      });
    });

    it('writes every catalogued field, with its jsonb columns intact', async () => {
      await insertProfileFieldDefaults(dataSource);

      const counted: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM profile_fields',
      );
      expect(counted[0]?.count).toBe(String(PROFILE_FIELDS.length));

      const rows: { options_json: unknown; region_rules_json: unknown }[] = await dataSource.query(
        `SELECT options_json, region_rules_json FROM profile_fields WHERE key = 'opening_moves'`,
      );
      expect(rows[0]?.options_json).toEqual({ source: 'catalog', catalog: 'opening_moves' });
      expect(rows[0]?.region_rules_json).toEqual({
        hiddenIn: [],
        visibleOnlyIn: [],
        requiredIn: ['CA'],
      });
    });

    it('leaves an administrator’s edit alone on a re-run', async () => {
      // `DO NOTHING`, not an upsert: a seeder that restored the catalogue's
      // blanks on every deploy would wipe an option list on a rolling update.
      await insertProfileFieldDefaults(dataSource);
      await dataSource.query(
        `UPDATE profile_fields SET premium = true, options_json = '{"source":"inline","options":[{"key":"woman","label":"Woman","position":0}]}'::jsonb WHERE key = 'gender'`,
      );

      await insertProfileFieldDefaults(dataSource);

      const rows: { premium: boolean; options_json: { options?: unknown[] } }[] =
        await dataSource.query(
          `SELECT premium, options_json FROM profile_fields WHERE key = 'gender'`,
        );
      expect(rows[0]?.premium).toBe(true);
      expect(rows[0]?.options_json.options).toHaveLength(1);
    });

    it('writes the eleven attribute families and no attributes at all', async () => {
      await insertAttributeGroupDefaults(dataSource);
      await insertAttributeGroupDefaults(dataSource);

      const groups: { key: string }[] = await dataSource.query(
        'SELECT key FROM attribute_groups ORDER BY position',
      );
      expect(groups.map((row) => row.key)).toEqual([
        'amenities',
        'services',
        'payment_methods',
        'accessibility',
        'parking',
        'wifi',
        'pets',
        'tipping',
        'ambience',
        'dietary',
        'price_level',
      ]);

      const attributes: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM attributes',
      );
      expect(attributes[0]?.count).toBe('0');
    });
  });

  /* ----------------------------------------------------------- the merge */

  describe('the topic merge', () => {
    it('re-points every reference, de-duplicates, and leaves the source resolvable', async () => {
      // The P16 acceptance criterion, against the real `ON CONFLICT` re-point.
      const music = await insertTopic('Music', 'music');
      const live = await insertTopic('Live music', 'live-music');
      await assign(music, EVENT_A);
      await assign(live, EVENT_A);
      await assign(live, EVENT_B);

      const result = await topics.merge(live, music, 'duplicates', null);

      expect(result).toMatchObject({ reassigned: 1, deduplicated: 1 });

      const rows: { topic_id: string; entity_id: string }[] = await dataSource.query(
        'SELECT topic_id, entity_id FROM topic_assignments ORDER BY entity_id',
      );
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.topic_id === music)).toBe(true);
      expect(rows.map((row) => row.entity_id)).toEqual([EVENT_A, EVENT_B]);

      // Nothing was deleted, so a stored id still resolves.
      await expect(topics.resolve(live)).resolves.toMatchObject({ id: music });
    });

    it('writes an audit row naming what it moved', async () => {
      const music = await insertTopic('Music', 'music');
      const live = await insertTopic('Live music', 'live-music');
      await assign(live, EVENT_A);

      await topics.merge(live, music, 'duplicates', null);

      const rows: { action: string; after_json: { reassigned?: number } }[] =
        await dataSource.query(
          `SELECT action, after_json FROM admin_audit WHERE action = 'taxonomy.topic.merge'
            ORDER BY at DESC LIMIT 1`,
        );
      expect(rows[0]?.after_json.reassigned).toBe(1);
    });

    it('reads the event limit from config and refuses a sixth topic', async () => {
      const ids: string[] = [];
      for (let index = 0; index < 6; index += 1) {
        /* Ordered on purpose: the slugs collide if two inserts race. */
        // oxlint-disable-next-line no-await-in-loop
        ids.push(await insertTopic(`Topic ${String(index)}`, `topic-${String(index)}`));
      }

      await expect(topics.assign('event', EVENT_A, ids.slice(0, 5))).resolves.toHaveLength(5);
      await expect(topics.assign('event', EVENT_A, ids)).rejects.toThrow(/at most 5 topics/u);
      expect(config.reads).toContain('taxonomy.max_topics_per_event');
    });

    it('counts trending from assignments inside the window', async () => {
      const music = await insertTopic('Music', 'music');
      const quiet = await insertTopic('Quiet', 'quiet');
      await assign(music, EVENT_A);
      await assign(music, EVENT_B);
      await assign(music, 'eeeeeeee-0000-4000-8000-00000000000c');
      await assign(quiet, EVENT_A);

      // The floor is three assignments, so only one topic qualifies.
      const trending = await topics.trending();
      expect(trending.map((entry) => entry.topic.id)).toEqual([music]);
      expect(trending[0]?.assignments).toBe(3);
    });
  });

  /* ----------------------------------------- eligibility through the hook */

  describe('per-category eligibility in can()', () => {
    it('is eligible for every category while the table is empty', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');

      await expect(eligibility.decide('reservations', [food])).resolves.toEqual({ eligible: true });
    });

    it('walks the real ancestor chain, narrowest first', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');
      const restaurants = await insertCategory('business', food, 'Restaurants', 'restaurants');
      const bakeries = await insertCategory('business', food, 'Bakeries', 'bakeries');

      await eligibility.upsert(
        { categoryId: food, featureKey: 'reservations', enabled: false },
        null,
      );
      await eligibility.upsert(
        { categoryId: restaurants, featureKey: 'reservations', enabled: true },
        null,
      );

      await expect(eligibility.decide('reservations', [restaurants])).resolves.toMatchObject({
        eligible: true,
        categoryId: restaurants,
      });
      await expect(eligibility.decide('reservations', [bakeries])).resolves.toMatchObject({
        eligible: false,
        categoryId: food,
      });
    });

    it('refuses through the real registry, and flips back when the rule goes', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');
      const retail = await insertCategory('business', null, 'Retail', 'retail');

      const registry = new ModeEligibilityRegistry();
      new CategoryEligibilityHook(registry, eligibility).onModuleInit();

      const rule = await eligibility.upsert(
        { categoryId: food, featureKey: 'reservations', enabled: true },
        null,
      );

      // An allow-list now: Retail matches nothing.
      await expect(registry.eligible('reservations', { categoryIds: [retail] })).resolves.toEqual({
        eligible: false,
        mode: 'category',
      });
      await expect(registry.eligible('reservations', { categoryIds: [food] })).resolves.toEqual({
        eligible: true,
      });

      await eligibility.remove(rule.id, null);
      await expect(registry.eligible('reservations', { categoryIds: [retail] })).resolves.toEqual({
        eligible: true,
      });
    });

    it('invalidates the cached rule set on every write', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');

      await eligibility.decide('reservations', [food]);
      expect(await redis.get(CATEGORY_ELIGIBILITY_CACHE_KEY)).not.toBeNull();

      await eligibility.upsert(
        { categoryId: food, featureKey: 'reservations', enabled: true },
        null,
      );
      expect(await redis.get(CATEGORY_ELIGIBILITY_CACHE_KEY)).toBeNull();
    });

    it('upserts rather than duplicating an answer for one category and key', async () => {
      const food = await insertCategory('business', null, 'Food', 'food');

      const first = await eligibility.upsert(
        { categoryId: food, featureKey: 'raq', enabled: false },
        null,
      );
      const second = await eligibility.upsert(
        { categoryId: food, featureKey: 'raq', enabled: true },
        null,
      );

      expect(second.id).toBe(first.id);
      await expect(eligibility.list('raq')).resolves.toHaveLength(1);
    });
  });

  /* ------------------------------------------------- categories end to end */

  describe('the category service against the real schema', () => {
    it('gives a child its parent’s kind and rejects a duplicate sibling slug', async () => {
      const root = await categories.create({ kind: 'product', name: 'Food', slug: 'food' }, null);
      const child = await categories.create(
        { parentId: root.id, name: 'Cakes', slug: 'cakes' },
        null,
      );

      expect(child.kind).toBe('product');
      await expect(
        categories.create({ parentId: root.id, name: 'Cakes again', slug: 'cakes' }, null),
      ).rejects.toThrow(/already uses the slug/u);
    });

    it('binds attribute groups to a category and replaces the set wholesale', async () => {
      await insertAttributeGroupDefaults(dataSource);
      const groups: { id: string; key: string }[] = await dataSource.query(
        'SELECT id, key FROM attribute_groups ORDER BY position LIMIT 2',
      );
      const [amenities, services] = groups;
      if (amenities === undefined || services === undefined) throw new Error('seed missing');

      const food = await categories.create({ kind: 'business', name: 'Food', slug: 'food' }, null);

      await categories.setAttributeGroups(food.id, [amenities.id, services.id], null);
      await expect(categories.attributeGroupIds(food.id)).resolves.toEqual([
        amenities.id,
        services.id,
      ]);

      await categories.setAttributeGroups(food.id, [services.id], null);
      await expect(categories.attributeGroupIds(food.id)).resolves.toEqual([services.id]);
    });

    it('writes an audit row inside the same transaction as the change', async () => {
      const created = await categories.create(
        { kind: 'group', name: 'Sports', slug: 'sports' },
        null,
      );

      const rows: { entity_id: string }[] = await dataSource.query(
        `SELECT entity_id FROM admin_audit WHERE action = 'taxonomy.category.create'
          ORDER BY at DESC LIMIT 1`,
      );
      expect(rows[0]?.entity_id).toBe(created.id);
    });
  });

  /* --------------------------------------------------------------- helpers */

  async function insertCategory(
    kind: string,
    parentId: string | null,
    name: string,
    slug: string,
  ): Promise<string> {
    const rows: { id: string }[] = await dataSource.query(
      'INSERT INTO categories (kind, parent_id, name, slug) VALUES ($1, $2, $3, $4) RETURNING id',
      [kind, parentId, name, slug],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('insert returned no row');
    return id;
  }

  async function insertTopic(name: string, slug: string): Promise<string> {
    const rows: { id: string }[] = await dataSource.query(
      'INSERT INTO topics (name, slug) VALUES ($1, $2) RETURNING id',
      [name, slug],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('insert returned no row');
    return id;
  }

  async function assign(topicId: string, entityId: string): Promise<void> {
    await dataSource.query(
      `INSERT INTO topic_assignments (topic_id, entity_type, entity_id) VALUES ($1, 'event', $2)`,
      [topicId, entityId],
    );
  }
});
