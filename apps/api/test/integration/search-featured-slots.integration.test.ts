/**
 * Editorial sponsored slots against a real PostgreSQL (`SRCH-5`).
 *
 * Its own file rather than a section of `search.integration.test.ts`, because
 * that suite needs no relational database at all and this one needs the whole
 * migration chain. Three things here that a fake cannot prove:
 *
 * 1. **The window predicate.** `liveSlots` filters on
 *    `startsAt IS NULL OR startsAt <= now` and `endsAt IS NULL OR endsAt > now`,
 *    expressed with TypeORM's `Or(IsNull(), …)`. Getting that wrong returns
 *    either every slot or none, and a unit test over a fake repository cannot
 *    tell — it is the one piece of SQL on the sponsored-result path.
 * 2. **The migration's own constraints.** A note that is empty, a window that
 *    runs backwards, an entity type outside the catalogue and a query that is
 *    not lower-case all have to be refused by the database, whatever reaches it.
 * 3. **`ON DELETE SET NULL` on the two scope columns.** A merged-away category
 *    must *widen* an editorial decision rather than delete it, which is the rule
 *    `businesses.location_id` and `products.category_id` both follow.
 */

import { DataSource, type QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateSearchTables1789001400000 } from '../../src/migrations/1789001400000-CreateSearchTables.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { FeaturedSlotService } from '../../src/modules/search/featured/featured-slot.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const COUNTRY = 'cccccccc-0000-4000-8000-00000000010a';
const CATEGORY = 'dddddddd-0000-4000-8000-00000000010a';
const BUSINESS = 'eeeeeeee-0000-4000-8000-00000000010a';
const ACTOR = null;

const NOW = new Date('2026-09-10T12:00:00.000Z');
const at = (iso: string): string => new Date(iso).toISOString();

/** The message of a constraint violation, or `''` when the write succeeded. */
async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    return (error as QueryFailedError).message;
  }
}

describe('editorial sponsored slots', () => {
  let dataSource: DataSource;
  let slots: FeaturedSlotService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    slots = new FeaturedSlotService(dataSource, new AuditService(dataSource));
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
      await new CreateSearchTables1789001400000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE search_featured_slots');
    await dataSource.query('DELETE FROM categories');
    await dataSource.query('DELETE FROM locations');
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
            VALUES ($1, 'country', 'United Kingdom', 'united-kingdom', 'GB')`,
      [COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO categories (id, kind, slug, name) VALUES ($1, 'business', 'coffee', 'Coffee')`,
      [CATEGORY],
    );
  });

  const write = {
    entityType: 'business' as const,
    entityId: BUSINESS,
    note: 'launch partner',
  };

  describe('the window predicate', () => {
    it('returns a slot with no window at all', async () => {
      await slots.create(write, ACTOR);
      expect(await slots.liveSlots('business', NOW)).toHaveLength(1);
    });

    it('returns a slot that has started and not ended', async () => {
      await slots.create(
        { ...write, startsAt: at('2026-09-01T00:00:00Z'), endsAt: at('2026-10-01T00:00:00Z') },
        ACTOR,
      );
      expect(await slots.liveSlots('business', NOW)).toHaveLength(1);
    });

    it('excludes one that has not started', async () => {
      await slots.create({ ...write, startsAt: at('2026-12-01T00:00:00Z') }, ACTOR);
      expect(await slots.liveSlots('business', NOW)).toEqual([]);
    });

    it('excludes one that has ended', async () => {
      await slots.create({ ...write, endsAt: at('2026-09-01T00:00:00Z') }, ACTOR);
      expect(await slots.liveSlots('business', NOW)).toEqual([]);
    });

    it('treats the window as half-open at both ends', async () => {
      // A slot ending exactly now is over; one starting exactly now has begun.
      // Two slots that share a boundary must not both fire for one instant.
      await slots.create({ ...write, endsAt: at(NOW.toISOString()) }, ACTOR);
      expect(await slots.liveSlots('business', NOW)).toEqual([]);

      await dataSource.query('TRUNCATE search_featured_slots');
      await slots.create({ ...write, startsAt: at(NOW.toISOString()) }, ACTOR);
      expect(await slots.liveSlots('business', NOW)).toHaveLength(1);
    });

    it('returns only the entity type asked for', async () => {
      await slots.create(write, ACTOR);
      await slots.create({ ...write, entityType: 'product' }, ACTOR);

      expect(await slots.liveSlots('business', NOW)).toHaveLength(1);
      expect(await slots.liveSlots('event', NOW)).toEqual([]);
    });

    it('orders by position, then by id, so two runs cannot disagree', async () => {
      await slots.create({ ...write, position: 5 }, ACTOR);
      await slots.create({ ...write, position: 1 }, ACTOR);

      expect((await slots.liveSlots('business', NOW)).map((slot) => slot.position)).toEqual([1, 5]);
    });
  });

  describe('the migration’s constraints', () => {
    it('refuses an empty reason', async () => {
      // An editorial placement with no stated reason is one nobody can review.
      expect(await refusal(async () => slots.create({ ...write, note: '' }, ACTOR))).toContain(
        'search_featured_slots_note_check',
      );
    });

    it('refuses a window that runs backwards', async () => {
      // A slot the console shows as pinned and nobody ever sees.
      const message = await refusal(async () =>
        dataSource.query(
          `INSERT INTO search_featured_slots (entity_type, entity_id, note, starts_at, ends_at)
                VALUES ('business', $1, 'why', '2026-10-01', '2026-09-01')`,
          [BUSINESS],
        ),
      );
      expect(message).toContain('search_featured_slots_window_check');
    });

    it('refuses an entity type outside the catalogue', async () => {
      const message = await refusal(async () =>
        dataSource.query(
          `INSERT INTO search_featured_slots (entity_type, entity_id, note)
                VALUES ('podcast', $1, 'why')`,
          [BUSINESS],
        ),
      );
      expect(message).toContain('search_featured_slots_entity_type_check');
    });

    it('refuses a query that is not already normalised', async () => {
      // The service lower-cases on write; this is the database saying the same
      // thing, so matching at query time can be an equality test.
      const message = await refusal(async () =>
        dataSource.query(
          `INSERT INTO search_featured_slots (entity_type, entity_id, note, query)
                VALUES ('business', $1, 'why', 'Best Coffee')`,
          [BUSINESS],
        ),
      );
      expect(message).toContain('search_featured_slots_query_check');
    });

    it('stores what the service normalised', async () => {
      const slot = await slots.create({ ...write, query: '  Best   COFFEE ' }, ACTOR);
      expect(slot.query).toBe('best coffee');
    });
  });

  describe('a scope that disappears', () => {
    it('widens the slot rather than deleting the decision', async () => {
      // The rule `businesses.location_id` and `products.category_id` both
      // follow: a merged-away category must not take an administrator's
      // placement with it.
      const slot = await slots.create(
        { ...write, categoryId: CATEGORY, locationId: COUNTRY },
        ACTOR,
      );

      await dataSource.query('DELETE FROM categories WHERE id = $1', [CATEGORY]);
      await dataSource.query('DELETE FROM locations WHERE id = $1', [COUNTRY]);

      const [after] = await slots.liveSlots('business', NOW);
      expect(after?.id).toBe(slot.id);
      expect(after?.categoryId).toBeNull();
      expect(after?.locationId).toBeNull();
    });
  });

  describe('the audit trail', () => {
    it('records a create, an update and a delete, with the state each replaced', async () => {
      // A pinned result is a commercial-looking decision: "who pinned this,
      // when, and what did it say before" has to be answerable from
      // `admin_audit` alone.
      const slot = await slots.create({ ...write, note: 'first reason' }, ACTOR);
      await slots.update(slot.id, { ...write, note: 'second reason' }, ACTOR);
      await slots.remove(slot.id, ACTOR);

      const rows: { action: string; before_json: unknown; after_json: unknown }[] =
        await dataSource.query(
          `SELECT action, before_json, after_json FROM admin_audit
             WHERE entity_id = $1 ORDER BY at, action`,
          [slot.id],
        );

      expect(rows.map((row) => row.action).toSorted()).toEqual([
        'search.featured_slot.create',
        'search.featured_slot.delete',
        'search.featured_slot.update',
      ]);

      const updated = rows.find((row) => row.action === 'search.featured_slot.update');
      expect(updated?.before_json).toMatchObject({ note: 'first reason' });
      expect(updated?.after_json).toMatchObject({ note: 'second reason' });

      const deleted = rows.find((row) => row.action === 'search.featured_slot.delete');
      expect(deleted?.after_json).toBeNull();
    });
  });
});
