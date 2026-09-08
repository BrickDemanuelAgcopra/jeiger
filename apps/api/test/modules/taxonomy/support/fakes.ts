/**
 * Fakes for the ports `modules/taxonomy` depends on.
 *
 * The same argument `test/modules/geo/support/fakes.ts` makes: what most of
 * this module is *for* is a decision — whether a category's subtree is eligible
 * for a capability, whether a merge preserved a reference, whether a limit was
 * exceeded — and asserting a decision should not need a PostgreSQL. The parts
 * that genuinely are SQL (the hierarchy trigger, the `WITH RECURSIVE` ancestor
 * walk, the merge's `ON CONFLICT`) are asserted against a real database in
 * `test/integration/taxonomy.integration.test.ts`, because a fake cannot prove
 * a constraint refuses.
 */

import type { ConfigContext, ConfigKey, ConfigValueOf } from '@jeiger/contracts';
import { configKey } from '@jeiger/contracts';

import type { RedisKeyValue } from '../../../../src/infra/redis/redis.types.js';
import type { TaxonomyChange } from '../../../../src/modules/taxonomy/taxonomy.events.js';

/** A `ConfigStore` that serves the catalogue's own defaults, plus overrides. */
export class FakeConfigStore {
  readonly reads: string[] = [];
  private readonly overrides = new Map<string, unknown>();

  set(key: string, value: unknown): void {
    this.overrides.set(key, value);
  }

  async get<TKey extends ConfigKey>(
    key: TKey,
    _context: ConfigContext = {},
  ): Promise<ConfigValueOf<TKey>> {
    this.reads.push(key);
    if (this.overrides.has(key)) return this.overrides.get(key) as ConfigValueOf<TKey>;

    const definition = configKey(key);
    if (definition?.default === undefined) throw new Error(`no default for ${key}`);
    return definition.default as ConfigValueOf<TKey>;
  }
}

/** An in-memory `RedisKeyValue`, with a TTL a test can read back. */
export class FakeRedis implements RedisKeyValue {
  readonly store = new Map<string, { value: string; ttl: number }>();
  failGet = false;
  failSet = false;
  failDel = false;

  async get(key: string): Promise<string | null> {
    if (this.failGet) throw new Error('redis is down');
    return this.store.get(key)?.value ?? null;
  }

  async set(key: string, value: string, _token: 'EX', seconds: number): Promise<'OK' | null> {
    if (this.failSet) throw new Error('redis is down');
    this.store.set(key, { value, ttl: seconds });
    return 'OK';
  }

  async del(key: string): Promise<number> {
    if (this.failDel) throw new Error('redis is down');
    return this.store.delete(key) ? 1 : 0;
  }

  ttlOf(key: string): number | undefined {
    return this.store.get(key)?.ttl;
  }
}

/** Records what the module announced, so a test can assert the event and not the log. */
export class RecordingTaxonomyEvents {
  readonly published: TaxonomyChange[] = [];

  async publish(change: TaxonomyChange): Promise<void> {
    this.published.push(change);
  }
}

/** Records every audit row a write produced. */
export class RecordingAudit {
  readonly rows: { action: string; entityType: string; entityId: string; after: unknown }[] = [];

  async record(record: {
    action: string;
    entityType: string;
    entityId: string;
    after?: unknown;
  }): Promise<void> {
    this.rows.push({
      action: record.action,
      entityType: record.entityType,
      entityId: record.entityId,
      after: record.after ?? null,
    });
  }
}
