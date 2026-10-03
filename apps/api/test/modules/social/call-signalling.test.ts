/**
 * Call signalling on `/ws/chat` — TASK-104a's "signalling tests" (`SOC-3`).
 *
 * A real Socket.IO server on an ephemeral port, the real `ChatGateway` and
 * `CallSignallingService`, and real `socket.io-client` connections for the
 * caller, the callee, the callee's second device and a stranger. Only the
 * call's state (`CallService.seatOf`), the config and Redis are fakes, so
 * what is proved is the part a fake socket cannot: who is actually in the
 * room, what actually crosses it, and that the relay-only rule is applied to
 * what the other side receives.
 */

import { createServer, type Server as HttpServer } from 'node:http';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Server, type Namespace } from 'socket.io';
import { io, type Socket as ClientSocket } from 'socket.io-client';
import {
  CALL_CLIENT_EVENTS,
  CALL_SERVER_EVENTS,
  CHAT_SERVER_EVENTS,
  configKey,
  type Call,
  type CallSignalEvent,
} from '@jeiger/contracts';

import {
  CALL_SIGNALS_PER_SOCKET,
  CallSignallingService,
  callSeatKey,
} from '../../../src/modules/social/calls/call-signalling.js';
import { ChatGateway } from '../../../src/modules/social/gateways/chat.gateway.js';
import { ConversationRulesRegistry } from '../../../src/modules/social/messaging/conversation-rules.registry.js';

const CALLER = '11111111-1111-4111-8111-111111111111';
const CALLEE = '22222222-2222-4222-8222-222222222222';
const STRANGER = '33333333-3333-4333-8333-333333333333';
const CALL_ID = '44444444-4444-4444-8444-444444444444';
const CONVERSATION = '55555555-5555-4555-8555-555555555555';

const HOST = 'candidate:1 1 udp 2122260223 192.168.1.20 54400 typ host generation 0';
const RELAY = 'candidate:4 1 udp 41885439 198.51.100.9 3478 typ relay raddr 0.0.0.0 rport 0';

function call(status: Call['status']): Call {
  return {
    id: CALL_ID,
    conversationId: CONVERSATION,
    callerId: CALLER,
    calleeId: CALLEE,
    media: 'audio',
    status,
    endReason: status === 'ended' ? 'hung_up' : null,
    startedAt: '2026-10-03T12:00:00.000Z',
    ringExpiresAt: '2026-10-03T12:00:45.000Z',
    answeredAt: status === 'ringing' ? null : '2026-10-03T12:00:10.000Z',
    endsBy: status === 'ringing' ? null : '2026-10-03T13:00:10.000Z',
    endedAt: status === 'ended' ? '2026-10-03T12:05:00.000Z' : null,
    durationSeconds: status === 'ended' ? 290 : null,
  };
}

/** The call's state, which each test sets. */
let status: Call['status'] = 'ringing';
let relayOnly = true;

const calls = {
  async seatOf(callId: string, userId: string) {
    if (callId !== CALL_ID) return null;
    const role = userId === CALLER ? 'caller' : userId === CALLEE ? 'callee' : null;
    return role === null ? null : { call: call(status), role };
  },
};

const config = {
  async get(key: string) {
    if (key === 'calls.relay_only') return relayOnly;
    return configKey(key)?.default;
  },
};

const store = new Map<string, string>();
const redis = {
  async get(key: string) {
    return store.get(key) ?? null;
  },
  async set(key: string, value: string, _ex: 'EX', _seconds: number, nx?: 'NX') {
    if (nx === 'NX' && store.has(key)) return null;
    store.set(key, value);
    return 'OK' as const;
  },
  async del(key: string) {
    return store.delete(key) ? 1 : 0;
  },
};

let http: HttpServer;
let ioServer: Server;
let nsp: Namespace;
let gateway: ChatGateway;
let port = 0;
const clients: ClientSocket[] = [];

beforeAll(async () => {
  http = createServer();
  ioServer = new Server(http, { path: '/socket.io' });
  nsp = ioServer.of('/ws/chat');

  const signalling = new CallSignallingService(calls as never, config as never, redis as never);
  gateway = new ChatGateway(
    // The token is the account id; identity is not what is under test.
    {
      authenticate: async (token: string) => ({ id: token, sessionId: `session-${token}` }),
    } as never,
    {} as never,
    {} as never,
    new ConversationRulesRegistry(),
    signalling,
  );
  Object.assign(gateway, { server: nsp });

  nsp.on('connection', (socket) => {
    socket.on(
      CALL_CLIENT_EVENTS.join,
      (payload: unknown) => void gateway.callJoin(socket, payload),
    );
    socket.on(
      CALL_CLIENT_EVENTS.signal,
      (payload: unknown) => void gateway.callSignal(socket, payload),
    );
    socket.on(
      CALL_CLIENT_EVENTS.leave,
      (payload: unknown) => void gateway.callLeave(socket, payload),
    );
    socket.on('disconnect', () => void gateway.handleDisconnect(socket));
    void gateway.handleConnection(socket).then(() => socket.emit('ready'));
  });

  await new Promise<void>((resolve) => {
    http.listen(0, () => {
      port = (http.address() as { port: number }).port;
      resolve();
    });
  });
});

afterAll(async () => {
  await ioServer.close();
});

beforeEach(() => {
  status = 'ringing';
  relayOnly = true;
  store.clear();
});

afterEach(() => {
  for (const client of clients.splice(0)) client.disconnect();
});

async function connect(userId: string): Promise<ClientSocket> {
  const socket = io(`http://127.0.0.1:${String(port)}/ws/chat`, {
    path: '/socket.io',
    transports: ['websocket'],
    auth: { token: userId },
    reconnection: false,
    forceNew: true,
  });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no ready')), 4_000);
    socket.once('ready', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  return socket;
}

/** Everything one event delivers to a socket, collected. */
function collect<T>(socket: ClientSocket, event: string): T[] {
  const seen: T[] = [];
  socket.on(event, (payload: T) => seen.push(payload));
  return seen;
}

/** Long enough for a round trip on loopback; what has not arrived by then was not sent. */
const settle = async (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

async function join(socket: ClientSocket): Promise<void> {
  socket.emit(CALL_CLIENT_EVENTS.join, { callId: CALL_ID });
  await settle();
}

function offer(sdp: string) {
  return { callId: CALL_ID, signal: { type: 'offer', sdp } };
}

describe('joining a call', () => {
  it('refuses somebody who is not a party, exactly as it refuses a call that does not exist', async () => {
    const stranger = await connect(STRANGER);
    const errors = collect<{ code: string; event: string }>(stranger, CHAT_SERVER_EVENTS.error);

    stranger.emit(CALL_CLIENT_EVENTS.join, { callId: CALL_ID });
    stranger.emit(CALL_CLIENT_EVENTS.join, { callId: '99999999-9999-4999-8999-999999999999' });
    stranger.emit(CALL_CLIENT_EVENTS.join, { callId: 'not-a-uuid' });
    await settle();

    expect(errors).toEqual([
      { code: 'not_found', event: CALL_CLIENT_EVENTS.join },
      { code: 'not_found', event: CALL_CLIENT_EVENTS.join },
      { code: 'not_found', event: CALL_CLIENT_EVENTS.join },
    ]);
    expect(store.size).toBe(0);
  });

  it('seats the caller while it rings, and the callee only once they have answered', async () => {
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const calleeErrors = collect<{ code: string }>(callee, CHAT_SERVER_EVENTS.error);

    await join(caller);
    await join(callee);
    expect(store.get(callSeatKey(CALL_ID, CALLER))).toBe(caller.id);
    expect(calleeErrors).toEqual([{ code: 'forbidden', event: CALL_CLIENT_EVENTS.join }]);

    status = 'active';
    await join(callee);
    expect(store.get(callSeatKey(CALL_ID, CALLEE))).toBe(callee.id);
  });

  it('refuses an ended call', async () => {
    status = 'ended';
    const caller = await connect(CALLER);
    const errors = collect<{ code: string }>(caller, CHAT_SERVER_EVENTS.error);
    await join(caller);
    expect(errors).toEqual([{ code: 'forbidden', event: CALL_CLIENT_EVENTS.join }]);
  });

  it('gives a person one seat: a second device is refused until the first one is gone', async () => {
    status = 'active';
    const caller = await connect(CALLER);
    const phone = await connect(CALLEE);
    const laptop = await connect(CALLEE);
    const laptopErrors = collect<{ code: string }>(laptop, CHAT_SERVER_EVENTS.error);
    const peerLeft = collect<{ callId: string; userId: string }>(
      caller,
      CALL_SERVER_EVENTS.peerLeft,
    );

    await join(caller);
    await join(phone);
    await join(laptop);
    expect(laptopErrors).toEqual([{ code: 'forbidden', event: CALL_CLIENT_EVENTS.join }]);

    phone.disconnect();
    await settle();
    expect(peerLeft).toEqual([{ callId: CALL_ID, userId: CALLEE }]);
    expect(store.has(callSeatKey(CALL_ID, CALLEE))).toBe(false);

    await join(laptop);
    expect(store.get(callSeatKey(CALL_ID, CALLEE))).toBe(laptop.id);
  });

  it('lets a device back in when the socket holding its seat died without saying so', async () => {
    status = 'active';
    // A seat left behind by a pod that crashed: the socket id names nobody.
    store.set(callSeatKey(CALL_ID, CALLEE), 'socket-from-a-dead-pod');
    const callee = await connect(CALLEE);
    const errors = collect<{ code: string }>(callee, CHAT_SERVER_EVENTS.error);
    await join(callee);
    expect(errors).toEqual([]);
    expect(store.get(callSeatKey(CALL_ID, CALLEE))).toBe(callee.id);
  });
});

describe('relaying signals', () => {
  it('relays nothing before the callee answers', async () => {
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const received = collect<CallSignalEvent>(callee, CALL_SERVER_EVENTS.signal);
    const errors = collect<{ code: string }>(caller, CHAT_SERVER_EVENTS.error);
    await join(caller);

    caller.emit(CALL_CLIENT_EVENTS.signal, offer('v=0\r\n'));
    await settle();
    expect(received).toEqual([]);
    expect(errors).toEqual([{ code: 'forbidden', event: CALL_CLIENT_EVENTS.signal }]);
  });

  it('carries an offer and an answer between the two seats, and to nobody else', async () => {
    status = 'active';
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const stranger = await connect(STRANGER);
    const atCallee = collect<CallSignalEvent>(callee, CALL_SERVER_EVENTS.signal);
    const atCaller = collect<CallSignalEvent>(caller, CALL_SERVER_EVENTS.signal);
    const atStranger = collect<CallSignalEvent>(stranger, CALL_SERVER_EVENTS.signal);
    await join(caller);
    await join(callee);

    caller.emit(CALL_CLIENT_EVENTS.signal, offer('v=0\r\na=mid:0\r\n'));
    callee.emit(CALL_CLIENT_EVENTS.signal, {
      callId: CALL_ID,
      signal: { type: 'answer', sdp: 'v=0\r\n' },
    });
    // A stranger who never sat down cannot speak into the room either.
    stranger.emit(CALL_CLIENT_EVENTS.signal, offer('v=0\r\n'));
    await settle();

    expect(atCallee).toEqual([
      { callId: CALL_ID, fromUserId: CALLER, signal: { type: 'offer', sdp: 'v=0\r\na=mid:0\r\n' } },
    ]);
    expect(atCaller).toEqual([
      { callId: CALL_ID, fromUserId: CALLEE, signal: { type: 'answer', sdp: 'v=0\r\n' } },
    ]);
    expect(atStranger).toEqual([]);
  });

  it('never lets the other side learn an address: host candidates are dropped, relay ones pass', async () => {
    status = 'active';
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const atCallee = collect<CallSignalEvent>(callee, CALL_SERVER_EVENTS.signal);
    await join(caller);
    await join(callee);

    const candidate = (line: string) => ({
      callId: CALL_ID,
      signal: { type: 'candidate', candidate: line, sdpMid: '0', sdpMLineIndex: 0 },
    });
    caller.emit(CALL_CLIENT_EVENTS.signal, candidate(HOST));
    caller.emit(CALL_CLIENT_EVENTS.signal, candidate(RELAY));
    caller.emit(
      CALL_CLIENT_EVENTS.signal,
      offer(`v=0\r\nc=IN IP4 192.168.1.20\r\na=${HOST}\r\na=${RELAY}\r\n`),
    );
    await settle();

    expect(atCallee.map((event) => event.signal)).toEqual([
      { type: 'candidate', candidate: RELAY, sdpMid: '0', sdpMLineIndex: 0 },
      { type: 'offer', sdp: `v=0\r\nc=IN IP4 0.0.0.0\r\na=${RELAY}\r\n` },
    ]);
    expect(JSON.stringify(atCallee)).not.toContain('192.168.1.20');
  });

  it('passes candidates untouched when an administrator turned relay-only off', async () => {
    status = 'active';
    relayOnly = false;
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const atCallee = collect<CallSignalEvent>(callee, CALL_SERVER_EVENTS.signal);
    await join(caller);
    await join(callee);

    caller.emit(CALL_CLIENT_EVENTS.signal, {
      callId: CALL_ID,
      signal: { type: 'candidate', candidate: HOST, sdpMid: '0', sdpMLineIndex: 0 },
    });
    await settle();
    expect(atCallee.map((event) => event.signal.type)).toEqual(['candidate']);
  });

  it('ignores a signal of the wrong shape or size', async () => {
    status = 'active';
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const atCallee = collect<CallSignalEvent>(callee, CALL_SERVER_EVENTS.signal);
    await join(caller);
    await join(callee);

    caller.emit(CALL_CLIENT_EVENTS.signal, offer('x'.repeat(16_385)));
    caller.emit(CALL_CLIENT_EVENTS.signal, { callId: CALL_ID, signal: { type: 'hangup' } });
    caller.emit(CALL_CLIENT_EVENTS.signal, {
      callId: CALL_ID,
      signal: { type: 'offer', sdp: 'v=0', extra: 1 },
    });
    await settle();
    expect(atCallee).toEqual([]);
  });

  it('cuts off a socket that floods the room', async () => {
    status = 'active';
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const atCallee = collect<CallSignalEvent>(callee, CALL_SERVER_EVENTS.signal);
    const errors = collect<{ code: string }>(caller, CHAT_SERVER_EVENTS.error);
    await join(caller);
    await join(callee);

    for (let index = 0; index < CALL_SIGNALS_PER_SOCKET + 5; index += 1) {
      caller.emit(CALL_CLIENT_EVENTS.signal, {
        callId: CALL_ID,
        signal: { type: 'candidate', candidate: RELAY, sdpMid: '0', sdpMLineIndex: 0 },
      });
    }
    await settle(800);
    expect(atCallee).toHaveLength(CALL_SIGNALS_PER_SOCKET);
    expect(errors.filter((error) => error.code === 'rate_limited')).toHaveLength(5);
  });
});

describe('telling both people a call moved', () => {
  it('rings the callee’s every device and tells the caller', async () => {
    const caller = await connect(CALLER);
    const phone = await connect(CALLEE);
    const laptop = await connect(CALLEE);
    const incoming = [
      collect<Call>(phone, CALL_SERVER_EVENTS.incoming),
      collect<Call>(laptop, CALL_SERVER_EVENTS.incoming),
    ];
    const atCaller = collect<Call>(caller, CALL_SERVER_EVENTS.updated);
    const callerIncoming = collect<Call>(caller, CALL_SERVER_EVENTS.incoming);

    await gateway.emitCall(call('ringing'));
    await settle();

    expect(incoming.map((seen) => seen.map((item) => item.id))).toEqual([[CALL_ID], [CALL_ID]]);
    expect(atCaller.map((item) => item.status)).toEqual(['ringing']);
    expect(callerIncoming).toEqual([]);
  });

  it('announces the end once to each socket, empties the room and frees both seats', async () => {
    status = 'active';
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    await join(caller);
    await join(callee);
    const atCaller = collect<Call>(caller, CALL_SERVER_EVENTS.updated);
    const atCallee = collect<Call>(callee, CALL_SERVER_EVENTS.updated);
    const signals = collect<CallSignalEvent>(callee, CALL_SERVER_EVENTS.signal);

    status = 'ended';
    await gateway.emitCall(call('ended'));
    await settle();

    // In two rooms (their own and the call's), heard once.
    expect(atCaller.map((item) => item.status)).toEqual(['ended']);
    expect(atCallee.map((item) => item.status)).toEqual(['ended']);
    expect(store.size).toBe(0);
    const rooms = await nsp.in(`call:${CALL_ID}`).fetchSockets();
    expect(rooms).toHaveLength(0);

    caller.emit(CALL_CLIENT_EVENTS.signal, offer('v=0\r\n'));
    await settle();
    expect(signals).toEqual([]);
  });
});
