/**
 * Small fakes for the two ports `ConfigStore` depends on.
 *
 * They exist because the ports are narrow (`RedisMultiKeyValue` is three
 * methods) — the point of TASK-005's `*.types.ts` files. A test that had to
 * stand up a real Redis to assert "a write deletes exactly one cache entry"
 * would be an integration test measuring Redis, not the invalidation rule.
 */

import type { RedisMultiKeyValue } from '../../../../src/infra/redis/redis.types.js';
import type { ConfigSetting } from '../../../../src/modules/config/entities/config-setting.entity.js';

/** An in-memory Redis with a call log, so "how many round-trips" is assertable. */
export class FakeCache implements RedisMultiKeyValue {
  readonly store = new Map<string, string>();
  readonly calls: { op: 'mget' | 'set' | 'del'; keys: string[] }[] = [];
  /** Set to make every command throw, standing in for a Redis outage. */
  failing = false;

  async mget(...keys: string[]): Promise<(string | null)[]> {
    this.calls.push({ op: 'mget', keys });
    if (this.failing) throw new Error('redis is down');
    return keys.map((key) => this.store.get(key) ?? null);
  }

  async set(key: string, value: string): Promise<'OK'> {
    this.calls.push({ op: 'set', keys: [key] });
    if (this.failing) throw new Error('redis is down');
    this.store.set(key, value);
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    this.calls.push({ op: 'del', keys });
    if (this.failing) throw new Error('redis is down');
    let removed = 0;
    for (const key of keys) if (this.store.delete(key)) removed += 1;
    return removed;
  }

  countOf(op: 'mget' | 'set' | 'del'): number {
    return this.calls.filter((call) => call.op === op).length;
  }
}

type Where = { key: string; scope: string };

/**
 * The slice of `Repository<ConfigSetting>` the store uses, backed by an array.
 *
 * `find` counts its calls, which is how the tombstone test proves a second read
 * of a key with no overrides does not query again.
 */
export class FakeSettingsRepository {
  rows: ConfigSetting[] = [];
  findCalls = 0;

  async find(options?: { where?: Where | Where[] }): Promise<ConfigSetting[]> {
    this.findCalls += 1;
    const where = options?.where;
    if (where === undefined) return [...this.rows];

    const clauses = Array.isArray(where) ? where : [where];
    return this.rows.filter((row) =>
      clauses.some(
        (clause) =>
          (clause.key === undefined || row.key === clause.key) &&
          (clause.scope === undefined || row.scope === clause.scope),
      ),
    );
  }
}

export function settingRow(key: string, scope: string, value: unknown): ConfigSetting {
  return {
    key,
    scope,
    valueJson: value,
    updatedBy: null,
    updatedAt: new Date('2026-09-07T00:00:00.000Z'),
  };
}
