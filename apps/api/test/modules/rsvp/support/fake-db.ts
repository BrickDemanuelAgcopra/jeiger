/**
 * A `DataSource` and `EntityManager` stand-in for the stores' unit tests.
 *
 * The SQL itself runs against a real PostgreSQL in the integration suites;
 * what a unit test can show is the half a database cannot — which branch a
 * store takes, how it maps a raw row back into the domain, and what it does
 * when a read comes back empty. So every call is recorded, and every result is
 * either one the test queued or a neutral default (`[]`, `null`, `0`).
 *
 * Results are queued **per method** (`query`, `findOne`, `getManyAndCount`…)
 * and consumed first in, first out, which lets a test follow a store method
 * that issues several reads in order.
 */

import type { DataSource, EntityManager } from 'typeorm';

export interface Recorded {
  readonly entity: string | null;
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface FakeDb {
  readonly dataSource: DataSource;
  readonly manager: EntityManager;
  readonly calls: Recorded[];
  /** Queue the next result of `method` (a repository, builder or manager method). */
  queue(method: string, ...results: unknown[]): FakeDb;
  /** The recorded calls of one method, optionally for one entity. */
  callsOf(method: string, entity?: string): Recorded[];
  /** The parameters of the n-th raw `query`. */
  queryParams(index?: number): readonly unknown[];
  /** The SQL of the n-th raw `query`. */
  querySql(index?: number): string;
}

const DEFAULTS: Record<string, () => unknown> = {
  query: () => [],
  find: () => [],
  findBy: () => [],
  findOne: () => null,
  findOneBy: () => null,
  findOneOrFail: () => ({}),
  findOneByOrFail: () => ({}),
  count: () => 0,
  countBy: () => 0,
  exists: () => false,
  existsBy: () => false,
  findAndCount: () => [[], 0],
  update: () => ({ affected: 0 }),
  delete: () => ({ affected: 0 }),
  softDelete: () => ({ affected: 0 }),
  insert: () => ({ identifiers: [], raw: [] }),
  upsert: () => ({ identifiers: [], raw: [] }),
  increment: () => ({ affected: 0 }),
  decrement: () => ({ affected: 0 }),
  getMany: () => [],
  getOne: () => null,
  getRawMany: () => [],
  getRawOne: () => undefined,
  getManyAndCount: () => [[], 0],
  getCount: () => 0,
  execute: () => ({ affected: 0, raw: [] }),
};

function nameOf(target: unknown): string {
  if (typeof target === 'function') return target.name;
  if (typeof target === 'string') return target;
  return 'unknown';
}

export function fakeDb(): FakeDb {
  const calls: Recorded[] = [];
  const queues = new Map<string, unknown[]>();

  const next = (method: string, fallback: () => unknown): unknown => {
    const queued = queues.get(method);
    if (queued !== undefined && queued.length > 0) {
      const value = queued.shift();
      if (value instanceof Error) throw value;
      return value;
    }
    return fallback();
  };

  const builder = (entity: string): unknown => {
    const proxy: unknown = new Proxy(
      {},
      {
        get: (_target, property: string) => {
          if (property === 'then') return undefined;
          const terminal = DEFAULTS[property];
          if (terminal !== undefined && (property.startsWith('get') || property === 'execute')) {
            return async (...args: unknown[]) => {
              calls.push({ entity, method: property, args });
              return next(property, terminal);
            };
          }
          return (...args: unknown[]) => {
            calls.push({ entity, method: `qb.${property}`, args });
            return proxy;
          };
        },
      },
    );
    return proxy;
  };

  const repository = (entity: string): unknown =>
    new Proxy(
      {},
      {
        get: (_target, property: string) => {
          if (property === 'then') return undefined;
          if (property === 'create') {
            return (value: unknown) => {
              calls.push({ entity, method: 'create', args: [value] });
              return Array.isArray(value)
                ? value.map((item: unknown) => ({ ...(item as object) }))
                : { ...(value as object) };
            };
          }
          if (property === 'save') {
            return async (value: unknown) => {
              calls.push({ entity, method: 'save', args: [value] });
              return next('save', () =>
                Array.isArray(value)
                  ? value
                  : { id: `saved-${calls.length}`, ...(value as object) },
              );
            };
          }
          if (property === 'createQueryBuilder') {
            return (...args: unknown[]) => {
              calls.push({ entity, method: 'createQueryBuilder', args });
              return builder(entity);
            };
          }
          if (property === 'metadata') return { tableName: entity };
          return async (...args: unknown[]) => {
            calls.push({ entity, method: property, args });
            return next(property, DEFAULTS[property] ?? (() => undefined));
          };
        },
      },
    );

  const manager = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ entity: null, method: 'query', args: [sql, params] });
      return next('query', DEFAULTS.query as () => unknown);
    },
    getRepository: (target: unknown) => repository(nameOf(target)),
    createQueryBuilder: (...args: unknown[]) => {
      calls.push({ entity: null, method: 'createQueryBuilder', args });
      return builder(nameOf(args[0]));
    },
    transaction: async (work: (manager: EntityManager) => Promise<unknown>) =>
      work(manager as unknown as EntityManager),
  };

  const dataSource = {
    ...manager,
    manager,
    transaction: async (work: (manager: EntityManager) => Promise<unknown>) =>
      work(manager as unknown as EntityManager),
  };

  const db: FakeDb = {
    dataSource: dataSource as unknown as DataSource,
    manager: manager as unknown as EntityManager,
    calls,
    queue(method, ...results) {
      const list = queues.get(method) ?? [];
      list.push(...results);
      queues.set(method, list);
      return db;
    },
    callsOf(method, entity) {
      return calls.filter(
        (call) => call.method === method && (entity === undefined || call.entity === entity),
      );
    },
    queryParams(index = 0) {
      const call = calls.filter((c) => c.method === 'query')[index];
      if (call === undefined) throw new Error(`no query #${index} was recorded`);
      return call.args[1] as readonly unknown[];
    },
    querySql(index = 0) {
      const call = calls.filter((c) => c.method === 'query')[index];
      if (call === undefined) throw new Error(`no query #${index} was recorded`);
      return call.args[0] as string;
    },
  };
  return db;
}
