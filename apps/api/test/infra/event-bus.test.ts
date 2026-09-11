/* oxlint-disable no-await-in-loop -- the reclaim sweeps are deliberately
   sequential: each one depends on the delivery count the previous one left. */
/**
 * The domain event bus (ADR-003).
 *
 * The envelope codec and the consumer's acknowledgement rules are the two
 * places a mistake is silent and expensive: a codec that loses a field produces
 * events a newer consumer rejects, and an acknowledgement in the wrong place
 * loses an `event.confirmed` — which is a date nobody is told about.
 */

import { DomainEventEnvelopeSchema, type DomainEventEnvelope } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  consumerGroupName,
  consumerName,
  DEAD_LETTER_STREAM,
  MAX_DELIVERY_ATTEMPTS,
  streamKey,
} from '../../src/infra/event-bus/event-bus.constants.js';
import { EventBusConsumer } from '../../src/infra/event-bus/event-bus.consumer.js';
import { EventBusPublisher } from '../../src/infra/event-bus/event-bus.publisher.js';
import {
  decodeEnvelope,
  encodeEnvelope,
  EnvelopeDecodeError,
  fieldsToRecord,
} from '../../src/infra/event-bus/event-envelope.js';
import { FakeRedisStreams } from './support/fake-redis-streams.js';

const envelope: DomainEventEnvelope = DomainEventEnvelopeSchema.parse({
  id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6d',
  version: 1,
  occurredAt: '2026-09-06T18:00:00.000Z',
  name: 'rps.result',
  actor: { type: 'system' },
  subject: { type: 'rps_game', id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6e' },
  payload: { winnerId: 'a', loserId: 'b' },
});

describe('stream keys', () => {
  it('namespaces one stream per event name', () => {
    expect(streamKey('rps.result')).toBe('jeiger:events:rps.result');
    expect(streamKey('event.confirmed')).not.toBe(streamKey('event.cancelled'));
  });

  it('names a group by module and a consumer by module plus instance', () => {
    expect(consumerGroupName('SettlementService')).toBe('cg:SettlementService');
    expect(consumerName('SettlementService', '123-abcd')).toBe('SettlementService:123-abcd');
  });

  it('keeps the dead-letter stream out of the per-event namespace', () => {
    expect(DEAD_LETTER_STREAM).not.toBe(streamKey('rps.result'));
  });
});

describe('envelope codec', () => {
  it('round-trips', () => {
    expect(decodeEnvelope(encodeEnvelope(envelope))).toEqual(envelope);
  });

  it('keeps the correlation and causation ids when present', () => {
    const chained = { ...envelope, correlationId: 'req-1', causationId: 'evt-0' };

    expect(decodeEnvelope(encodeEnvelope(chained))).toEqual(chained);
  });

  it('omits the optional ids rather than writing "undefined"', () => {
    // `.strict()` would reject a decoded `correlationId: "undefined"`, so a
    // round-trip that survives is the assertion.
    const record = fieldsToRecord(encodeEnvelope(envelope));

    expect(record).not.toHaveProperty('correlationId');
    expect(record).not.toHaveProperty('causationId');
  });

  it('exposes name and id without parsing the payload', () => {
    // Which is what makes `XRANGE` output readable when a stream is stuck.
    const record = fieldsToRecord(encodeEnvelope(envelope));

    expect(record['name']).toBe('rps.result');
    expect(record['id']).toBe(envelope.id);
  });

  it('rejects an entry with no fields', () => {
    expect(() => decodeEnvelope(null)).toThrow(EnvelopeDecodeError);
    expect(() => decodeEnvelope([])).toThrow(EnvelopeDecodeError);
  });

  it('rejects an entry whose JSON field is corrupt', () => {
    const fields = encodeEnvelope(envelope);
    fields[fields.indexOf('payload') + 1] = '{not json';

    expect(() => decodeEnvelope(fields)).toThrow(/could not be parsed/u);
  });

  it('rejects an event name that is not in the contract', () => {
    const fields = encodeEnvelope(envelope);
    fields[fields.indexOf('name') + 1] = 'rps.definitely_not_a_real_event';

    expect(() => decodeEnvelope(fields)).toThrow(EnvelopeDecodeError);
  });
});

describe('EventBusPublisher', () => {
  it('fills in the id, version and timestamp so producers cannot disagree', async () => {
    const redis = new FakeRedisStreams();
    const result = await new EventBusPublisher(redis).publish({
      name: 'event.confirmed',
      actor: { type: 'user', id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6d' },
      subject: { type: 'event', id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6e' },
      payload: { venueId: null },
    });

    expect(result.envelope.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(result.envelope.version).toBe(1);
    expect(Date.parse(result.envelope.occurredAt)).not.toBeNaN();
    expect(result.streamId).toBeTruthy();
  });

  it('writes to the stream named after the event', async () => {
    const redis = new FakeRedisStreams();
    await new EventBusPublisher(redis).publish({
      name: 'match.created',
      actor: { type: 'system' },
      subject: { type: 'match', id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6e' },
    });

    expect(redis.entries(streamKey('match.created'))).toHaveLength(1);
    expect(redis.entries(streamKey('rps.result'))).toHaveLength(0);
  });

  it('writes through a connection of its own, not the one consumers block on', async () => {
    /*
     * Redis serves one connection's commands in order, so an `XADD` on the
     * connection a consumer is blocked on inside `XREADGROUP … BLOCK` waits for
     * that read to return. Measured on the local stack before this was fixed:
     * every write that published an event took 14–20 seconds, with PostgreSQL
     * idle and Redis answering `PING` in 0.1 ms.
     *
     * The fake returns itself from `duplicate()`, so what this asserts is that
     * the publisher *asks* for its own connection — which is the decision, and
     * the thing a refactor would quietly undo.
     */
    const redis = new FakeRedisStreams();
    const duplicate = vi.spyOn(redis, 'duplicate');

    await new EventBusPublisher(redis).publish({
      name: 'match.created',
      actor: { type: 'system' },
      subject: { type: 'match', id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6e' },
    });

    expect(duplicate).toHaveBeenCalledTimes(1);
  });

  it('closes its connection on shutdown, so a drain is not held open', async () => {
    const redis = new FakeRedisStreams();
    const publisher = new EventBusPublisher(redis);

    await publisher.onApplicationShutdown();

    // `quit()` rather than `disconnect()`: an in-flight publish finishes, which
    // is what the SIGTERM drain window `bootstrap.ts` enables is for.
    expect(redis.quitCalls).toBe(1);
  });

  it('replays an existing envelope unchanged, which is what makes a replay idempotent', async () => {
    const redis = new FakeRedisStreams();
    await new EventBusPublisher(redis).publishEnvelope(envelope);

    const [entry] = redis.entries(streamKey('rps.result'));
    expect(decodeEnvelope(entry?.fields ?? null)).toEqual(envelope);
  });

  it('refuses to publish an envelope the schema rejects', async () => {
    const redis = new FakeRedisStreams();

    await expect(
      new EventBusPublisher(redis).publish({
        name: 'rps.result',
        actor: { type: 'system' },
        // A subject id may be a uuid *or* a natural key (a flag key, a
        // `<key>@<scope>` config row), but not this: whitespace would not
        // survive a Redis Stream field or a log line. The producer is blamed
        // synchronously rather than a consumer minutes later in another process.
        subject: { type: 'rps_game', id: 'not a valid id' },
      }),
    ).rejects.toThrow();
  });
});

/** A consumer bound to one handler, over a fresh in-memory Redis. */
function consumerWith(handle: (event: DomainEventEnvelope) => unknown): {
  redis: FakeRedisStreams;
  consumer: EventBusConsumer;
  publisher: EventBusPublisher;
} {
  const redis = new FakeRedisStreams();
  const consumer = new EventBusConsumer(redis, 'cg:Test', 'Test:1', [
    { eventName: 'rps.result', handle, label: 'TestService.onResult' },
  ]);
  return { redis, consumer, publisher: new EventBusPublisher(redis) };
}

describe('EventBusConsumer', () => {
  it('reads a published event and acknowledges it', async () => {
    const handle = vi.fn();
    const { redis, consumer, publisher } = consumerWith(handle);

    await consumer.ensureGroups();
    await publisher.publishEnvelope(envelope);
    await expect(consumer.readOnce(0)).resolves.toBe(1);

    expect(handle).toHaveBeenCalledWith(envelope);
    expect(redis.pendingFor(streamKey('rps.result'), 'cg:Test')).toEqual([]);
  });

  it('tolerates a group that already exists', async () => {
    // BUSYGROUP is the normal case on every boot after the first.
    const { consumer } = consumerWith(vi.fn());

    await consumer.ensureGroups();
    await expect(consumer.ensureGroups()).resolves.toBeUndefined();
  });

  it('leaves an entry pending when the handler throws', async () => {
    const { redis, consumer, publisher } = consumerWith(() => {
      throw new Error('downstream is down');
    });

    await consumer.ensureGroups();
    await publisher.publishEnvelope(envelope);
    await consumer.readOnce(0);

    // Not acknowledged: the reclaim sweep is what brings it back. Acknowledging
    // first would turn every crashed handler into a lost event.
    expect(redis.pendingFor(streamKey('rps.result'), 'cg:Test')).toHaveLength(1);
  });

  it('redelivers an entry a dead consumer never acknowledged', async () => {
    let fail = true;
    const handle = vi.fn().mockImplementation(() => {
      if (fail) throw new Error('crashed');
    });
    const { redis, consumer, publisher } = consumerWith(handle);

    await consumer.ensureGroups();
    await publisher.publishEnvelope(envelope);
    await consumer.readOnce(0);

    fail = false;
    redis.advance(60_000);
    await expect(consumer.reclaimPending(30_000)).resolves.toBe(1);

    expect(handle).toHaveBeenCalledTimes(2);
    expect(redis.pendingFor(streamKey('rps.result'), 'cg:Test')).toEqual([]);
  });

  it('leaves an entry alone until it has been idle long enough', async () => {
    const { redis, consumer, publisher } = consumerWith(() => {
      throw new Error('crashed');
    });

    await consumer.ensureGroups();
    await publisher.publishEnvelope(envelope);
    await consumer.readOnce(0);

    // A slow handler must not have its work stolen mid-run.
    await expect(consumer.reclaimPending(30_000)).resolves.toBe(0);
    expect(redis.pendingFor(streamKey('rps.result'), 'cg:Test')).toHaveLength(1);
  });

  it('dead-letters a message that has been redelivered too many times', async () => {
    const { redis, consumer, publisher } = consumerWith(() => {
      throw new Error('poison');
    });

    await consumer.ensureGroups();
    await publisher.publishEnvelope(envelope);
    await consumer.readOnce(0);

    for (let attempt = 1; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      redis.advance(60_000);
      await consumer.reclaimPending(30_000);
    }
    redis.advance(60_000);
    await consumer.reclaimPending(30_000);

    const dead = redis.entries(DEAD_LETTER_STREAM);
    expect(dead).toHaveLength(1);
    expect(fieldsToRecord(dead[0]?.fields ?? [])).toMatchObject({
      sourceStream: streamKey('rps.result'),
      group: 'cg:Test',
      reason: expect.stringContaining('unacknowledged'),
    });
    // And acknowledged, so it stops blocking the pending list behind it.
    expect(redis.pendingFor(streamKey('rps.result'), 'cg:Test')).toEqual([]);
  });

  it('dead-letters and acknowledges an entry that cannot be decoded', async () => {
    const handle = vi.fn();
    const { redis, consumer } = consumerWith(handle);

    await consumer.ensureGroups();
    // A message a producer on a future version wrote, or a corrupted one.
    // Retrying will not make it parse.
    await redis.xadd(streamKey('rps.result'), 'MAXLEN', '~', 100, '*', 'name', 'garbage');
    await consumer.readOnce(0);

    expect(handle).not.toHaveBeenCalled();
    expect(redis.entries(DEAD_LETTER_STREAM)).toHaveLength(1);
    expect(redis.pendingFor(streamKey('rps.result'), 'cg:Test')).toEqual([]);
  });

  it('preserves the original entry in the dead letter, so it can be replayed', async () => {
    const { redis, consumer, publisher } = consumerWith(() => {
      throw new Error('poison');
    });

    await consumer.ensureGroups();
    await publisher.publishEnvelope(envelope);
    await consumer.readOnce(0);

    for (let attempt = 0; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      redis.advance(60_000);
      await consumer.reclaimPending(30_000);
    }

    const record = fieldsToRecord(redis.entries(DEAD_LETTER_STREAM)[0]?.fields ?? []);
    const original = JSON.parse(record['entry'] ?? '[]') as string[];
    // MAXLEN trimming may already have removed the source entry, so the
    // dead-letter copy has to be self-sufficient.
    expect(decodeEnvelope(original)).toEqual(envelope);
  });

  it('ignores an event it has no binding for', async () => {
    const redis = new FakeRedisStreams();
    const consumer = new EventBusConsumer(redis, 'cg:Test', 'Test:1', []);

    await consumer.ensureGroups();
    await expect(consumer.readOnce(0)).resolves.toBe(0);
    await expect(consumer.reclaimPending(0)).resolves.toBe(0);
    expect(consumer.streamKeys).toEqual([]);
  });

  it('fans an event out to every binding on the same class', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const redis = new FakeRedisStreams();
    const consumer = new EventBusConsumer(redis, 'cg:Test', 'Test:1', [
      { eventName: 'rps.result', handle: first, label: 'T.a' },
      { eventName: 'rps.result', handle: second, label: 'T.b' },
    ]);

    await consumer.ensureGroups();
    await new EventBusPublisher(redis).publishEnvelope(envelope);
    await consumer.readOnce(0);

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });
});
