/**
 * The two PDD §14 namespaces — TASK-024's "WS auth rejection test" in its unit
 * form.
 *
 * What a fake socket proves and a real `socket.io-client` would only repeat:
 * that a socket with no token, a forged token or a revoked session is
 * **disconnected before it can join anything**, that the reason is never told
 * to the client, and that the token is read from the handshake's `auth` field
 * or an `Authorization` header and from nowhere else — a token in a query
 * parameter would end up in an access log.
 *
 * The rest is about the rooms: joining is authorized every time, because a room
 * name is a conversation id and therefore guessable; typing is refused from a
 * socket that never joined; and a new message is emitted **once** over every
 * room at a time, because Socket.IO deduplicates across the rooms of a single
 * `to()` call and not across separate calls.
 *
 * The real end-to-end handshake — a `socket.io-client` against a listening
 * server — is `test/integration/social.integration.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest';

import { ChatGateway } from '../../../src/modules/social/gateways/chat.gateway.js';
import { ConversationRulesRegistry } from '../../../src/modules/social/messaging/conversation-rules.registry.js';
import { NotificationsGateway } from '../../../src/modules/social/gateways/notifications.gateway.js';
import {
  authenticateSocket,
  conversationRoom,
  principalOf,
  tokenFrom,
  userRoom,
} from '../../../src/modules/social/gateways/ws-principal.js';
import { ALICE, BOB, CONVERSATION, conversationRow } from './support/social-fakes.js';

/** A socket with only what the code under test reads. */
function fakeSocket(handshake: Record<string, unknown> = {}, rooms: string[] = []) {
  const emitted: { event: string; payload: unknown }[] = [];
  return {
    id: 'socket-1',
    handshake,
    data: {} as Record<string, unknown>,
    rooms: new Set(rooms),
    disconnected: false,
    joined: [] as string[],
    left: [] as string[],
    emitted,
    disconnect(): void {
      this.disconnected = true;
    },
    async join(room: string): Promise<void> {
      this.joined.push(room);
      this.rooms.add(room);
    },
    async leave(room: string): Promise<void> {
      this.left.push(room);
      this.rooms.delete(room);
    },
    emit(event: string, payload: unknown): void {
      this.emitted.push({ event, payload });
    },
    to(room: string) {
      return {
        emit(event: string, payload: unknown): void {
          emitted.push({ event, payload: { room, payload } });
        },
      };
    },
  };
}

const principal = { id: ALICE, sessionId: 'session-1' };

function fakeIdentity(result: 'ok' | 'reject') {
  return {
    authenticate: vi.fn(async () => {
      if (result === 'reject') throw new Error('revoked');
      return principal;
    }),
  };
}

describe('reading the token from a handshake', () => {
  it('prefers the Socket.IO auth field, which is the one a browser can set', () => {
    const socket = fakeSocket({
      auth: { token: 'from-auth' },
      headers: { authorization: 'Bearer from-header' },
    });
    expect(tokenFrom(socket as never)).toBe('from-auth');
  });

  it('falls back to an Authorization header', () => {
    const socket = fakeSocket({ headers: { authorization: 'Bearer from-header' } });
    expect(tokenFrom(socket as never)).toBe('from-header');
  });

  it('ignores an Authorization header that is not a bearer', () => {
    const socket = fakeSocket({ headers: { authorization: 'Basic abc' } });
    expect(tokenFrom(socket as never)).toBeUndefined();
  });

  it('reads no token from anywhere else — a query parameter ends up in a log', () => {
    const socket = fakeSocket({ query: { token: 'from-query' }, auth: {}, headers: {} });
    expect(tokenFrom(socket as never)).toBeUndefined();
  });

  it('treats an empty or whitespace token as absent', () => {
    expect(tokenFrom(fakeSocket({ auth: { token: '   ' } }) as never)).toBeUndefined();
    expect(
      tokenFrom(fakeSocket({ headers: { authorization: 'Bearer ' } }) as never),
    ).toBeUndefined();
  });
});

describe('authenticating a socket', () => {
  it('disconnects a socket with no token, without asking identity', async () => {
    const identity = fakeIdentity('ok');
    const socket = fakeSocket();

    expect(await authenticateSocket(socket as never, identity as never)).toBeNull();
    expect(socket.disconnected).toBe(true);
    expect(identity.authenticate).not.toHaveBeenCalled();
  });

  it('disconnects a socket whose token identity refuses', async () => {
    // Forged, expired, revoked session, suspended account — one outcome, told
    // apart in the log and nowhere else.
    const socket = fakeSocket({ auth: { token: 'forged' } });
    expect(await authenticateSocket(socket as never, fakeIdentity('reject') as never)).toBeNull();
    expect(socket.disconnected).toBe(true);
    expect(socket.emitted).toEqual([]);
  });

  it('attaches the principal on success and uses the same call the HTTP guard makes', async () => {
    const identity = fakeIdentity('ok');
    const socket = fakeSocket({ auth: { token: 'good' } });

    expect(await authenticateSocket(socket as never, identity as never)).toEqual(principal);
    expect(principalOf(socket as never)).toEqual(principal);
    expect(identity.authenticate).toHaveBeenCalledWith('good');
  });
});

describe('/ws/chat', () => {
  function build(participant: boolean) {
    const conversations = {
      requireParticipant: vi.fn(async () => {
        if (!participant) throw new Error('not a participant');
        return {};
      }),
      activeParticipants: vi.fn(async () => [{ userId: ALICE }, { userId: BOB }]),
    };
    const gateway = new ChatGateway(
      fakeIdentity('ok') as never,
      conversations as never,
      { find: async () => conversationRow() } as never,
      new ConversationRulesRegistry(),
      // TASK-104a: call signalling, untouched by these tests.
      {} as never,
    );
    return { gateway, conversations };
  }

  it('joins the account’s own room on connect, so an unread badge moves', async () => {
    const { gateway } = build(true);
    const socket = fakeSocket({ auth: { token: 'good' } });

    await gateway.handleConnection(socket as never);
    expect(socket.joined).toEqual([userRoom(ALICE)]);
  });

  it('never joins a room when authentication fails', async () => {
    const conversations = { requireParticipant: vi.fn(), activeParticipants: vi.fn() };
    const gateway = new ChatGateway(
      fakeIdentity('reject') as never,
      conversations as never,
      { find: async () => conversationRow() } as never,
      new ConversationRulesRegistry(),
      // TASK-104a: call signalling, untouched by these tests.
      {} as never,
    );
    const socket = fakeSocket({ auth: { token: 'forged' } });

    await gateway.handleConnection(socket as never);
    expect(socket.joined).toEqual([]);
    expect(socket.disconnected).toBe(true);
  });

  it('re-authorizes every join, because a room name is a guessable id', async () => {
    const { gateway, conversations } = build(true);
    const socket = fakeSocket({ auth: { token: 'good' } });
    await gateway.handleConnection(socket as never);

    await gateway.join(socket as never, { conversationId: CONVERSATION });
    expect(conversations.requireParticipant).toHaveBeenCalledWith(CONVERSATION, ALICE);
    expect(socket.joined).toContain(conversationRoom(CONVERSATION));
  });

  it('refuses a join with the same not_found a REST read gives', async () => {
    const { gateway } = build(false);
    const socket = fakeSocket({ auth: { token: 'good' } });
    await gateway.handleConnection(socket as never);

    await gateway.join(socket as never, { conversationId: CONVERSATION });
    expect(socket.joined).not.toContain(conversationRoom(CONVERSATION));
    expect(socket.emitted.at(-1)).toEqual({
      event: 'error',
      payload: { code: 'not_found', event: 'conversation:join' },
    });
  });

  it('refuses a malformed join payload rather than throwing', async () => {
    const { gateway } = build(true);
    const socket = fakeSocket({ auth: { token: 'good' } });
    await gateway.handleConnection(socket as never);

    await gateway.join(socket as never, { conversationId: 'not-a-uuid' });
    expect(socket.emitted.at(-1)).toMatchObject({ event: 'error' });
  });

  it('disconnects an unauthenticated socket that somehow reaches a handler', async () => {
    const { gateway } = build(true);
    const socket = fakeSocket();
    await gateway.join(socket as never, { conversationId: CONVERSATION });
    expect(socket.disconnected).toBe(true);
  });

  it('relays typing only from a socket that has joined the room', async () => {
    const { gateway } = build(true);
    const socket = fakeSocket({ auth: { token: 'good' } });
    await gateway.handleConnection(socket as never);

    await gateway.handleTyping(socket as never, { conversationId: CONVERSATION, typing: true });
    expect(socket.emitted.at(-1)).toEqual({
      event: 'error',
      payload: { code: 'forbidden', event: 'conversation:typing' },
    });

    await gateway.join(socket as never, { conversationId: CONVERSATION });
    await gateway.handleTyping(socket as never, { conversationId: CONVERSATION, typing: true });
    expect(socket.emitted.at(-1)).toMatchObject({
      event: 'conversation:typing',
      payload: { room: conversationRoom(CONVERSATION), payload: { userId: ALICE, typing: true } },
    });
  });

  it('emits a new message once, over every room at a time', async () => {
    // Socket.IO deduplicates across the rooms of one `to()` call and not across
    // separate calls, so two emits would deliver twice to a client that has the
    // thread open — which is the common case.
    const { gateway } = build(true);
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    Object.defineProperty(gateway, 'server', { value: { to }, writable: true });

    await gateway.messageCreated(CONVERSATION, { id: 'm1' } as never);

    expect(to).toHaveBeenCalledTimes(1);
    expect(to).toHaveBeenCalledWith([
      conversationRoom(CONVERSATION),
      userRoom(ALICE),
      userRoom(BOB),
    ]);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('still reaches the open thread when the participants cannot be resolved', async () => {
    const conversations = {
      requireParticipant: vi.fn(),
      activeParticipants: vi.fn(async () => {
        throw new Error('postgres is down');
      }),
    };
    const gateway = new ChatGateway(
      fakeIdentity('ok') as never,
      conversations as never,
      { find: async () => conversationRow() } as never,
      new ConversationRulesRegistry(),
      // TASK-104a: call signalling, untouched by these tests.
      {} as never,
    );
    const emit = vi.fn();
    Object.defineProperty(gateway, 'server', { value: { to: () => ({ emit }) }, writable: true });

    await gateway.messageCreated(CONVERSATION, { id: 'm1' } as never);
    expect(emit).toHaveBeenCalledTimes(1);
  });
});

describe('/ws/notifications', () => {
  it('joins one room per account and offers no subscribe verb', async () => {
    const gateway = new NotificationsGateway(fakeIdentity('ok') as never);
    const socket = fakeSocket({ auth: { token: 'good' } });

    await gateway.handleConnection(socket as never);
    expect(socket.joined).toEqual([userRoom(ALICE)]);
    // Everything on this socket is addressed to the person holding it, so a
    // `join` verb would only be a way to ask for somebody else's.
    expect(Object.getOwnPropertyNames(NotificationsGateway.prototype)).not.toContain('join');
  });

  it('disconnects an unauthenticated socket before it joins', async () => {
    const gateway = new NotificationsGateway(fakeIdentity('reject') as never);
    const socket = fakeSocket({ auth: { token: 'forged' } });

    await gateway.handleConnection(socket as never);
    expect(socket.joined).toEqual([]);
    expect(socket.disconnected).toBe(true);
  });

  it('addresses an inbox item to that account’s room', async () => {
    const gateway = new NotificationsGateway(fakeIdentity('ok') as never);
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    Object.defineProperty(gateway, 'server', { value: { to }, writable: true });

    await gateway.inboxItem(BOB, { id: 'inbox-1' });
    await gateway.unread(BOB, 3);

    expect(to).toHaveBeenCalledWith(userRoom(BOB));
    expect(emit).toHaveBeenNthCalledWith(1, 'inbox:new', { id: 'inbox-1' });
    expect(emit).toHaveBeenNthCalledWith(2, 'inbox:unread', { count: 3 });
  });
});
