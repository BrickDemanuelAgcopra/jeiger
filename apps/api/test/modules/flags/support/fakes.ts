/**
 * Fakes for the three ports `FlagsService` depends on.
 *
 * They exist for the reason TASK-005's `*.types.ts` files exist: the ports are
 * narrow, so a test that asserts "a write deletes exactly one cache entry" or
 * "the audit row is written inside the transaction" needs a handful of methods,
 * not a Redis, a PostgreSQL and a Redis Streams connection. `FakeCache` is
 * re-exported from the `config` tests rather than rewritten — the two modules
 * cache through the same `RedisMultiKeyValue` port, and two copies of an
 * in-memory Redis would eventually disagree about what a miss looks like.
 */

import type { FlagState, FlagTargeting } from '@jeiger/contracts';
import type { FindOperator } from 'typeorm';

import type { PublishDomainEvent } from '../../../../src/infra/event-bus/event-bus.publisher.js';
import type { FeatureFlag } from '../../../../src/modules/flags/entities/feature-flag.entity.js';

export { FakeCache } from '../../config/support/fakes.js';

type Where = { key: string | FindOperator<string> };

/**
 * The slice of `Repository<FeatureFlag>` the service uses, backed by an array.
 *
 * `find` counts its calls, which is how the tombstone test proves a second
 * `evaluateAll` over unseeded flags does not query again.
 */
export class FakeFlagsRepository {
  rows: FeatureFlag[] = [];
  findCalls = 0;
  findOneCalls = 0;

  async find(options?: { where?: Where }): Promise<FeatureFlag[]> {
    this.findCalls += 1;
    const keys = keysOf(options?.where);
    if (keys === undefined) return [...this.rows];
    return this.rows.filter((row) => keys.includes(row.key));
  }

  async findOne(options: { where: { key: string } }): Promise<FeatureFlag | null> {
    this.findOneCalls += 1;
    return this.rows.find((row) => row.key === options.where.key) ?? null;
  }
}

/**
 * `In([...])` is a `FindOperator`; the service passes one and this reads the
 * values back out through its public `value` getter. That the operator really
 * produces the SQL this stands in for is asserted by the query running against
 * a real PostgreSQL in `test/integration/flags.integration.test.ts`.
 */
function keysOf(where: Where | undefined): string[] | undefined {
  if (where === undefined) return undefined;
  const { key } = where;
  if (typeof key === 'string') return [key];
  return Array.isArray(key.value) ? key.value : undefined;
}

/** Records what was published instead of writing to a stream. */
export class FakePublisher {
  readonly published: PublishDomainEvent[] = [];
  /** Set to make every publish throw, standing in for a Redis Streams outage. */
  failing = false;

  async publish(input: PublishDomainEvent): Promise<{ envelope: unknown; streamId: string }> {
    if (this.failing) throw new Error('streams are down');
    this.published.push(input);
    return { envelope: input, streamId: '1-0' };
  }
}

export function flagRow(
  key: string,
  state: FlagState,
  rolloutPct = 0,
  targeting: FlagTargeting = {},
): FeatureFlag {
  return {
    key,
    state,
    rolloutPct,
    targetingJson: targeting,
    updatedBy: null,
    updatedAt: new Date('2026-09-07T00:00:00.000Z'),
  };
}
