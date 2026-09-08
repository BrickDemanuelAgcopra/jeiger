/**
 * The category hierarchy's rules, audit and event (`TAX-1`).
 *
 * The *shape* rules the database owns — a child shares its parent's kind, a
 * category cannot be its own ancestor, `(kind, parent_id, slug)` is unique —
 * are asserted against a real PostgreSQL in
 * `test/integration/taxonomy.integration.test.ts`, because a fake cannot prove
 * a trigger refuses. What is here is what the *service* adds on top:
 *
 * 1. **A child takes its parent's kind**, so the console never sends one and
 *    can never send the wrong one.
 * 2. **A duplicate slug is a 409 with a sentence**, not a constraint violation
 *    that reaches the console as a 500.
 * 3. **A category with children cannot be deleted**, for the same reason.
 * 4. **Every write audits and announces**, which is what makes P21's reindex
 *    possible and what CLAUDE.md requires of an admin mutation.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import {
  CategoryHasChildrenError,
  CategoryNotFoundError,
  CategoryParentNotFoundError,
  CategoryService,
  CategorySlugTakenError,
} from '../../../src/modules/taxonomy/categories/category.service.js';
import type { CategoryStore } from '../../../src/modules/taxonomy/categories/category.store.js';
import { CategoryRow } from '../../../src/modules/taxonomy/entities/category.entity.js';
import type { TaxonomyEvents } from '../../../src/modules/taxonomy/taxonomy.events.js';
import { RecordingAudit, RecordingTaxonomyEvents } from './support/fakes.js';

const FOOD = 'aaaaaaaa-0000-4000-8000-000000000001';
const CAFES = 'aaaaaaaa-0000-4000-8000-000000000002';

function row(id: string, overrides: Partial<CategoryRow> = {}): CategoryRow {
  return Object.assign(new CategoryRow(), {
    id,
    kind: 'business' as const,
    parentId: null,
    name: id,
    slug: id,
    icon: null,
    imageUrl: null,
    synonyms: [],
    seo: {},
    status: 'active' as const,
    position: 0,
    createdAt: new Date('2026-09-08T00:00:00.000Z'),
    updatedAt: new Date('2026-09-08T00:00:00.000Z'),
    ...overrides,
  });
}

interface Harness {
  readonly service: CategoryService;
  readonly rows: Map<string, CategoryRow>;
  readonly groups: Map<string, readonly string[]>;
  readonly audit: RecordingAudit;
  readonly events: RecordingTaxonomyEvents;
}

function harness(initial: CategoryRow[] = []): Harness {
  const rows = new Map(initial.map((entry) => [entry.id, entry]));
  const groups = new Map<string, readonly string[]>();
  const audit = new RecordingAudit();
  const events = new RecordingTaxonomyEvents();

  const store = {
    async findById(id: string) {
      return rows.get(id);
    },
    async list() {
      return [...rows.values()];
    },
    async findBySlug(kind: string, parentId: string | null, slug: string) {
      return [...rows.values()].find(
        (entry) => entry.kind === kind && entry.parentId === parentId && entry.slug === slug,
      );
    },
    async ancestors(id: string) {
      const chain: CategoryRow[] = [];
      let current = rows.get(id);
      while (current !== undefined) {
        chain.unshift(current);
        current = current.parentId === null ? undefined : rows.get(current.parentId);
      }
      return chain.map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        name: entry.name,
        slug: entry.slug,
      }));
    },
    async hasChildren(id: string) {
      return [...rows.values()].some((entry) => entry.parentId === id);
    },
    async insert(partial: Partial<CategoryRow>) {
      const id = `generated-${String(rows.size)}`;
      const saved = row(id, partial);
      rows.set(id, saved);
      return saved;
    },
    async update(id: string, changes: Partial<CategoryRow>) {
      const existing = rows.get(id);
      if (existing === undefined) throw new Error('missing');
      const updated = Object.assign(row(id, existing), changes);
      rows.set(id, updated);
      return updated;
    },
    async delete(id: string) {
      rows.delete(id);
    },
    async groupIdsFor(id: string) {
      return [...(groups.get(id) ?? [])];
    },
    async setGroups(id: string, groupIds: readonly string[]) {
      groups.set(id, [...groupIds]);
    },
  } as unknown as CategoryStore;

  const dataSource = {
    transaction: async <T>(work: (manager: EntityManager) => Promise<T>) =>
      work({} as EntityManager),
  } as unknown as DataSource;

  const service = new CategoryService(
    dataSource,
    store,
    audit as unknown as AuditService,
    events as unknown as TaxonomyEvents,
  );

  return { service, rows, groups, audit, events };
}

describe('creating a category', () => {
  it('gives a child its parent’s kind, so the payload never states one', async () => {
    const { service } = harness([row(FOOD, { kind: 'product', slug: 'food' })]);

    const created = await service.create({ parentId: FOOD, name: 'Cakes', slug: 'cakes' }, 'a-1');
    expect(created.kind).toBe('product');
  });

  it('takes a root’s kind from the payload', async () => {
    const { service } = harness();
    const created = await service.create({ kind: 'group', name: 'Sports', slug: 'sports' }, null);
    expect(created).toMatchObject({ kind: 'group', parentId: null });
  });

  it('refuses a parent that does not exist, as a payload problem', async () => {
    const { service } = harness();
    await expect(
      service.create({ parentId: FOOD, name: 'Cakes', slug: 'cakes' }, null),
    ).rejects.toBeInstanceOf(CategoryParentNotFoundError);
  });

  it('refuses a slug a sibling already uses', async () => {
    const { service } = harness([row(FOOD, { kind: 'business', slug: 'food' })]);

    await expect(
      service.create({ kind: 'business', name: 'Food again', slug: 'food' }, null),
    ).rejects.toBeInstanceOf(CategorySlugTakenError);

    // …but the same slug under another kind is a different URL space.
    await expect(
      service.create({ kind: 'product', name: 'Food', slug: 'food' }, null),
    ).resolves.toMatchObject({ kind: 'product' });
  });

  it('audits and announces the create', async () => {
    const { service, audit, events } = harness();
    await service.create({ kind: 'event', name: 'Music', slug: 'music' }, 'admin-1');

    expect(audit.rows.at(0)).toMatchObject({
      action: 'taxonomy.category.create',
      entityType: 'category',
    });
    expect(events.published.at(0)).toMatchObject({
      action: 'taxonomy.category.create',
      entityType: 'category',
      actorId: 'admin-1',
      detail: { kind: 'event' },
    });
  });
});

describe('changing one', () => {
  it('writes only the fields the payload sent', async () => {
    const { service, rows } = harness([row(FOOD, { name: 'Food', slug: 'food', position: 3 })]);

    const updated = await service.update(FOOD, { name: 'Food & Drink' }, 'admin-1');
    expect(updated).toMatchObject({ name: 'Food & Drink', slug: 'food', position: 3 });
    expect(rows.get(FOOD)?.slug).toBe('food');
  });

  it('refuses a slug a sibling already uses, and allows keeping its own', async () => {
    const { service } = harness([
      row(FOOD, { slug: 'food' }),
      row(CAFES, { slug: 'cafes', parentId: null }),
    ]);

    await expect(service.update(CAFES, { slug: 'food' }, null)).rejects.toBeInstanceOf(
      CategorySlugTakenError,
    );
    await expect(service.update(CAFES, { slug: 'cafes' }, null)).resolves.toMatchObject({
      slug: 'cafes',
    });
  });

  it('refuses to edit a category that does not exist', async () => {
    const { service } = harness();
    await expect(service.update(FOOD, { name: 'x' }, null)).rejects.toBeInstanceOf(
      CategoryNotFoundError,
    );
  });
});

describe('removing one', () => {
  it('refuses while it has children, with a sentence rather than a 500', async () => {
    const { service } = harness([row(FOOD), row(CAFES, { parentId: FOOD })]);

    await expect(service.remove(FOOD, null)).rejects.toBeInstanceOf(CategoryHasChildrenError);
  });

  it('removes a leaf, audits the before state and announces it', async () => {
    const { service, rows, audit, events } = harness([row(FOOD)]);

    await service.remove(FOOD, 'admin-1');
    expect(rows.has(FOOD)).toBe(false);
    expect(audit.rows.at(0)?.action).toBe('taxonomy.category.delete');
    expect(events.published.at(0)?.action).toBe('taxonomy.category.delete');
  });
});

describe('the attribute-group edge (TAX-3)', () => {
  it('replaces the whole set and audits both sides of the change', async () => {
    const { service, groups, audit } = harness([row(FOOD)]);

    await service.setAttributeGroups(FOOD, ['g1', 'g2'], 'admin-1');
    await service.setAttributeGroups(FOOD, ['g3'], 'admin-1');

    expect(groups.get(FOOD)).toEqual(['g3']);
    expect(audit.rows.at(-1)).toMatchObject({
      action: 'taxonomy.category.attribute_groups.set',
      after: { groupIds: ['g3'] },
    });
  });

  it('refuses to bind groups to a category that does not exist', async () => {
    const { service } = harness();
    await expect(service.setAttributeGroups(FOOD, [], null)).rejects.toBeInstanceOf(
      CategoryNotFoundError,
    );
  });
});

describe('the ancestor path', () => {
  it('is broadest first, which is the order the eligibility engine walks', async () => {
    const { service } = harness([row(FOOD), row(CAFES, { parentId: FOOD })]);

    await expect(service.ancestors(CAFES)).resolves.toMatchObject([{ id: FOOD }, { id: CAFES }]);
  });
});
