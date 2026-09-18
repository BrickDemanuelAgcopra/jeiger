/**
 * Fakes for the swipe feed's unit tests (P66) — the store as an in-memory map
 * with the same surface, the log as a recorder, a config store that honours
 * scope, and a Cassandra keyspace client that records statements.
 */

import type { ConfigContext, SwipeAction } from '@jeiger/contracts';
import { configKey, configScopeChain } from '@jeiger/contracts';

import type { SwipeLogEntry } from '../../../../src/modules/dating/swipes/swipe-log.service.js';
import type { SwipeRow } from '../../../../src/modules/dating/swipes/swipe.store.js';

const MANAGER = Symbol('fake-manager');

export class FakeSwipeStore {
  readonly rows = new Map<string, SwipeRow>();
  readonly locks: string[] = [];
  /** Set to make every write throw, standing in for a PostgreSQL outage. */
  failWrites = false;

  private key(actorId: string, targetId: string): string {
    return `${actorId}:${targetId}`;
  }

  seed(row: SwipeRow): void {
    this.rows.set(this.key(row.actorId, row.targetId), row);
  }

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    const before = new Map(this.rows);
    try {
      return await work(MANAGER as never);
    } catch (error) {
      this.rows.clear();
      for (const [key, row] of before) this.rows.set(key, row);
      throw error;
    }
  }

  async lockActor(_manager: unknown, actorId: string): Promise<void> {
    this.locks.push(`actor:${actorId}`);
  }

  async lockPair(_manager: unknown, a: string, b: string): Promise<void> {
    this.locks.push(`pair:${[a, b].toSorted().join(':')}`);
  }

  async row(actorId: string, targetId: string): Promise<SwipeRow | null> {
    return this.rows.get(this.key(actorId, targetId)) ?? null;
  }

  async latest(actorId: string): Promise<SwipeRow | null> {
    const mine = [...this.rows.values()].filter((row) => row.actorId === actorId);
    mine.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return mine[0] ?? null;
  }

  async upsert(
    _manager: unknown,
    input: { actorId: string; targetId: string; action: SwipeAction; at: Date },
  ): Promise<{ row: SwipeRow; inserted: boolean }> {
    if (this.failWrites) throw new Error('postgres is down');
    const key = this.key(input.actorId, input.targetId);
    const inserted = !this.rows.has(key);
    const row: SwipeRow = {
      actorId: input.actorId,
      targetId: input.targetId,
      action: input.action,
      createdAt: input.at,
      undoneAt: null,
    };
    this.rows.set(key, row);
    return { row, inserted };
  }

  async undo(
    _manager: unknown,
    input: { actorId: string; targetId: string; at: Date },
  ): Promise<SwipeRow> {
    if (this.failWrites) throw new Error('postgres is down');
    const key = this.key(input.actorId, input.targetId);
    const current = this.rows.get(key);
    if (current === undefined || current.action !== 'pass' || current.undoneAt !== null) {
      throw new Error('dating_swipes undo matched no live pass');
    }
    const row = { ...current, undoneAt: input.at };
    this.rows.set(key, row);
    return row;
  }

  async hasLiveLike(actorId: string, targetId: string): Promise<boolean> {
    const row = this.rows.get(this.key(actorId, targetId));
    return row !== undefined && row.action === 'like' && row.undoneAt === null;
  }

  async isMutualLike(a: string, b: string): Promise<boolean> {
    return (await this.hasLiveLike(a, b)) && (await this.hasLiveLike(b, a));
  }

  async liveTargetsOf(actorId: string): Promise<readonly string[]> {
    return [...this.rows.values()]
      .filter((row) => row.actorId === actorId && row.undoneAt === null)
      .map((row) => row.targetId);
  }

  async likersAmong(targetId: string, candidateIds: readonly string[]): Promise<Set<string>> {
    const found = new Set<string>();
    for (const id of candidateIds) if (await this.hasLiveLike(id, targetId)) found.add(id);
    return found;
  }

  async eraseFor(userId: string): Promise<{ asActor: number; asTarget: number }> {
    let asActor = 0;
    let asTarget = 0;
    for (const [key, row] of this.rows) {
      if (row.actorId === userId) {
        this.rows.delete(key);
        asActor += 1;
      } else if (row.targetId === userId) {
        this.rows.delete(key);
        asTarget += 1;
      }
    }
    return { asActor, asTarget };
  }

  async exportFor(userId: string): Promise<SwipeRow[]> {
    return [...this.rows.values()].filter((row) => row.actorId === userId);
  }
}

export class FakeSwipeLog {
  readonly entries: SwipeLogEntry[] = [];
  throws = false;

  async append(entry: SwipeLogEntry): Promise<void> {
    if (this.throws) throw new Error('cassandra is down');
    this.entries.push(entry);
  }

  async historyOf(): Promise<never[]> {
    return [];
  }
}

/**
 * A config store that honours `ConfigContext`, keyed `key@scope` — for the
 * plan-scoped like quota, which `FakeConfigStore` (keyed by name alone)
 * cannot express. Falls back to the catalogue default, and throws the same
 * way `ConfigStore` does when there is none.
 */
export class FakeScopedConfig {
  readonly rows = new Map<string, unknown>();

  set(key: string, scope: string, value: unknown): this {
    this.rows.set(`${key}@${scope}`, value);
    return this;
  }

  async get(key: string, context: ConfigContext = {}): Promise<never> {
    for (const scope of configScopeChain(context)) {
      const stored = this.rows.get(`${key}@${scope}`);
      if (stored !== undefined) return stored as never;
    }
    const definition = configKey(key);
    if (definition?.default !== undefined) return definition.default as never;
    // The real class throws `ConfigValueUnavailableError`; the tests that need
    // that exact class supply it through `unavailable` below.
    throw this.unavailable(key);
  }

  unavailable: (key: string) => Error = (key) => new Error(`no value for ${key}`);

  async rowsFor(
    key: string,
  ): Promise<{ key: string; scope: string; value: unknown; updatedBy: null; updatedAt: string }[]> {
    return [...this.rows]
      .filter(([stored]) => stored.startsWith(`${key}@`))
      .map(([stored, value]) => ({
        key,
        scope: stored.slice(key.length + 1),
        value,
        updatedBy: null,
        updatedAt: '2026-09-17T00:00:00.000Z',
      }));
  }
}

/** A Cassandra keyspace client that records what it was asked, for the log's own tests. */
export class FakeKeyspaceClient {
  readonly batches: { query: string; params: readonly unknown[] }[][] = [];
  readonly statements: { cql: string; params: readonly unknown[] }[] = [];
  /** What `rows()` answers. */
  answers: { get(name: string): unknown }[] = [];
  failing = false;

  async batch(statements: { query: string; params: readonly unknown[] }[]): Promise<{ rows: [] }> {
    if (this.failing) throw new Error('cassandra is down');
    this.batches.push(statements);
    return { rows: [] };
  }

  async execute(cql: string, params: readonly unknown[] = []): Promise<{ rows: [] }> {
    if (this.failing) throw new Error('cassandra is down');
    this.statements.push({ cql, params });
    return { rows: [] };
  }

  async rows(
    cql: string,
    params: readonly unknown[] = [],
  ): Promise<{ get(name: string): unknown }[]> {
    if (this.failing) throw new Error('cassandra is down');
    this.statements.push({ cql, params });
    return this.answers;
  }

  /** `SELECT now()` — one minted id per call, so a test can see both rows share it. */
  minted = 0;
  async firstRow(cql: string): Promise<{ get(name: string): unknown } | undefined> {
    if (this.failing) throw new Error('cassandra is down');
    this.statements.push({ cql, params: [] });
    this.minted += 1;
    const id = `0000000${String(this.minted)}-b2ff-11f1-8ee5-8f3d5cec6913`;
    return { get: () => id };
  }
}
