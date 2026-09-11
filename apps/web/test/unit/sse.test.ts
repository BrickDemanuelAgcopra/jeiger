/**
 * The SSE wire format (`SOC-1`, the chat relay).
 *
 * Three rules whose failure mode is a stream that looks fine and silently
 * misbehaves: a frame without its blank line is delivered one event late, a
 * newline inside the payload splits into fields the parser rejoins, and an idle
 * stream with no comment traffic is closed by whatever proxy is in the way.
 */

import { describe, expect, it } from 'vitest';

import { encodeComment, encodeFrame, SSE_HEADERS } from '@/lib/sse';

/** What `EventSource` does: split on the blank line, then parse fields. */
function parse(raw: string): { event?: string; data?: string; id?: string; retry?: string }[] {
  return raw
    .split('\n\n')
    .filter((block) => block.trim().length > 0 && !block.startsWith(':'))
    .map((block) => {
      const frame: Record<string, string> = {};
      const data: string[] = [];
      for (const line of block.split('\n')) {
        const [field, ...rest] = line.split(': ');
        const value = rest.join(': ');
        if (field === 'data') data.push(value);
        else if (field !== undefined) frame[field] = value;
      }
      if (data.length > 0) frame['data'] = data.join('\n');
      return frame;
    });
}

describe('encodeFrame', () => {
  it('ends every frame with a blank line', () => {
    // Without it, `EventSource` holds the event until the next one arrives.
    expect(encodeFrame({ event: 'message:new', data: { id: 'm1' } })).toMatch(/\n\n$/u);
  });

  it('round-trips through the parser a browser uses', () => {
    const raw = encodeFrame({ event: 'message:new', data: { id: 'm1', body: 'hello' } });
    const [frame] = parse(raw);

    expect(frame?.event).toBe('message:new');
    expect(JSON.parse(frame?.data ?? 'null')).toEqual({ id: 'm1', body: 'hello' });
  });

  it('re-prefixes every line of a multi-line payload', () => {
    // `data:` is a line field. A payload with a newline in it would otherwise
    // become two fields the parser rejoins — losing nothing here, but only
    // because it rejoins with the newline this splitting removed.
    const raw = encodeFrame({ event: 'x', data: 'first\nsecond' });

    expect(raw.split('\n').filter((line) => line.startsWith('data: '))).toHaveLength(1);
    const [frame] = parse(raw);
    expect(JSON.parse(frame?.data ?? 'null')).toBe('first\nsecond');
  });

  it('survives a payload that contains a blank line', () => {
    const raw = encodeFrame({ event: 'x', data: { note: 'a\n\nb' } });
    const frames = parse(raw);

    // One frame, not three: the JSON encoding escapes the newlines before they
    // can look like a frame boundary.
    expect(frames).toHaveLength(1);
    expect(JSON.parse(frames[0]?.data ?? 'null')).toEqual({ note: 'a\n\nb' });
  });

  it('writes `retry` and `id` only when they are given', () => {
    const bare = encodeFrame({ event: 'x', data: null });
    expect(bare).not.toContain('retry:');
    expect(bare).not.toContain('id:');

    const full = encodeFrame({ event: 'x', data: null, id: 'e1', retry: 3_000 });
    expect(full).toContain('id: e1');
    expect(full).toContain('retry: 3000');
  });

  it('truncates a fractional retry rather than emitting one', () => {
    // `retry` is milliseconds as an integer; a decimal makes the whole field
    // invalid and the browser falls back to its own default silently.
    expect(encodeFrame({ event: 'x', data: null, retry: 2_500.7 })).toContain('retry: 2500');
  });

  it('cannot be made to end a field early by a newline in the event name or id', () => {
    const raw = encodeFrame({ event: 'a\nb', data: null, id: 'c\r\nd' });

    expect(raw).toContain('event: a b');
    expect(raw).toContain('id: c d');
    expect(parse(raw)).toHaveLength(1);
  });

  it('encodes an absent payload as null rather than omitting the field', () => {
    // A frame with no `data:` line has `data === ''` at the browser, which
    // `JSON.parse` throws on.
    const [frame] = parse(encodeFrame({ event: 'x', data: undefined }));
    expect(JSON.parse(frame?.data ?? '')).toBeNull();
  });
});

describe('encodeComment', () => {
  it('is ignored by the parser and still ends with a blank line', () => {
    const raw = encodeComment('keep-alive');

    expect(raw.startsWith(':')).toBe(true);
    expect(raw).toMatch(/\n\n$/u);
    expect(parse(raw)).toEqual([]);
  });
});

describe('SSE_HEADERS', () => {
  it('names the event-stream type and forbids every kind of buffering', () => {
    expect(SSE_HEADERS['Content-Type']).toContain('text/event-stream');
    // `no-transform` stops a proxy compressing — which buffers; the nginx
    // header stops it buffering outright.
    expect(SSE_HEADERS['Cache-Control']).toContain('no-transform');
    expect(SSE_HEADERS['X-Accel-Buffering']).toBe('no');
  });

  it('is frozen, so a handler cannot mutate the shared object', () => {
    expect(Object.isFrozen(SSE_HEADERS)).toBe(true);
  });
});
