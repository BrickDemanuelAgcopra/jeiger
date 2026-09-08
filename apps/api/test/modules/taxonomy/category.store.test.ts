/**
 * `CategoryStore` — the statements it builds and the rows it maps back
 * (`TAX-1`, `TAX-3`).
 *
 * The SQL runs against a real PostgreSQL in `taxonomy.integration.test.ts`;
 * this file asserts the half a database cannot: **which values are bound, in
 * what order, and what comes back**. Three of those earn the file:
 *
 * 1. **The ancestor walk is broadest first and bounded.** The order is what
 *    `evaluateCategoryEligibility` documents and walks backwards from; the
 *    bound is what stops a chain corrupted by something that bypassed the
 *    trigger from spinning inside a request.
 * 2. **Every value is a bind parameter.** CLAUDE.md: "parameterized queries
 *    only", and a filter builder is exactly where an interpolated value creeps
 *    in.
 * 3. **A root's slug lookup uses `IsNull()`.** TypeORM refuses a bare `null` in
 *    a `where` clause, and the unit fakes matched on `===` either way — the
 *    integration suite is what caught it, and this is what keeps it caught.
 */

import { describe, expect, it } from 'vitest';
import { FindOperator, type DataSource, type EntityManager } from 'typeorm';

import { CategoryStore } from '../../../src/modules/taxonomy/categories/category.store.js';
import { MAX_CATEGORY_DEPTH } from '../../../src/modules/taxonomy/taxonomy.constants.js';

const FOOD = '55555555-5555-4555-8555-000000000001';
const CAFES = '55555555-5555-4555-8555-000000000002';
const GROUP = '55555555-5555-4555-8555-000000000003';

interface Harness {
  readonly store: CategoryStore;
  readonly queries: { sql: string; values: unknown[] }[];
  readonly repositoryCalls: { method: string; argument: unknown }[];
  readonly manager: EntityManager;
}

/** The `where` clause of a recorded repository call. */
function whereOf(call: { argument: unknown } | undefined): Record<string, unknown> {
  const argument = call?.argument as { where?: Record<string, unknown> } | undefined;
  if (argument?.where === undefined) throw new Error('the call recorded no where clause');
  return argument.where;
}

/** A DataSource that records every query and repository call it is asked to make. */
function harness(rows: unknown[] = []): Harness {
  const queries: Harness['queries'] = [];
  const repositoryCalls: Harness['repositoryCalls'] = [];

  const repository = {
    findOne: async (options: unknown) => {
      repositoryCalls.push({ method: 'findOne', argument: options });
      return rows.at(0) ?? null;
    },
    count: async (options: unknown) => {
      repositoryCalls.push({ method: 'count', argument: options });
      return rows.length;
    },
    find: async (options: unknown) => {
      repositoryCalls.push({ method: 'find', argument: options });
      return rows;
    },
    create: (row: unknown) => row,
    save: async (row: unknown) => {
      repositoryCalls.push({ method: 'save', argument: row });
      return row;
    },
    update: async (where: unknown, changes: unknown) => {
      repositoryCalls.push({ method: 'update', argument: { where, changes } });
    },
    delete: async (where: unknown) => {
      repositoryCalls.push({ method: 'delete', argument: where });
    },
    insert: async (values: unknown) => {
      repositoryCalls.push({ method: 'insert', argument: values });
    },
    createQueryBuilder: () => {
      const clauses: { sql: string; values: unknown }[] = [];
      const builder = {
        orderBy: () => builder,
        addOrderBy: () => builder,
        andWhere: (sql: string, values?: unknown) => {
          clauses.push({ sql, values: values ?? null });
          return builder;
        },
        getMany: async () => {
          repositoryCalls.push({ method: 'queryBuilder', argument: clauses });
          return rows;
        },
      };
      return builder;
    },
  };

  const manager = { getRepository: () => repository } as unknown as EntityManager;

  const dataSource = {
    manager,
    getRepository: () => repository,
    query: async (sql: string, values: unknown[] = []) => {
      queries.push({ sql, values });
      return rows;
    },
  } as unknown as DataSource;

  return { store: new CategoryStore(dataSource), queries, repositoryCalls, manager };
}

describe('the ancestor walk', () => {
  it('binds the id and the depth bound, and orders broadest first', async () => {
    // Property 1.
    const { store, queries } = harness([
      { id: FOOD, kind: 'business', name: 'Food', slug: 'food', depth: 1 },
      { id: CAFES, kind: 'business', name: 'Cafés', slug: 'cafes', depth: 0 },
    ]);

    const path = await store.ancestors(CAFES);

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('WITH RECURSIVE');
    expect(queries[0]?.sql).toContain('ORDER BY depth DESC');
    expect(queries[0]?.values).toEqual([CAFES, MAX_CATEGORY_DEPTH]);
    expect(path.map((node) => node.id)).toEqual([FOOD, CAFES]);
  });

  it('answers an empty path for a category that does not exist', async () => {
    const { store } = harness([]);
    await expect(store.ancestors(FOOD)).resolves.toEqual([]);
  });
});

describe('the filtered list', () => {
  it('binds every filter value rather than interpolating it', async () => {
    // Property 2.
    const { store, repositoryCalls } = harness([]);

    await store.list({ kind: 'business', status: 'active', parentId: FOOD });

    const clauses = repositoryCalls.at(0)?.argument as { sql: string; values: unknown }[];
    expect(clauses.map((clause) => clause.sql)).toEqual([
      'c.kind = :kind',
      'c.status = :status',
      'c.parent_id = :parentId',
    ]);
    expect(clauses.map((clause) => clause.values)).toEqual([
      { kind: 'business' },
      { status: 'active' },
      { parentId: FOOD },
    ]);
  });

  it('asks for roots with a bare IS NULL, which takes no value at all', async () => {
    const { store, repositoryCalls } = harness([]);

    await store.list({ parentId: null });

    const clauses = repositoryCalls.at(0)?.argument as { sql: string; values: unknown }[];
    expect(clauses).toEqual([{ sql: 'c.parent_id IS NULL', values: null }]);
  });

  it('adds no clause at all when nothing is filtered', async () => {
    const { store, repositoryCalls } = harness([]);

    await store.list({});
    expect(repositoryCalls.at(0)?.argument).toEqual([]);
  });
});

describe('the slug lookup', () => {
  it('uses IsNull() for a root, which is what TypeORM will accept', async () => {
    // Property 3.
    const { store, repositoryCalls } = harness([]);

    await store.findBySlug('business', null, 'food');

    const where = whereOf(repositoryCalls.at(0));
    expect(where.parentId).toBeInstanceOf(FindOperator);
    expect(where).toMatchObject({ kind: 'business', slug: 'food' });
  });

  it('uses the id itself for a child', async () => {
    const { store, repositoryCalls } = harness([]);

    await store.findBySlug('business', FOOD, 'cafes');

    expect(whereOf(repositoryCalls.at(0))).toEqual({
      kind: 'business',
      slug: 'cafes',
      parentId: FOOD,
    });
  });

  it('answers undefined rather than null, which is what the service branches on', async () => {
    const { store } = harness([]);
    await expect(store.findBySlug('business', null, 'food')).resolves.toBeUndefined();
    await expect(store.findById(FOOD)).resolves.toBeUndefined();
  });
});

describe('the rest of the surface', () => {
  it('counts children rather than loading them', async () => {
    const { store, repositoryCalls } = harness([{ id: CAFES }]);

    await expect(store.hasChildren(FOOD)).resolves.toBe(true);
    expect(repositoryCalls.at(0)).toMatchObject({
      method: 'count',
      argument: { where: { parentId: FOOD } },
    });
  });

  it('writes and reads back through the transaction’s manager', async () => {
    const { store, manager, repositoryCalls } = harness([{ id: FOOD }]);

    await store.insert({ name: 'Food' }, manager);
    await store.update(FOOD, { name: 'Food & Drink' }, manager);
    await store.delete(FOOD, manager);

    expect(repositoryCalls.map((call) => call.method)).toEqual([
      'save',
      'update',
      'findOne',
      'delete',
    ]);
  });

  it('refuses to invent a row that vanished mid-transaction', async () => {
    const { store, manager } = harness([]);
    await expect(store.update(FOOD, { name: 'x' }, manager)).rejects.toThrow(/vanished/u);
  });

  it('replaces a category’s attribute groups, positions and all', async () => {
    const { store, manager, repositoryCalls } = harness([]);

    await store.setGroups(FOOD, [GROUP, CAFES], manager);

    expect(repositoryCalls.at(0)).toMatchObject({
      method: 'delete',
      argument: { categoryId: FOOD },
    });
    expect(repositoryCalls.at(1)?.argument).toEqual([
      { categoryId: FOOD, groupId: GROUP, position: 0 },
      { categoryId: FOOD, groupId: CAFES, position: 1 },
    ]);
  });

  it('does not insert at all when the set is emptied', async () => {
    const { store, manager, repositoryCalls } = harness([]);

    await store.setGroups(FOOD, [], manager);
    expect(repositoryCalls.map((call) => call.method)).toEqual(['delete']);
  });

  it('reads a category’s groups in position order', async () => {
    const { store, repositoryCalls } = harness([{ groupId: GROUP }]);

    await expect(store.groupIdsFor(FOOD)).resolves.toEqual([GROUP]);
    expect(repositoryCalls.at(0)?.argument).toMatchObject({ order: { position: 'ASC' } });
  });
});
