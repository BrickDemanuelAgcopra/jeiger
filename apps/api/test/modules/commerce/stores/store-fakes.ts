/**
 * A recording stand-in for TypeORM, shared by the commerce store suites.
 *
 * The SQL of every store runs against PostgreSQL in the integration suite;
 * these suites hold the store's own logic around it — which filters and
 * parameters a branch adds, how a `bigint` string or a `null` is mapped, and
 * what an empty answer reads as. So one object plays the `DataSource`, the
 * `EntityManager`, every `Repository` and every query builder: each method
 * call is recorded, a builder method returns the chain, and a terminal call
 * answers from a per-method queue (or a default that means "nothing there").
 * `query(sql)` answers by the first registered pattern its SQL matches, and
 * falls back to the `query` queue, then `[]`.
 *
 * `gifts/gift-store.test.ts` has the same idea with a fixed method list; this
 * one is a `Proxy` because nine stores between them call some forty methods.
 */

export interface Call {
  readonly op: string;
  readonly args: unknown[];
}

/** What a terminal method answers when no test queued anything. */
const DEFAULTS: Record<string, () => unknown> = {
  getOne: () => null,
  getMany: () => [],
  getRawOne: () => undefined,
  getRawMany: () => [],
  getCount: () => 0,
  getManyAndCount: () => [[], 0],
  getExists: () => false,
  execute: () => ({ raw: [], affected: 0 }),
  findOne: () => null,
  findOneBy: () => null,
  findOneByOrFail: () => null,
  find: () => [],
  findBy: () => [],
  count: () => 0,
  countBy: () => 0,
  exists: () => false,
  existsBy: () => false,
  update: () => ({ affected: 0 }),
  delete: () => ({ affected: 0 }),
  insert: () => ({ identifiers: [], raw: [] }),
  upsert: () => ({ identifiers: [], raw: [] }),
  increment: () => ({ affected: 0 }),
  decrement: () => ({ affected: 0 }),
};

export class Recorder {
  readonly calls: Call[] = [];
  /** Answers per method name, consumed in order. */
  private readonly queues = new Map<string, unknown[]>();
  /** `query(sql)` answers, matched by a fragment of the SQL; not consumed. */
  readonly patterns: [RegExp, unknown][] = [];
  /** The one object that is every TypeORM surface at once. */
  readonly db: Record<string, unknown>;

  constructor() {
    const handler: ProxyHandler<Record<string, unknown>> = {
      get: (_target, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        if (prop === 'manager') return this.db;
        return (...args: unknown[]) => this.invoke(prop, args);
      },
    };
    this.db = new Proxy({}, handler);
  }

  /** Queue what the next calls of `op` answer. */
  answer(op: string, ...values: unknown[]): this {
    this.queues.set(op, [...(this.queues.get(op) ?? []), ...values]);
    return this;
  }

  /** Answer every `query` whose SQL matches `pattern`. */
  on(pattern: RegExp, value: unknown): this {
    this.patterns.push([pattern, value]);
    return this;
  }

  ops(op: string): unknown[][] {
    return this.calls.filter((call) => call.op === op).map((call) => call.args);
  }

  /** Every SQL string `query` was called with. */
  sql(): string[] {
    return this.ops('query').map((args) => String(args[0]));
  }

  /** The parameters of the first `query` whose SQL matches. */
  paramsOf(pattern: RegExp): unknown[] | undefined {
    return this.ops('query').find((args) => pattern.test(String(args[0])))?.[1] as
      unknown[] | undefined;
  }

  private invoke(op: string, args: unknown[]): unknown {
    this.calls.push({ op, args });
    if (op === 'transaction') {
      const work = args.find((arg) => typeof arg === 'function') as
        ((manager: unknown) => unknown) | undefined;
      return Promise.resolve(work?.(this.db));
    }
    if (op === 'getRepository' || op === 'createQueryBuilder') return this.db;
    // `Repository.create` is synchronous and `save` answers what it saved.
    if (op === 'create') return args[0];
    const queue = this.queues.get(op);
    if (queue !== undefined && queue.length > 0) return this.settled(queue.shift());
    if (op === 'query') {
      const sql = String(args[0]);
      const matched = this.patterns.find(([pattern]) => pattern.test(sql));
      return this.settled(matched === undefined ? [] : matched[1]);
    }
    if (op === 'save') return this.settled(args[0]);
    const fallback = DEFAULTS[op];
    if (fallback !== undefined) return this.settled(fallback());
    // Anything else is a builder step: record it and keep chaining.
    return this.db;
  }

  /**
   * An answer that can also be chained: `repository.update(...)` is awaited,
   * while `builder.update().set().execute()` is not, and both are `update`.
   */
  private settled(value: unknown): unknown {
    const promise = value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    promise.catch(() => undefined);
    return new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'then') return promise.then.bind(promise);
          if (prop === 'catch') return promise.catch.bind(promise);
          if (typeof prop !== 'string') return undefined;
          return (...args: unknown[]) => this.invoke(prop, args);
        },
      },
    );
  }
}

/** A recorder plus the handles a store's constructor and methods take. */
export function recorder(): { rec: Recorder; db: never } {
  const rec = new Recorder();
  return { rec, db: rec.db as never };
}
