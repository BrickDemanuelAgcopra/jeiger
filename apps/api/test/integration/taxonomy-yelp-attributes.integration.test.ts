/**
 * Yelp's amenities and services, seeded and scoped against a real PostgreSQL —
 * TASK-291 (`TAX-3`, `BIZ-2`, PRD §12 q1499).
 *
 * What only the database can prove:
 *
 * 1. **The seeder is idempotent and never undoes an administrator** — a second
 *    run writes nothing, an option relabelled in between keeps its label, and
 *    a family link removed in between stays removed.
 * 2. **A category resolves only its own attributes** through the real
 *    `WITH RECURSIVE` ancestor walk, `category_attribute_groups` and
 *    `category_attributes`: a barber gets the barber services and no
 *    restaurant amenity, a restaurant gets outdoor seating and no services, a
 *    root inherits nothing a leaf was given.
 * 3. **A missing category is skipped, not an error** (the categories are
 *    created by `YelpCategoryTree` here, and one is deleted before a re-seed
 *    from scratch).
 *
 * The schema is the three migrations the tables need, plus the one under test.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { YelpCategoryTree1789017500000 } from '../../src/migrations/1789017500000-YelpCategoryTree.js';
import { YelpAttributes1789018500000 } from '../../src/migrations/1789018500000-YelpAttributes.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { AttributeService } from '../../src/modules/taxonomy/attributes/attribute.service.js';
import { CategoryService } from '../../src/modules/taxonomy/categories/category.service.js';
import { CategoryStore } from '../../src/modules/taxonomy/categories/category.store.js';
import {
  YELP_ATTRIBUTE_SEED,
  insertYelpAttributeDefaults,
} from '../../src/modules/taxonomy/seed/yelp-attribute-defaults.js';
import type { TaxonomyEvents } from '../../src/modules/taxonomy/taxonomy.events.js';
import { RecordingTaxonomyEvents } from '../modules/taxonomy/support/fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

describe('Yelp attributes, seeded and scoped', () => {
  let dataSource: DataSource;
  let categories: CategoryService;
  let attributes: AttributeService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    // A fresh schema per test: the seed is what is under test, and a run that
    // depended on the one before would hide a non-idempotent statement.
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new YelpCategoryTree1789017500000().up(runner);
      await new YelpAttributes1789018500000().up(runner);
    } finally {
      await runner.release();
    }

    const events = new RecordingTaxonomyEvents() as unknown as TaxonomyEvents;
    const audit = new AuditService(dataSource);
    categories = new CategoryService(dataSource, new CategoryStore(dataSource), audit, events);
    attributes = new AttributeService(dataSource, audit, events);
  }, 60_000);

  async function businessCategory(path: string): Promise<string> {
    const [root, leaf] = path.split('/');
    const rows = (await dataSource.query(
      leaf === undefined
        ? `SELECT id FROM categories WHERE kind = 'business' AND parent_id IS NULL AND slug = $1`
        : `SELECT c.id FROM categories c JOIN categories r ON r.id = c.parent_id
            WHERE c.kind = 'business' AND r.parent_id IS NULL AND r.slug = $1 AND c.slug = $2`,
      leaf === undefined ? [root] : [root, leaf],
    )) as { id: string }[];
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`no business category ${path}`);
    return id;
  }

  async function keysFor(path: string): Promise<string[]> {
    const scope = await categories.attributeScope(await businessCategory(path));
    const tree = await attributes.tree({ scope, status: 'active' });
    return tree.flatMap((group) => group.attributes.map((attribute) => attribute.key));
  }

  async function counts(): Promise<Record<string, number>> {
    const [row] = (await dataSource.query(
      `SELECT (SELECT count(*) FROM attributes)::int AS attributes,
              (SELECT count(*) FROM attribute_options)::int AS options,
              (SELECT count(*) FROM category_attributes)::int AS links,
              (SELECT count(*) FROM category_attribute_groups)::int AS group_links`,
    )) as [Record<string, number>];
    return row;
  }

  it('seeds every attribute once, and a second run writes nothing', async () => {
    const first = await counts();
    expect(first['attributes']).toBe(YELP_ATTRIBUTE_SEED.length);
    expect(first['options']).toBeGreaterThan(0);
    expect(first['links']).toBeGreaterThan(0);
    expect(first['group_links']).toBeGreaterThan(0);

    await insertYelpAttributeDefaults(dataSource.manager);
    expect(await counts()).toEqual(first);
  });

  it('leaves an administrator’s relabelled option, removed option and removed link alone', async () => {
    await dataSource.query(
      `UPDATE attribute_options o SET label = 'Beard only'
         FROM attributes a
        WHERE a.id = o.attribute_id AND a.key = 'services_barbers' AND o.key = 'beard_trim_only'`,
    );
    await dataSource.query(
      `DELETE FROM attribute_options o USING attributes a
        WHERE a.id = o.attribute_id AND a.key = 'services_barbers' AND o.key = 'shave_only'`,
    );
    const barbers = await businessCategory('beauty-spas/barbers');
    await dataSource.query(
      `DELETE FROM category_attribute_groups cag USING attribute_groups g
        WHERE g.id = cag.group_id AND g.key = 'services' AND cag.category_id = $1`,
      [barbers],
    );

    await insertYelpAttributeDefaults(dataSource.manager);

    const options = (await dataSource.query(
      `SELECT o.key, o.label FROM attribute_options o JOIN attributes a ON a.id = o.attribute_id
        WHERE a.key = 'services_barbers' ORDER BY o.key`,
    )) as { key: string; label: string }[];
    expect(options.find((option) => option.key === 'beard_trim_only')?.label).toBe('Beard only');
    expect(options.some((option) => option.key === 'shave_only')).toBe(false);

    const [{ linked }] = (await dataSource.query(
      `SELECT count(*)::int AS linked FROM category_attribute_groups cag
         JOIN attribute_groups g ON g.id = cag.group_id
        WHERE g.key = 'services' AND cag.category_id = $1`,
      [barbers],
    )) as [{ linked: number }];
    expect(linked).toBe(0);
  });

  it('offers a barber the barber services and nothing a restaurant is asked', async () => {
    const barber = await keysFor('beauty-spas/barbers');

    expect(barber).toEqual(
      expect.arrayContaining(['services_barbers', 'accepts_credit_cards', 'wheelchair_accessible']),
    );
    for (const key of [
      'outdoor_seating',
      'reservations',
      'alcohol',
      'services_hair',
      'services_plumbing',
      'hair_specializes_in',
    ]) {
      expect(barber, key).not.toContain(key);
    }
  });

  it('offers a restaurant outdoor seating and reservations, and no services list', async () => {
    const restaurant = await keysFor('restaurants');

    expect(restaurant).toEqual(
      expect.arrayContaining(['outdoor_seating', 'reservations', 'waitlist', 'wifi', 'parking']),
    );
    expect(restaurant.filter((key) => key.startsWith('services_'))).toEqual([]);
    expect(restaurant).not.toContain('raq');
  });

  it('gives a leaf what its root was given, and a root nothing a leaf was', async () => {
    // Beauty & Spas › Barbers inherits the root's payments; the root does not
    // inherit the leaf's services.
    expect(await keysFor('beauty-spas')).not.toContain('services_barbers');
    expect(await keysFor('beauty-spas/barbers')).toContain('accepts_venmo');
  });

  it('skips a category that is not there instead of failing', async () => {
    await dataSource.query(`DELETE FROM category_attributes`);
    await dataSource.query(`DELETE FROM category_attribute_groups`);
    await dataSource.query(`DELETE FROM attributes`);
    const barbers = await businessCategory('beauty-spas/barbers');
    await dataSource.query(`DELETE FROM categories WHERE id = $1`, [barbers]);

    await expect(insertYelpAttributeDefaults(dataSource.manager)).resolves.toBeUndefined();
    const [{ total }] = (await dataSource.query(
      `SELECT count(*)::int AS total FROM category_attributes ca
         JOIN attributes a ON a.id = ca.attribute_id WHERE a.key = 'services_barbers'`,
    )) as [{ total: number }];
    expect(total).toBe(0);
    expect(await keysFor('restaurants')).toContain('outdoor_seating');
  });
});
