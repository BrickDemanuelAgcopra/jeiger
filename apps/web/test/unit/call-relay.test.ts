/**
 * TASK-104b · the call stream (`lib/server/chat-relay.ts` `scope: 'calls'`,
 * `GET /api/chat/stream?scope=calls`).
 *
 * - The calls scope opens the chat namespace alone and forwards the two call
 *   events and nothing else; the chat scope does not forward them.
 * - The route forwards a ring with the caller's name, and writes call frames
 *   in arrival order even when the name takes longer to read than the next
 *   frame takes to arrive — a ring cancelled at once never lands after its
 *   own `ended`.
 */

import { describe, expect, it, vi } from 'vitest';

import { encodeFrame } from '@/lib/sse';

interface FakeSocket {
  readonly url: string;
  readonly handlers: Map<string, (payload?: unknown) => void>;
  on(event: string, handler: (payload?: unknown) => void): FakeSocket;
  emit(event: string, payload: unknown): void;
  disconnect(): void;
}

const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (url: string) => {
    const handlers = new Map<string, (payload?: unknown) => void>();
    const socket: FakeSocket = {
      url,
      handlers,
      on(event, handler) {
        handlers.set(event, handler);
        return socket;
      },
      emit: () => undefined,
      disconnect: () => undefined,
    };
    sockets.push(socket);
    return socket;
  },
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/env', () => ({
  serverEnv: () => ({ API_INTERNAL_URL: 'http://api.test' }),
}));

const { openRelay, RELAY_EVENTS } = await import('@/lib/server/chat-relay');

describe('openRelay', () => {
  it('opens only the chat namespace for calls, and forwards only the call events', () => {
    sockets.length = 0;
    const frames: unknown[] = [];
    openRelay({
      accessToken: 't',
      scope: 'calls',
      onEvent: (frame) => frames.push(frame),
      onClose: () => undefined,
    });
    expect(sockets.map((socket) => socket.url)).toEqual(['http://api.test/ws/chat']);
    const [chat] = sockets;
    expect([...(chat?.handlers.keys() ?? [])].sort()).toEqual(
      ['call:incoming', 'call:updated', 'connect', 'connect_error', 'disconnect'].sort(),
    );
    chat?.handlers.get('call:updated')?.({ id: 'x' });
    expect(frames).toEqual([{ event: RELAY_EVENTS.callUpdated, data: { id: 'x' } }]);
  });

  it('does not forward call events on the chat stream', () => {
    sockets.length = 0;
    openRelay({ accessToken: 't', onEvent: () => undefined, onClose: () => undefined });
    expect(sockets).toHaveLength(2);
    for (const socket of sockets) {
      expect(socket.handlers.has('call:incoming')).toBe(false);
      expect(socket.handlers.has('call:updated')).toBe(false);
    }
  });
});

describe('GET /api/chat/stream?scope=calls', () => {
  it('names the caller and keeps the frames in order', async () => {
    vi.resetModules();
    let relayed: ((frame: { event: string; data: unknown }) => void) | undefined;
    let scope: string | undefined;
    let releaseName: (name: string) => void = () => undefined;

    vi.doMock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
    vi.doMock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
    vi.doMock('@/lib/server/calls', () => ({
      callerName: () =>
        new Promise<string>((resolve) => {
          releaseName = resolve;
        }),
    }));
    vi.doMock('@/lib/server/chat-relay', () => ({
      RELAY_EVENTS: {
        open: 'relay:open',
        closed: 'relay:closed',
        callIncoming: 'call:incoming',
        callUpdated: 'call:updated',
      },
      openRelay: (options: {
        scope: string;
        onEvent: (frame: { event: string; data: unknown }) => void;
      }) => {
        scope = options.scope;
        relayed = options.onEvent;
        return { close: () => undefined };
      },
    }));

    const { GET } = await import('@/app/api/chat/stream/route');
    const abort = new AbortController();
    const response = await GET(
      new Request('http://web.test/api/chat/stream?scope=calls&conversationId=ignored', {
        signal: abort.signal,
      }),
    );
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (needle: string): Promise<void> => {
      while (!text.includes(needle)) {
        const { value } = await reader.read();
        text += decoder.decode(value);
      }
    };
    await readUntil('relay:open');
    expect(scope).toBe('calls');

    const call = {
      id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01',
      conversationId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f03',
      callerId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f04',
      calleeId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f05',
      media: 'audio',
      status: 'ringing',
      endReason: null,
      startedAt: '2026-10-03T12:00:00.000Z',
      ringExpiresAt: '2026-10-03T12:00:45.000Z',
      answeredAt: null,
      endsBy: null,
      endedAt: null,
      durationSeconds: null,
    };
    const cancelled = { ...call, status: 'ended', endReason: 'cancelled' };

    relayed?.({ event: 'call:incoming', data: call });
    relayed?.({ event: 'call:updated', data: cancelled });
    // The name is still being read; neither frame may have gone out yet.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(text).not.toContain('call:');

    releaseName('Ana');
    await readUntil('call:updated');
    const ring = encodeFrame({ event: 'call:incoming', data: { call, callerName: 'Ana' } });
    const end = encodeFrame({ event: 'call:updated', data: cancelled });
    expect(text.indexOf(ring)).toBeGreaterThan(-1);
    expect(text.indexOf(ring)).toBeLessThan(text.indexOf(end));
    abort.abort();
  });
});
