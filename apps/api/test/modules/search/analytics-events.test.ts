/**
 * The platform event stream's one writer (`ANA-1`, PDD §5.1).
 *
 * Three properties, and the first one is here because it was wrong in a way
 * nothing reported. `analytics_events.properties` is a `map<text, text>`, and
 * the Cassandra driver encodes whichever of `Map` and plain object
 * `clientOptions.encoding.map` names — the default being the object. Passing a
 * `Map` is therefore not a type error, not a driver error and not a log line:
 * the column is simply written as null, and the whole payload of every event
 * disappears. It was found by reading rows back from a real cluster, which is
 * the only place it is visible.
 *
 * The other two are the ones a producer depends on: the partition key is
 * derived here rather than by the caller (a producer that computed it itself
 * could write a row nobody can find), and recording never fails the thing it
 * records.
 */

import { describe, expect, it } from 'vitest';

import { AnalyticsEventsService } from '../../../src/modules/analytics/analytics-events.service.js';
import type { CassandraService } from '../../../src/infra/cassandra/cassandra.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';

function harness(
  execute: (cql: string, params: unknown[]) => Promise<unknown> = async () => ({}),
  ttlDays: () => Promise<number> = async () => 90,
) {
  const calls: { cql: string; params: unknown[] }[] = [];
  const cassandra = {
    for: (keyspace: string) => {
      calls.push({ cql: `for:${keyspace}`, params: [] });
      return {
        execute: async (cql: string, params: unknown[]) => {
          calls.push({ cql, params });
          return execute(cql, params);
        },
      };
    },
  } as unknown as CassandraService;

  const configReads: string[] = [];
  const config = {
    get: async (key: string) => {
      configReads.push(key);
      return ttlDays();
    },
  } as unknown as ConfigStore;

  return { service: new AnalyticsEventsService(cassandra, config), calls, configReads };
}

describe('AnalyticsEventsService', () => {
  it('writes properties as a plain object, which is what the driver encodes', async () => {
    const { service, calls } = harness();

    await service.record({
      type: 'search.query',
      properties: { query: 'coffee', resultCount: '4' },
      at: new Date('2026-09-10T14:30:00Z'),
    });

    const insert = calls.find((call) => call.cql.startsWith('INSERT'));
    // `(day, hour, event_type, ts, [now()], user_id, entity_type, entity_id, region, properties) USING TTL ?`
    const properties = insert?.params[8];

    expect(properties).toEqual({ query: 'coffee', resultCount: '4' });
    // A `Map` here is silently written as null. The type is the assertion.
    expect(properties).not.toBeInstanceOf(Map);
  });

  it('derives the partition key in UTC, not from the local calendar', async () => {
    // The driver maps a JS `Date` to a CQL `date` by its *local* day, so a pod
    // in Sydney and a pod in London would otherwise write one instant into two
    // partitions.
    const { service, calls } = harness();

    await service.record({ type: 'search.query', at: new Date('2026-09-10T23:30:00Z') });

    const insert = calls.find((call) => call.cql.startsWith('INSERT'));
    expect(insert?.params[0]).toBe('2026-09-10');
    expect(insert?.params[1]).toBe(23);
  });

  it('writes into the analytics keyspace, not core', async () => {
    const { service, calls } = harness();
    await service.record({ type: 'search.query' });
    expect(calls[0]?.cql).toBe('for:analytics');
  });

  it('carries no account id, whoever the producer', async () => {
    // P89 kept P21's null (ADR-115 §2): active accounts are a HyperLogLog, so
    // no row here names a person and no erasure contributor is needed. A
    // module that stored a person's rows without registering an eraser would
    // be a module whose rows survive an erasure, silently.
    const { service, calls } = harness();
    await service.record({ type: 'search.query', entityId: null, region: 'GB' });

    const insert = calls.find((call) => call.cql.startsWith('INSERT'));
    // `(day, hour, event_type, ts, [now()], user_id, entity_type, entity_id, region, properties)`
    expect(insert?.params[4]).toBeNull();
  });

  it('expires every row after analytics.event_ttl_days (P89)', async () => {
    const { service, calls, configReads } = harness(undefined, async () => 7);
    await service.record({ type: 'search.query' });
    await service.record({ type: 'search.query' });

    const inserts = calls.filter((call) => call.cql.startsWith('INSERT'));
    expect(inserts[0]?.cql).toContain('USING TTL ?');
    expect(inserts.map((insert) => insert.params.at(-1))).toEqual([7 * 86_400, 7 * 86_400]);
    // Memoised: this is on every search's path.
    expect(configReads).toEqual(['analytics.event_ttl_days']);
  });

  it('falls back to the catalogued TTL, never to none, when config cannot be read', async () => {
    const { service, calls } = harness(undefined, async () => {
      throw new Error('postgres unreachable');
    });
    await service.record({ type: 'search.query' });
    const insert = calls.find((call) => call.cql.startsWith('INSERT'));
    expect(insert?.params.at(-1)).toBe(90 * 86_400);
  });

  it('never throws when the cluster refuses the write', async () => {
    const { service } = harness(async () => {
      throw new Error('no replicas available');
    });

    await expect(service.record({ type: 'search.query' })).resolves.toBeUndefined();
  });
});
