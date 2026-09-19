/* oxlint-disable no-await-in-loop -- scripted replies are consumed in order. */
/**
 * The event-bus consumer against replies Redis should never send (ADR-003).
 *
 * `XREADGROUP`, `XPENDING` and `XCLAIM` answer `unknown` until proven, and the
 * consumer parses them defensively because a `TypeError` inside the read loop
 * is a consumer that silently stops consuming. So the rules pinned here are:
 * a malformed stream, entry or pending row is **skipped**, an entry whose fields
 * are missing is **dead-lettered and acknowledged** (retrying cannot make it
 * parse), a handler that throws anything leaves the entry **pending**, a read
 * that fails **backs off one block window** instead of spinning a core, and a
 * failure after `halt()` ends the loop quietly. Group creation tolerates only
 * `BUSYGROUP` — any other refusal is a boot that must not pretend to be ready.
 */

import { DomainEventEnvelopeSchema, type DomainEventEnvelope } from '@jeiger/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEAD_LETTER_STREAM,
  MAX_DELIVERY_ATTEMPTS,
  READ_BLOCK_MS,
  streamKey,
} from '../../src/infra/event-bus/event-bus.constants.js';
import {
  EventBusConsumer,
  type ConsumerBinding,
} from '../../src/infra/event-bus/event-bus.consumer.js';
import { encodeEnvelope } from '../../src/infra/event-bus/event-envelope.js';
import type { RedisStreams } from '../../src/infra/redis/redis.types.js';

const envelope: DomainEventEnvelope = DomainEventEnvelopeSchema.parse({
  id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6d',
  version: 1,
  occurredAt: '2026-09-06T18:00:00.000Z',
  name: 'rps.result',
  actor: { type: 'system' },
  subject: { type: 'rps_game', id: '0192d4f5-6b7c-7a8b-9c0d-1e2f3a4b5c6e' },
  payload: { winnerId: 'a', loserId: 'b' },
});

const KEY = streamKey('rps.result');

function stubRedis() {
  return {
    xadd: vi.fn(async () => '1-0'),
    xgroup: vi.fn(async (): Promise<unknown> => 'OK'),
    xreadgroup: vi.fn(async (): Promise<unknown> => null),
    xpending: vi.fn(async (): Promise<unknown> => []),
    xclaim: vi.fn(async (): Promise<unknown> => []),
    xack: vi.fn(async () => 1),
  };
}

function consumerOver(
  redis: ReturnType<typeof stubRedis>,
  handle: ConsumerBinding['handle'] = async () => undefined,
  bindings?: ConsumerBinding[],
): EventBusConsumer {
  return new EventBusConsumer(
    redis as unknown as RedisStreams,
    'cg:Test',
    'Test:1',
    bindings ?? [{ eventName: 'rps.result', handle, label: 'Test.onResult' }],
  );
}

const acked = (redis: ReturnType<typeof stubRedis>) =>
  redis.xack.mock.calls.map((call: unknown[]) => call[2]);
const deadLettered = (redis: ReturnType<typeof stubRedis>) =>
  redis.xadd.mock.calls.filter((call: unknown[]) => call[0] === DEAD_LETTER_STREAM);

afterEach(() => {
  vi.useRealTimers();
});

describe('reading a reply that is not the documented shape', () => {
  it('handles nothing when the reply is not an array (a BLOCK that timed out)', async () => {
    const redis = stubRedis();
    redis.xreadgroup.mockResolvedValueOnce('nil');

    expect(await consumerOver(redis).readOnce(0)).toBe(0);
    expect(redis.xack).not.toHaveBeenCalled();
  });

  it('skips malformed streams and entries, and still handles the good one', async () => {
    const redis = stubRedis();
    const handle = vi.fn(async () => undefined);
    redis.xreadgroup.mockResolvedValueOnce([
      'not-a-stream',
      [KEY],
      [42, []],
      [KEY, 'not-entries'],
      [KEY, ['short', ['1-0'], [7, []], ['2-0', encodeEnvelope(envelope)]]],
    ]);

    expect(await consumerOver(redis, handle).readOnce(0)).toBe(1);
    expect(handle).toHaveBeenCalledOnce();
    expect(acked(redis)).toEqual(['2-0']);
  });

  it('dead-letters and acknowledges an entry whose fields are missing', async () => {
    const redis = stubRedis();
    const handle = vi.fn(async () => undefined);
    redis.xreadgroup.mockResolvedValueOnce([[KEY, [['3-0', null]]]]);

    expect(await consumerOver(redis, handle).readOnce(0)).toBe(1);

    expect(handle).not.toHaveBeenCalled();
    const [letter] = deadLettered(redis);
    const fields = (letter ?? []).slice(5) as string[];
    // The original fields ride along for a replay tool; a missing set is `[]`.
    expect(fields[fields.indexOf('entry') + 1]).toBe('[]');
    expect(fields[fields.indexOf('sourceId') + 1]).toBe('3-0');
    expect(acked(redis)).toEqual(['3-0']);
  });

  it('leaves an entry pending when a handler throws something that is not an Error', async () => {
    const redis = stubRedis();
    redis.xreadgroup.mockResolvedValueOnce([[KEY, [['4-0', encodeEnvelope(envelope)]]]]);
    const second = vi.fn(async () => undefined);

    const consumer = consumerOver(redis, undefined, [
      {
        eventName: 'rps.result',
        label: 'First.throws',
        handle: async () => {
          // oxlint-disable-next-line no-throw-literal
          throw 'nope';
        },
      },
      { eventName: 'rps.result', label: 'Second.never', handle: second },
    ]);

    await consumer.readOnce(0);

    expect(second).not.toHaveBeenCalled();
    expect(redis.xack).not.toHaveBeenCalled();
  });

  it('reads nothing at all when nothing is subscribed', async () => {
    const redis = stubRedis();

    expect(await consumerOver(redis, undefined, []).readOnce(0)).toBe(0);
    expect(redis.xreadgroup).not.toHaveBeenCalled();
  });
});

describe('reclaiming', () => {
  it('ignores pending rows it cannot read', async () => {
    const redis = stubRedis();
    redis.xpending.mockResolvedValueOnce([
      'row',
      ['5-0', 'Test:0', 90_000],
      [5, 'Test:0', 90_000, 1],
      ['6-0', 'Test:0', 90_000, 'many'],
    ]);

    expect(await consumerOver(redis).reclaimPending(0)).toBe(0);
    expect(redis.xclaim).not.toHaveBeenCalled();
  });

  it('handles nothing when the pending reply is not an array', async () => {
    const redis = stubRedis();
    redis.xpending.mockResolvedValueOnce(null);

    expect(await consumerOver(redis).reclaimPending(0)).toBe(0);
  });

  it('leaves an entry another consumer claimed first', async () => {
    const redis = stubRedis();
    redis.xpending.mockResolvedValueOnce([['7-0', 'Test:0', 90_000, 1]]);
    redis.xclaim.mockResolvedValueOnce([]);

    expect(await consumerOver(redis).reclaimPending(0)).toBe(0);
    expect(redis.xack).not.toHaveBeenCalled();
  });

  it('dead-letters an entry at the delivery limit, naming the attempts', async () => {
    const redis = stubRedis();
    const handle = vi.fn(async () => undefined);
    redis.xpending.mockResolvedValueOnce([['8-0', 'Test:0', 90_000, MAX_DELIVERY_ATTEMPTS]]);
    redis.xclaim.mockResolvedValueOnce([['8-0', encodeEnvelope(envelope)]]);

    expect(await consumerOver(redis, handle).reclaimPending(0)).toBe(1);

    expect(handle).not.toHaveBeenCalled();
    const fields = (deadLettered(redis)[0] ?? []).slice(5) as string[];
    expect(fields[fields.indexOf('reason') + 1]).toBe(
      `unacknowledged after ${MAX_DELIVERY_ATTEMPTS + 1} deliveries`,
    );
    expect(acked(redis)).toEqual(['8-0']);
  });

  it('re-delivers an entry under the limit to its handlers', async () => {
    const redis = stubRedis();
    const handle = vi.fn(async () => undefined);
    redis.xpending.mockResolvedValueOnce([['9-0', 'Test:0', 90_000, '2']]);
    redis.xclaim.mockResolvedValueOnce([['9-0', encodeEnvelope(envelope)]]);

    expect(await consumerOver(redis, handle).reclaimPending(0)).toBe(1);
    expect(handle).toHaveBeenCalledWith(envelope);
    expect(acked(redis)).toEqual(['9-0']);
  });
});

describe('creating groups', () => {
  it('treats BUSYGROUP as the normal case on every boot after the first', async () => {
    const redis = stubRedis();
    redis.xgroup.mockRejectedValueOnce(new Error('BUSYGROUP Consumer Group name already exists'));

    await expect(consumerOver(redis).ensureGroups()).resolves.toBeUndefined();
  });

  it('refuses to boot past any other refusal, Error or not', async () => {
    const redis = stubRedis();
    redis.xgroup.mockRejectedValueOnce(new Error('NOPERM this user has no permissions'));
    await expect(consumerOver(redis).ensureGroups()).rejects.toThrow(/NOPERM/u);

    redis.xgroup.mockRejectedValueOnce('BUSYGROUP but not an Error');
    await expect(consumerOver(redis).ensureGroups()).rejects.toBe('BUSYGROUP but not an Error');
  });
});

describe('the read loop', () => {
  it('does not start, or create groups, with nothing subscribed', async () => {
    const redis = stubRedis();
    const consumer = consumerOver(redis, undefined, []);

    await consumer.start();
    consumer.startReading();
    await consumer.stop();

    expect(redis.xgroup).not.toHaveBeenCalled();
    expect(redis.xreadgroup).not.toHaveBeenCalled();
  });

  it('starts once however often it is asked', async () => {
    const redis = stubRedis();
    const consumer = consumerOver(redis);
    let release: (() => void) | undefined;
    // A read parked on BLOCK until the test lets it go.
    redis.xreadgroup.mockImplementation(
      async () =>
        new Promise((resolve) => {
          release = () => resolve(null);
        }),
    );

    await consumer.start();
    await consumer.start();
    consumer.startReading();
    consumer.halt();
    release?.();
    await consumer.stop();

    expect(redis.xgroup).toHaveBeenCalledOnce();
    expect(redis.xreadgroup).toHaveBeenCalledOnce();
  });

  it('backs off one block window after a failed read, then reads again', async () => {
    vi.useFakeTimers();
    const redis = stubRedis();
    const consumer = consumerOver(redis);
    redis.xreadgroup
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockRejectedValueOnce('connection reset')
      .mockImplementation(async () => {
        consumer.halt();
        return null;
      });

    consumer.startReading();
    await vi.advanceTimersByTimeAsync(0);
    expect(redis.xreadgroup).toHaveBeenCalledTimes(1);

    // Not a tight loop: nothing is read again until the window has passed.
    await vi.advanceTimersByTimeAsync(READ_BLOCK_MS - 1);
    expect(redis.xreadgroup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(redis.xreadgroup).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(READ_BLOCK_MS);
    await consumer.stop();
    expect(redis.xreadgroup).toHaveBeenCalledTimes(3);
  });

  it('ends quietly when the read fails because it was halted', async () => {
    vi.useFakeTimers();
    const redis = stubRedis();
    const consumer = consumerOver(redis);
    redis.xreadgroup.mockImplementationOnce(async () => {
      // What a disconnect during shutdown looks like from inside the loop.
      consumer.halt();
      throw new Error('Connection is closed.');
    });

    consumer.startReading();
    // Resolves without advancing any timer: no back-off after a halt.
    await consumer.stop();
    expect(redis.xreadgroup).toHaveBeenCalledOnce();
  });
});
