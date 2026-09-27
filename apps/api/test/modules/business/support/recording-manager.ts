/**
 * A TypeORM `EntityManager`/`DataSource` stand-in that records every call and
 * answers from a small script — the `media.store.test.ts` arrangement, made
 * reusable for the stores in `business`, `group` and `content`.
 *
 * The SQL itself runs against a real PostgreSQL in the integration suites;
 * what these unit tests assert is the half a database cannot show cheaply: the
 * row → domain mapping, the early returns, and which branch a filter takes.
 *
 * - `query` answers from `options.query` — an array consumed in order, or a
 *   function of `(sql, values)` — and `[]` once nothing is left.
 * - A repository or query-builder method answers from `options.answers`, keyed
 *   `'<Entity>.<method>'` first and `'<method>'` second; a value is returned
 *   as-is, a function is called with the method's arguments. Anything
 *   unscripted gets a neutral default (`find` → `[]`, `findOne` → `null`,
 *   `getManyAndCount` → `[[], 0]`, `save`/`create` → their argument…).
 * - A `Brackets` or callback passed to a builder step is invoked with the
 *   builder, as TypeORM would, so the sub-query it builds is exercised.
 */

import { Brackets, type DataSource, type EntityManager } from 'typeorm';

export interface RecordedCall {
  readonly entity: string | null;
  readonly method: string;
  readonly args: readonly unknown[];
}

type Answer = unknown;

export interface RecordingOptions {
  readonly query?: readonly unknown[] | ((sql: string, values: readonly unknown[]) => unknown);
  readonly answers?: Readonly<Record<string, Answer>>;
}

export interface RecordingHarness {
  readonly manager: EntityManager;
  readonly dataSource: DataSource;
  readonly calls: RecordedCall[];
  /** The calls of one method, optionally narrowed to one entity. */
  callsOf(method: string, entity?: string): RecordedCall[];
  /** Every SQL string handed to `query`, in order. */
  readonly sql: string[];
}

/** A scripted answer that yields each value once, then the last one forever. */
export function sequence(...values: unknown[]): (...args: unknown[]) => unknown {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)];
    index += 1;
    return value;
  };
}

const DEFAULTS: Record<string, (args: readonly unknown[]) => unknown> = {
  find: () => [],
  findBy: () => [],
  findOne: () => null,
  findOneBy: () => null,
  findAndCount: () => [[], 0],
  findAndCountBy: () => [[], 0],
  count: () => 0,
  countBy: () => 0,
  exists: () => false,
  existsBy: () => false,
  save: (args) => args[0],
  create: (args) => args[0],
  insert: () => ({ identifiers: [], generatedMaps: [], raw: [] }),
  update: () => ({ affected: 1, raw: [], generatedMaps: [] }),
  delete: () => ({ affected: 1, raw: [] }),
  softDelete: () => ({ affected: 1, raw: [], generatedMaps: [] }),
  upsert: () => ({ identifiers: [], generatedMaps: [], raw: [] }),
  increment: () => ({ affected: 1, raw: [], generatedMaps: [] }),
  decrement: () => ({ affected: 1, raw: [], generatedMaps: [] }),
  remove: (args) => args[0],
  getMany: () => [],
  getOne: () => null,
  getManyAndCount: () => [[], 0],
  getRawMany: () => [],
  getRawOne: () => undefined,
  getCount: () => 0,
  getExists: () => false,
  execute: () => ({ affected: 1, raw: [], generatedMaps: [] }),
};

/** Builder steps that end the chain and resolve to an answer. */
const BUILDER_TERMINALS = new Set(['execute', 'stream']);

/** Builder steps that are synchronous and answer a value rather than the builder. */
const SYNC_TERMINALS: Record<string, () => unknown> = {
  getQuery: () => '(SUBQUERY)',
  getSql: () => '(SUBQUERY)',
  getParameters: () => ({}),
  getQueryAndParameters: () => ['(SUBQUERY)', []],
};

/** The entity name a repository was asked for — a class, or a string target. */
function nameOf(target: unknown): string {
  return typeof target === 'function' ? (target as { name: string }).name : String(target);
}

export function recordingManager(options: RecordingOptions = {}): RecordingHarness {
  const calls: RecordedCall[] = [];
  const sql: string[] = [];
  const answers = options.answers ?? {};
  const queued = Array.isArray(options.query) ? [...(options.query as unknown[])] : null;

  const answer = (entity: string | null, method: string, args: readonly unknown[]): unknown => {
    const keyed = entity === null ? undefined : answers[`${entity}.${method}`];
    const chosen = keyed ?? answers[method];
    if (chosen !== undefined) {
      return typeof chosen === 'function'
        ? (chosen as (...a: unknown[]) => unknown)(...args)
        : chosen;
    }
    return DEFAULTS[method]?.(args);
  };

  const builderFor = (entity: string | null): unknown => {
    const builder: unknown = new Proxy(
      {},
      {
        get: (_target, property) => {
          if (typeof property !== 'string') return undefined;
          if (property === 'then') return undefined;
          const sync = SYNC_TERMINALS[property];
          if (sync !== undefined) return sync;
          if (property === 'subQuery') {
            return () => builderFor(entity);
          }
          if (BUILDER_TERMINALS.has(property) || property.startsWith('get')) {
            return async (...args: unknown[]) => {
              calls.push({ entity, method: property, args });
              return answer(entity, property, args);
            };
          }
          return (...args: unknown[]) => {
            calls.push({ entity, method: property, args });
            for (const argument of args) {
              if (argument instanceof Brackets) argument.whereFactory(builder as never);
              else if (typeof argument === 'function') {
                try {
                  (argument as (b: unknown) => unknown)(builder);
                } catch {
                  // A callback shaped for a different builder API; recording it is enough.
                }
              }
            }
            return builder;
          };
        },
      },
    );
    return builder;
  };

  const repositoryFor = (entity: string): unknown =>
    new Proxy(
      {},
      {
        get: (_target, property) => {
          if (typeof property !== 'string') return undefined;
          if (property === 'then') return undefined;
          if (property === 'createQueryBuilder') {
            return (...args: unknown[]) => {
              calls.push({ entity, method: 'createQueryBuilder', args });
              return builderFor(entity);
            };
          }
          if (property === 'query') return runQuery;
          if (property === 'manager') return manager;
          if (property === 'create' || property === 'merge') {
            return (...args: unknown[]) => {
              calls.push({ entity, method: property, args });
              return answer(entity, 'create', args);
            };
          }
          return async (...args: unknown[]) => {
            calls.push({ entity, method: property, args });
            return answer(entity, property, args);
          };
        },
      },
    );

  const runQuery = async (text: string, values: readonly unknown[] = []): Promise<unknown> => {
    calls.push({ entity: null, method: 'query', args: [text, values] });
    sql.push(text);
    if (typeof options.query === 'function') return options.query(text, values);
    if (queued !== null && queued.length > 0) return queued.shift();
    return [];
  };

  const manager: EntityManager = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (typeof property !== 'string') return undefined;
        if (property === 'then') return undefined;
        if (property === 'query') return runQuery;
        if (property === 'getRepository') return (target: unknown) => repositoryFor(nameOf(target));
        if (property === 'transaction') {
          return async (...args: unknown[]) => {
            const run = args.find((argument) => typeof argument === 'function') as (
              m: EntityManager,
            ) => Promise<unknown>;
            return run(manager);
          };
        }
        if (property === 'createQueryBuilder') {
          return (...args: unknown[]) => {
            const entity = typeof args[0] === 'function' ? nameOf(args[0]) : null;
            calls.push({ entity, method: 'createQueryBuilder', args });
            return builderFor(entity);
          };
        }
        // `manager.findOne(Entity, options)` and friends.
        return async (target: unknown, ...args: unknown[]) => {
          const entity = nameOf(target);
          calls.push({ entity, method: property, args });
          return answer(entity, property, args);
        };
      },
    },
  ) as EntityManager;

  const dataSource = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'manager') return manager;
        if (property === 'then') return undefined;
        return (manager as unknown as Record<string | symbol, unknown>)[property];
      },
    },
  ) as DataSource;

  return {
    manager,
    dataSource,
    calls,
    sql,
    callsOf: (method, entity) =>
      calls.filter(
        (call) => call.method === method && (entity === undefined || call.entity === entity),
      ),
  };
}
