/**
 * Call signalling on `/ws/chat` — TASK-104a's "signalling tests" (`SOC-3`;
 * ADR-156).
 *
 * Media and its own signalling are the self-hosted Jitsi's, so what JEIGER
 * signals is **call control**: a ring reaches the person being called, an
 * answer and a hang-up reach both people. A real Socket.IO server on an
 * ephemeral port, the real `ChatGateway`, and real `socket.io-client`
 * connections for the caller, the callee's two devices and a stranger, so
 * what is proved is who actually hears what — and that a client cannot drive
 * a call over the socket at all.
 */

import { createServer, type Server as HttpServer } from 'node:http';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Server, type Namespace } from 'socket.io';
import { io, type Socket as ClientSocket } from 'socket.io-client';
import { CALL_SERVER_EVENTS, type Call } from '@jeiger/contracts';

import { ChatGateway } from '../../../src/modules/social/gateways/chat.gateway.js';
import { ConversationRulesRegistry } from '../../../src/modules/social/messaging/conversation-rules.registry.js';

const CALLER = '11111111-1111-4111-8111-111111111111';
const CALLEE = '22222222-2222-4222-8222-222222222222';
const STRANGER = '33333333-3333-4333-8333-333333333333';
const CALL_ID = '44444444-4444-4444-8444-444444444444';

function call(status: Call['status'], overrides: Partial<Call> = {}): Call {
  return {
    id: CALL_ID,
    conversationId: '55555555-5555-4555-8555-555555555555',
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
    ...overrides,
  };
}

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
  gateway = new ChatGateway(
    // The token is the account id; identity is not what is under test.
    {
      authenticate: async (token: string) => ({ id: token, sessionId: `session-${token}` }),
    } as never,
    {} as never,
    {} as never,
    new ConversationRulesRegistry(),
  );
  Object.assign(gateway, { server: nsp });
  // Only what the gateway itself registers: the connection. No call handler exists to bind.
  nsp.on('connection', (socket) => {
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

function collect<T>(socket: ClientSocket, event: string): T[] {
  const seen: T[] = [];
  socket.on(event, (payload: T) => seen.push(payload));
  return seen;
}

/** Long enough for a round trip on loopback; what has not arrived by then was not sent. */
const settle = async (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

describe('call control on /ws/chat', () => {
  it('rings every one of the callee’s devices, tells the caller, and tells nobody else', async () => {
    const caller = await connect(CALLER);
    const phone = await connect(CALLEE);
    const laptop = await connect(CALLEE);
    const stranger = await connect(STRANGER);
    const rings = [phone, laptop].map((socket) =>
      collect<Call>(socket, CALL_SERVER_EVENTS.incoming),
    );
    const atCaller = collect<Call>(caller, CALL_SERVER_EVENTS.updated);
    const callerRings = collect<Call>(caller, CALL_SERVER_EVENTS.incoming);
    const atStranger = [
      collect<Call>(stranger, CALL_SERVER_EVENTS.incoming),
      collect<Call>(stranger, CALL_SERVER_EVENTS.updated),
    ];

    gateway.emitCall(call('ringing'));
    await settle();

    expect(rings.map((seen) => seen.map((item) => item.id))).toEqual([[CALL_ID], [CALL_ID]]);
    expect(atCaller.map((item) => item.status)).toEqual(['ringing']);
    expect(callerRings).toEqual([]);
    expect(atStranger.flat()).toEqual([]);
  });

  it('tells both people — every device, once — that the call was answered, then ended', async () => {
    const caller = await connect(CALLER);
    const phone = await connect(CALLEE);
    const laptop = await connect(CALLEE);
    const seen = [caller, phone, laptop].map((socket) =>
      collect<Call>(socket, CALL_SERVER_EVENTS.updated),
    );

    gateway.emitCall(call('active'));
    gateway.emitCall(call('ended'));
    await settle();

    // The laptop that did not answer hears it too, which is how it stops ringing.
    for (const updates of seen) {
      expect(updates.map((item) => item.status)).toEqual(['active', 'ended']);
    }
  });

  it('still tells the remaining person when the other side’s account has been erased', async () => {
    const caller = await connect(CALLER);
    const seen = collect<Call>(caller, CALL_SERVER_EVENTS.updated);
    gateway.emitCall(call('ended', { calleeId: null }));
    await settle();
    expect(seen.map((item) => item.calleeId)).toEqual([null]);
  });

  it('gives a client no way to drive a call: the old signalling events reach nobody', async () => {
    const caller = await connect(CALLER);
    const callee = await connect(CALLEE);
    const anything: unknown[] = [];
    callee.onAny((event: string, payload: unknown) => anything.push({ event, payload }));

    caller.emit('call:join', { callId: CALL_ID });
    caller.emit('call:signal', { callId: CALL_ID, signal: { type: 'offer', sdp: 'v=0' } });
    caller.emit('call:incoming', call('ringing'));
    await settle();

    expect(anything).toEqual([]);
    const rooms = await nsp.in(`call:${CALL_ID}`).fetchSockets();
    expect(rooms).toHaveLength(0);
  });
});
