/* oxlint-disable no-await-in-loop -- publishing and sweeping are sequential on
   purpose: each step depends on the state the previous one left in Redis. */
/**
 * The event bus against a real Redis (ADR-003).
 *
 * The unit suite proves the consumer's logic against an in-memory double; this
 * proves the double is not lying about Redis. The three things only a real
 * server settles are the exact `XREADGROUP` reply shape, that `XPENDING`'s
 * delivery count increments the way the poison-message rule assumes, and that
 * `XCLAIM` refuses an entry that has not been idle long enough.
 */

import { DomainEventEnvelopeSchema, type DomainEventEnvelope } from '@jeiger/contracts';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEAD_LETTER_STREAM,
  MAX_DELIVERY_ATTEMPTS,
  streamKey,
} from '../../src/infra/event-bus/event-bus.constants.js';
import { EventBusConsumer } from '../../src/infra/event-bus/event-bus.consumer.js';
import { EventBusPublisher } from '../../src/infra/event-bus/event-bus.publisher.js';
import { EventBusRegistry } from '../../src/infra/event-bus/event-bus.registry.js';
import { OnDomainEvent } from '../../src/infra/event-bus/on-domain-event.decorator.js';
import { fieldsToRecord } from '../../src/infra/event-bus/event-envelope.js';
import { redisOptionsFor } from '../../src/infra/redis/redis.factory.js';
import type { RedisDuplicableStreams, RedisStreams } from '../../src/infra/redis/redis.types.js';

const redis = new Redis(process.env['REDIS_URL'] ?? '', redisOptionsFor('streams', 'integration'));
const streams = redis as unknown as RedisStreams;

/**
 * The publisher duplicates its connection, so it is given the real client.
 *
 * That duplication is the point of `RedisDuplicableStreams` — a publish must not
 * queue behind a consumer's blocking read — and this suite is where it can be
 * exercised against a real Redis. The duplicates are closed by
 * `onApplicationShutdown`, which each test calls where it matters.
 */
const publishable = redis as unknown as RedisDuplicableStreams;

const RESULT_STREAM = streamKey('rps.result');

function envelopeFor(payload: Record<string, unknown>): DomainEventEnvelope {
  return DomainEventEnvelopeSchema.parse({
    id: randomUUID(),
    version: 1,
    occurredAt: new Date().toISOString(),
    name: 'rps.result',
    actor: { type: 'system' },
    subject: { type: 'rps_game', id: randomUUID() },
    payload,
  });
}

/**
 * How many entries a group has claimed and not acknowledged.
 *
 * `XPENDING`'s summary form answers `[count, minId, maxId, consumers]`, and the
 * last three are `null` on an empty list — so the count is read out rather than
 * the whole tuple matched.
 */
async function pendingCount(group: string): Promise<number> {
  const summary = await redis.xpending(RESULT_STREAM, group);
  return Number(summary[0] ?? 0);
}

afterAll(async () => {
  await redis.quit();
});

beforeEach(async () => {
  await redis.del(RESULT_STREAM, DEAD_LETTER_STREAM);
});

describe('publish → consume', () => {
  it('delivers a published event to a subscriber and acknowledges it', async () => {
    const received: DomainEventEnvelope[] = [];
    const group = `cg:Test-${randomUUID().slice(0, 8)}`;
    const consumer = new EventBusConsumer(streams, group, 'Test:1', [
      {
        eventName: 'rps.result',
        handle: (event) => {
          received.push(event);
        },
        label: 'TestService.onResult',
      },
    ]);

    await consumer.ensureGroups();
    const published = await new EventBusPublisher(publishable).publish({
      name: 'rps.result',
      actor: { type: 'system' },
      subject: { type: 'rps_game', id: randomUUID() },
      payload: { winnerId: 'a', loserId: 'b' },
    });

    await expect(consumer.readOnce(1_000)).resolves.toBe(1);

    expect(received).toEqual([published.envelope]);
    // Acknowledged, so nothing is left pending for the reclaim sweep.
    expect(await pendingCount(group)).toBe(0);
  });

  it('gives every consumer group its own copy of an event', async () => {
    const first: string[] = [];
    const second: string[] = [];
    const suffix = randomUUID().slice(0, 8);

    const build = (group: string, sink: string[]) =>
      new EventBusConsumer(streams, group, `${group}:1`, [
        {
          eventName: 'rps.result',
          handle: (event) => {
            sink.push(event.id);
          },
          label: `${group}.onResult`,
        },
      ]);

    const alpha = build(`cg:Alpha-${suffix}`, first);
    const beta = build(`cg:Beta-${suffix}`, second);
    await alpha.ensureGroups();
    await beta.ensureGroups();

    const published = await new EventBusPublisher(publishable).publishEnvelope(
      envelopeFor({ winnerId: 'a' }),
    );
    expect(published).toBeTruthy();

    await alpha.readOnce(1_000);
    await beta.readOnce(1_000);

    // Fan-out: two modules reacting to the same event both see it.
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it('reads events published before the group existed', async () => {
    // Groups are created at `0`, not `$`: a deployment that adds a subscriber
    // must not silently skip everything already in the stream.
    await new EventBusPublisher(publishable).publishEnvelope(envelopeFor({ winnerId: 'early' }));

    const received: DomainEventEnvelope[] = [];
    const consumer = new EventBusConsumer(
      streams,
      `cg:Late-${randomUUID().slice(0, 8)}`,
      'Late:1',
      [
        {
          eventName: 'rps.result',
          handle: (event) => {
            received.push(event);
          },
          label: 'LateService.onResult',
        },
      ],
    );

    await consumer.ensureGroups();
    await consumer.readOnce(1_000);

    expect(received).toHaveLength(1);
  });
});

describe('pending reclaim', () => {
  it('redelivers an entry the first consumer never acknowledged', async () => {
    const group = `cg:Reclaim-${randomUUID().slice(0, 8)}`;
    const handle = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('worker died mid-handler');
      })
      .mockImplementation(() => undefined);

    const binding = { eventName: 'rps.result' as const, handle, label: 'ReclaimService.onResult' };
    const first = new EventBusConsumer(streams, group, `${group}:pod-a`, [binding]);
    const second = new EventBusConsumer(streams, group, `${group}:pod-b`, [binding]);

    await first.ensureGroups();
    await new EventBusPublisher(publishable).publishEnvelope(envelopeFor({ winnerId: 'a' }));
    await first.readOnce(1_000);

    // Left pending, because the handler threw.
    expect(await pendingCount(group)).toBe(1);

    // A second pod sweeps with a zero idle threshold, standing in for the
    // minute that would otherwise have to pass.
    await expect(second.reclaimPending(0)).resolves.toBe(1);

    expect(handle).toHaveBeenCalledTimes(2);
    expect(await pendingCount(group)).toBe(0);
  });

  it('leaves an entry alone until it has been idle long enough', async () => {
    const group = `cg:Idle-${randomUUID().slice(0, 8)}`;
    const binding = {
      eventName: 'rps.result' as const,
      handle: () => {
        throw new Error('still working');
      },
      label: 'IdleService.onResult',
    };
    const consumer = new EventBusConsumer(streams, group, `${group}:pod-a`, [binding]);

    await consumer.ensureGroups();
    await new EventBusPublisher(publishable).publishEnvelope(envelopeFor({ winnerId: 'a' }));
    await consumer.readOnce(1_000);

    // A slow handler must not have its work stolen out from under it.
    await expect(consumer.reclaimPending(60_000)).resolves.toBe(0);
    expect(await pendingCount(group)).toBe(1);
  });
});

describe('dead letter', () => {
  it('moves a message that keeps failing out of the pending list', async () => {
    const group = `cg:Poison-${randomUUID().slice(0, 8)}`;
    const consumer = new EventBusConsumer(streams, group, `${group}:pod-a`, [
      {
        eventName: 'rps.result',
        handle: () => {
          throw new Error('poison');
        },
        label: 'PoisonService.onResult',
      },
    ]);

    await consumer.ensureGroups();
    const published = await new EventBusPublisher(publishable).publishEnvelope(
      envelopeFor({ winnerId: 'a' }),
    );
    await consumer.readOnce(1_000);

    for (let sweep = 0; sweep < MAX_DELIVERY_ATTEMPTS; sweep += 1) {
      await consumer.reclaimPending(0);
    }

    // Acknowledged, so it stops blocking every later failure behind it.
    expect(await pendingCount(group)).toBe(0);

    const dead = await redis.xrange(DEAD_LETTER_STREAM, '-', '+');
    expect(dead).toHaveLength(1);

    const record = fieldsToRecord(dead[0]?.[1] ?? []);
    expect(record).toMatchObject({ sourceStream: RESULT_STREAM, sourceId: published, group });
    expect(record['reason']).toContain('unacknowledged');
  });

  it('dead-letters an entry that is not a valid envelope, without retrying it', async () => {
    const group = `cg:Garbage-${randomUUID().slice(0, 8)}`;
    const handle = vi.fn();
    const consumer = new EventBusConsumer(streams, group, `${group}:pod-a`, [
      { eventName: 'rps.result', handle, label: 'GarbageService.onResult' },
    ]);

    await consumer.ensureGroups();
    await redis.xadd(RESULT_STREAM, '*', 'name', 'nonsense');
    await consumer.readOnce(1_000);

    expect(handle).not.toHaveBeenCalled();
    expect(await redis.xlen(DEAD_LETTER_STREAM)).toBe(1);
    // Retrying will not make it parse, so it is acknowledged immediately.
    expect(await pendingCount(group)).toBe(0);
  });
});

describe('stream trimming', () => {
  it('bounds a stream with MAXLEN, so Redis memory cannot grow without limit', async () => {
    // PDD §20 names unbounded streams as an operational risk. `~` trims at
    // radix-tree node boundaries, so the length is approximate by design —
    // what matters is that the cap is applied at all.
    const publisher = new EventBusPublisher(publishable);
    for (let index = 0; index < 20; index += 1) {
      await publisher.publishEnvelope(envelopeFor({ index }));
    }

    expect(await redis.xlen(RESULT_STREAM)).toBeLessThanOrEqual(20);
  });
});

describe('delivery latency with many consumers (PRD §12 q432)', () => {
  /** One subscriber class; the fake container names each instance, which is its group. */
  class Subscriber {
    constructor(private readonly onEvent: (at: number) => void) {}

    @OnDomainEvent('rps.result')
    onResult(): void {
      this.onEvent(Date.now());
    }
  }

  it('delivers to every one of forty consumer groups in about the time of one', async () => {
    // Until P72 every consumer blocked the one shared `streams` connection for up
    // to READ_BLOCK_MS (5 s) in turn, so an event waited a round of blocks — 3.5
    // to 6 minutes in api-core with 23 consumers. With a connection per consumer
    // the blocks run side by side and delivery is bounded by the handlers.
    const count = 40;
    const deliveredAt: number[] = [];
    const suffix = randomUUID().slice(0, 8);
    const instances = Array.from(
      { length: count },
      () => new Subscriber((at) => deliveredAt.push(at)),
    );
    const real = new DiscoveryService({ values: () => [] } as never);
    const discovery = {
      getProviders: () =>
        instances.map((instance, index) => ({
          instance,
          name: `Latency${suffix}N${String(index)}`,
        })),
      getMetadataByDecorator: real.getMetadataByDecorator.bind(real),
    } as unknown as DiscoveryService;
    const registry = new EventBusRegistry(publishable, discovery, new MetadataScanner());
    const publisher = new EventBusPublisher(publishable);

    try {
      await registry.onApplicationBootstrap();
      // Let every loop reach its first parked BLOCK, the state an idle pod is in.
      await new Promise((resolve) => setTimeout(resolve, 500));

      const publishedAt = Date.now();
      await publisher.publishEnvelope(envelopeFor({ winnerId: 'a' }));
      await vi.waitFor(() => expect(deliveredAt).toHaveLength(count), {
        timeout: 10_000,
        interval: 50,
      });

      // Shared-connection behaviour would take up to count × 5 s = 200 s here.
      expect(Math.max(...deliveredAt) - publishedAt).toBeLessThan(3_000);
    } finally {
      await registry.onApplicationShutdown();
      await publisher.onApplicationShutdown();
    }
  });
});
