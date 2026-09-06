/**
 * The PDD §17 span attributes.
 *
 * The point worth testing is not that `setAttribute` is called — it is that a
 * raw user id cannot become one. `setTraceUserHash` takes a branded
 * `UserIdHash`, so the only way to reach it is through `hashUserId`.
 */

import { trace, type Span } from '@opentelemetry/api';
import { describe, expect, it, vi } from 'vitest';

import {
  currentTraceId,
  hashUserId,
  setTraceEventId,
  setTraceGameId,
  setTraceUserHash,
} from '../src/telemetry/span-attributes.js';

/** A span stub that records what was set on it. */
function stubActiveSpan(): { attributes: Record<string, unknown>; restore: () => void } {
  const attributes: Record<string, unknown> = {};
  const span = {
    setAttribute: (key: string, value: unknown) => {
      attributes[key] = value;
      return span;
    },
    spanContext: () => ({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 }),
  } as unknown as Span;

  const spy = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span);
  return { attributes, restore: () => spy.mockRestore() };
}

describe('hashUserId', () => {
  it('is deterministic, and different for different users', () => {
    expect(hashUserId('user-1')).toBe(hashUserId('user-1'));
    expect(hashUserId('user-1')).not.toBe(hashUserId('user-2'));
  });

  it('is 128 bits of hex, and never contains the input', () => {
    const userId = '0b2f9c1e-4a7d-4d1f-9a3b-5c6e7f801234';

    const hash = hashUserId(userId);

    expect(hash).toMatch(/^[0-9a-f]{32}$/u);
    expect(hash).not.toContain(userId);
  });
});

describe('span attributes', () => {
  it('tags the active span with event, game and hashed user', () => {
    const { attributes, restore } = stubActiveSpan();

    setTraceEventId('evt-1');
    setTraceGameId('game-1');
    setTraceUserHash(hashUserId('user-1'));
    restore();

    expect(attributes).toEqual({
      'jeiger.event_id': 'evt-1',
      'jeiger.game_id': 'game-1',
      'jeiger.user_hash': hashUserId('user-1'),
    });
  });

  it('does nothing outside a span, rather than throwing into the request path', () => {
    const spy = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(undefined);

    expect(() => setTraceEventId('evt-1')).not.toThrow();
    expect(currentTraceId()).toBeUndefined();

    spy.mockRestore();
  });

  it('reports the active trace id, which is what a log line is correlated by', () => {
    const { restore } = stubActiveSpan();

    expect(currentTraceId()).toBe('a'.repeat(32));

    restore();
  });
});
