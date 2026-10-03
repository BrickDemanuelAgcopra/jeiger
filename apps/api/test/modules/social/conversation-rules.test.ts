/**
 * The `match` conversation kind on the social side (P67 · `DATE-4`):
 * `ConversationRulesRegistry` (a gated kind nobody governs refuses; a
 * contributor that throws refuses; an ungated kind is untouched), the send
 * path (`locked` with the owner's reason, before any allowance is spent;
 * `afterSent` and `dating.message` after a send that landed), the chat
 * gateway's typing relay (the same gate), and `MATCH_CHATS` (one chat per
 * match, both members, hide leaves both, reopen brings both back).
 */

import { describe, expect, it, vi } from 'vitest';
import { CHAT_CLIENT_EVENTS, CHAT_SERVER_EVENTS, MATCH_CHAT_SUBJECT } from '@jeiger/contracts';

import { ChatGateway } from '../../../src/modules/social/gateways/chat.gateway.js';
import { SOCKET_PRINCIPAL } from '../../../src/modules/social/gateways/ws-principal.js';
import { BusinessInboxService } from '../../../src/modules/social/inbox/business-inbox.service.js';
import {
  ConversationRulesRegistry,
  type ConversationRulesContributor,
} from '../../../src/modules/social/messaging/conversation-rules.registry.js';
import { ConversationService } from '../../../src/modules/social/messaging/conversation.service.js';
import { MatchChatsService } from '../../../src/modules/social/messaging/match-chats.service.js';
import {
  MessageRejectedError,
  MessageService,
} from '../../../src/modules/social/messaging/message.service.js';
import { MessagingRulesService } from '../../../src/modules/social/messaging/messaging-rules.service.js';
import {
  ALICE,
  BOB,
  CAROL,
  CONVERSATION,
  FakeBlockStore,
  FakeChatBroadcaster,
  FakeConversationStore,
  FakeEntitlements,
  FakeFriendStore,
  FakeMediaLookup,
  FakeMessageStore,
  FakeMessagingPolicy,
  FakeNotifications,
  FakeSocialEvents,
  FakeSpamLimiter,
  SEND_CONTEXT,
  conversationRow,
  fakeConfig,
  fakeDataSource,
  participantRow,
  FakeChatExtras,
  FakeMessageReview,
} from './support/social-fakes.js';

const MATCH_ID = '99999999-0000-4000-8000-000000000001';
const NOW = new Date('2026-09-17T12:00:00.000Z');

const matchConversation = () =>
  conversationRow({ kind: 'match', subjectType: MATCH_CHAT_SUBJECT, subjectId: MATCH_ID });

/** A contributor that refuses everybody but `mover` until `moved`. */
function firstMoveContributor(mover: string): ConversationRulesContributor & {
  moved: boolean;
  sent: { conversationId: string; senderId: string }[];
  throws: boolean;
} {
  return {
    kind: 'match',
    moved: false,
    sent: [],
    throws: false,
    async maySend(_conversation, senderId) {
      if (this.throws) throw new Error('dating is down');
      if (this.moved || senderId === mover) return { allowed: true };
      return { allowed: false, reason: 'first_move' };
    },
    async afterSent(conversation, senderId) {
      this.sent.push({ conversationId: conversation.id, senderId });
      this.moved = true;
    },
  };
}

describe('ConversationRulesRegistry', () => {
  const direct = conversationRow();

  it('leaves an ungated kind alone and refuses a gated kind nobody governs', async () => {
    const registry = new ConversationRulesRegistry();
    expect(registry.claimed()).toEqual([]);
    expect(registry.isGated('direct')).toBe(false);
    expect(registry.isGated('match')).toBe(true);
    expect(await registry.maySend(direct, ALICE)).toEqual({ allowed: true });
    expect(await registry.maySend(matchConversation(), ALICE)).toEqual({
      allowed: false,
      reason: null,
    });
  });

  it('asks the contributor for its kind, refuses when it throws, and registers each kind once', async () => {
    const registry = new ConversationRulesRegistry();
    const contributor = firstMoveContributor(ALICE);
    registry.register(contributor);
    expect(registry.claimed()).toEqual(['match']);
    expect(() => registry.register(firstMoveContributor(BOB))).toThrow(/already registered/u);

    expect(await registry.maySend(matchConversation(), ALICE, NOW)).toEqual({ allowed: true });
    expect(await registry.maySend(matchConversation(), BOB, NOW)).toEqual({
      allowed: false,
      reason: 'first_move',
    });
    contributor.throws = true;
    expect(await registry.maySend(matchConversation(), ALICE, NOW)).toEqual({
      allowed: false,
      reason: null,
    });
  });

  it('afterSent reaches the contributor and swallows its failure', async () => {
    const registry = new ConversationRulesRegistry();
    registry.register({
      kind: 'match',
      maySend: async () => ({ allowed: true }),
      afterSent: async () => {
        throw new Error('dating is down');
      },
    });
    await expect(registry.afterSent(matchConversation(), ALICE, NOW)).resolves.toBeUndefined();
    await expect(registry.afterSent(direct, ALICE, NOW)).resolves.toBeUndefined();
  });
});

function buildSendPath() {
  const store = new FakeConversationStore();
  const messages = new FakeMessageStore();
  const blocks = new FakeBlockStore();
  const friends = new FakeFriendStore();
  const rules = new MessagingRulesService(fakeConfig({}));
  const limiter = new FakeSpamLimiter();
  const events = new FakeSocialEvents();
  const policy = new FakeMessagingPolicy();
  const rbac = { assignmentsAt: async () => [], can: async () => false };
  const inbox = new BusinessInboxService(
    store as never,
    rbac as never,
    rules,
    limiter as never,
    events as never,
    // P84b: whether `conversations.ai_summary` may be rendered. The kill
    // switch and `ai_lead_summaries` both answer through these two.
    fakeConfig() as never,
    { isOn: async () => true } as never,
  );
  const conversations = new ConversationService(
    fakeDataSource(),
    store as never,
    messages as never,
    blocks as never,
    friends as never,
    rules,
    limiter as never,
    events as never,
    inbox,
    policy,
  );
  const notifications = new FakeNotifications();
  const registry = new ConversationRulesRegistry();
  const messageService = new MessageService(
    fakeDataSource(),
    conversations,
    store as never,
    messages as never,
    blocks as never,
    rules,
    limiter as never,
    new FakeEntitlements() as never,
    notifications as never,
    events as never,
    new FakeMediaLookup() as never,
    { isRestricted: async () => false, liveKinds: async () => [] } as never,
    new FakeChatBroadcaster() as never,
    registry,
    new FakeChatExtras() as never,
    new FakeMessageReview() as never,
  );
  store.seed(matchConversation(), [
    participantRow({ userId: ALICE }),
    participantRow({ userId: BOB }),
  ]);
  return { store, messages, limiter, notifications, registry, messageService, conversations };
}

describe('sending into a match chat', () => {
  it('is refused with the owner’s reason before any allowance is spent, and nothing is written', async () => {
    const harness = buildSendPath();
    harness.registry.register(firstMoveContributor(ALICE));

    let refusal: MessageRejectedError | undefined;
    try {
      await harness.messageService.send(CONVERSATION, BOB, { body: 'hi' }, SEND_CONTEXT);
    } catch (error) {
      refusal = error as MessageRejectedError;
    }
    expect(refusal).toBeInstanceOf(MessageRejectedError);
    expect(refusal).toMatchObject({ reason: 'locked', lock: 'first_move' });
    expect(refusal?.message).toMatch(/first move/u);
    expect(harness.messages.messages).toEqual([]);
    expect(harness.limiter.consumed).toEqual([]);
  });

  it('is refused when nobody governs the kind — a locked kind with no lock is the DATE-4 bypass', async () => {
    const harness = buildSendPath();
    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'locked', lock: null });
  });

  it('lands the mover’s message, tells the owner it landed, and notifies the other person', async () => {
    const harness = buildSendPath();
    const contributor = firstMoveContributor(ALICE);
    harness.registry.register(contributor);

    const message = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hello' },
      SEND_CONTEXT,
    );
    expect(message.body).toBe('hello');
    expect(contributor.sent).toEqual([{ conversationId: CONVERSATION, senderId: ALICE }]);
    expect(harness.notifications.triggered).toEqual([
      {
        templateKey: 'dating.message',
        recipients: [{ userId: BOB }],
        variables: { conversationId: CONVERSATION },
        idempotencyKey: `dating-message:${message.id}`,
      },
    ]);

    // The other person may answer now.
    const reply = await harness.messageService.send(
      CONVERSATION,
      BOB,
      { body: 'hey' },
      SEND_CONTEXT,
    );
    expect(reply.senderId).toBe(BOB);
  });

  it('a direct conversation is untouched by the gate and fires no dating.message', async () => {
    const harness = buildSendPath();
    harness.store.seed(conversationRow({ id: '11111111-2222-4222-8222-333333333333' }), [
      participantRow({ conversationId: '11111111-2222-4222-8222-333333333333', userId: ALICE }),
      participantRow({ conversationId: '11111111-2222-4222-8222-333333333333', userId: CAROL }),
    ]);
    const message = await harness.messageService.send(
      '11111111-2222-4222-8222-333333333333',
      ALICE,
      { body: 'hi' },
      SEND_CONTEXT,
    );
    expect(message.body).toBe('hi');
    expect(harness.notifications.triggered).toEqual([]);
  });
});

function typingSocket(userId: string, rooms: string[]) {
  const emitted: { event: string; payload: unknown }[] = [];
  return {
    id: 'socket-1',
    handshake: {},
    data: { [SOCKET_PRINCIPAL]: { id: userId, sessionId: 'session-1' } } as Record<string, unknown>,
    rooms: new Set(rooms),
    disconnected: false,
    emitted,
    disconnect(): void {
      this.disconnected = true;
    },
    emit(event: string, payload: unknown): void {
      emitted.push({ event, payload });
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

function buildGateway(conversation = matchConversation()) {
  const registry = new ConversationRulesRegistry();
  const gateway = new ChatGateway(
    { authenticate: vi.fn() } as never,
    {} as never,
    { find: async () => conversation } as never,
    registry,
    // TASK-104a: call signalling, untouched by these tests.
    {} as never,
  );
  return { gateway, registry };
}

describe('the chat gateway’s typing relay', () => {
  it('does not show a person typing who may not write', async () => {
    const { gateway, registry } = buildGateway();
    registry.register(firstMoveContributor(ALICE));
    const room = `conversation:${CONVERSATION}`;

    const bob = typingSocket(BOB, [room]);
    await gateway.handleTyping(bob as never, { conversationId: CONVERSATION, typing: true });
    expect(bob.emitted).toEqual([
      {
        event: CHAT_SERVER_EVENTS.error,
        payload: { code: 'forbidden', event: CHAT_CLIENT_EVENTS.typing },
      },
    ]);

    const alice = typingSocket(ALICE, [room]);
    await gateway.handleTyping(alice as never, { conversationId: CONVERSATION, typing: true });
    expect(alice.emitted).toEqual([
      {
        event: CHAT_SERVER_EVENTS.typing,
        payload: { room, payload: { conversationId: CONVERSATION, userId: ALICE, typing: true } },
      },
    ]);
  });

  it('relays typing in an ungated kind without asking anybody', async () => {
    const { gateway } = buildGateway(conversationRow());
    const room = `conversation:${CONVERSATION}`;
    const bob = typingSocket(BOB, [room]);
    await gateway.handleTyping(bob as never, { conversationId: CONVERSATION, typing: false });
    expect(bob.emitted[0]?.event).toBe(CHAT_SERVER_EVENTS.typing);
  });

  it('refuses when the conversation cannot be read', async () => {
    const registry = new ConversationRulesRegistry();
    const gateway = new ChatGateway(
      { authenticate: vi.fn() } as never,
      {} as never,
      {
        find: async () => {
          throw new Error('postgres is down');
        },
      } as never,
      registry,
      // TASK-104a: call signalling, untouched by these tests.
      {} as never,
    );
    const room = `conversation:${CONVERSATION}`;
    const alice = typingSocket(ALICE, [room]);
    await gateway.handleTyping(alice as never, { conversationId: CONVERSATION, typing: true });
    expect(alice.emitted[0]?.event).toBe(CHAT_SERVER_EVENTS.error);
  });
});

function buildMatchChats() {
  const store = new FakeConversationStore();
  const messages = new FakeMessageStore();
  const events = new FakeSocialEvents();
  const conversations = {
    leave: vi.fn(async (conversationId: string, userId: string) => {
      await store.setLeft(conversationId, userId);
      await messages.removeFromTimeline(userId, conversationId);
    }),
  };
  const service = new MatchChatsService(
    fakeDataSource(),
    store as never,
    conversations as never,
    events as never,
    { appendOnBehalf: async () => ({ id: 'line-1' }) } as never,
  );
  return { store, events, conversations, service };
}

describe('MATCH_CHATS', () => {
  it('opens one chat per match with both people as members, and reopens rather than duplicates', async () => {
    const { store, service } = buildMatchChats();
    const opened = await service.open({ matchId: MATCH_ID, userIds: [ALICE, BOB] });
    expect(opened.created).toBe(true);
    expect(store.createdWith?.conversation).toMatchObject({
      kind: 'match',
      subjectType: MATCH_CHAT_SUBJECT,
      subjectId: MATCH_ID,
      businessId: null,
      status: null,
    });
    expect(store.createdWith?.people).toEqual([
      { userId: ALICE, role: 'member' },
      { userId: BOB, role: 'member' },
    ]);

    await store.setLeft(opened.conversationId, BOB);
    const again = await service.open({ matchId: MATCH_ID, userIds: [ALICE, BOB] });
    expect(again).toEqual({ conversationId: opened.conversationId, created: false });
    expect((await store.participantOf(opened.conversationId, BOB))?.leftAt).toBeNull();
  });

  it('hide leaves both people and reopen brings both back; no chat is not an error', async () => {
    const { store, service, conversations } = buildMatchChats();
    await service.hide('99999999-0000-4000-8000-000000000404');
    await service.reopen('99999999-0000-4000-8000-000000000404');
    expect(conversations.leave).not.toHaveBeenCalled();

    const { conversationId } = await service.open({ matchId: MATCH_ID, userIds: [ALICE, BOB] });
    await service.hide(MATCH_ID);
    expect(conversations.leave).toHaveBeenCalledTimes(2);
    expect((await store.participantOf(conversationId, ALICE))?.leftAt).not.toBeNull();
    expect((await store.participantOf(conversationId, BOB))?.leftAt).not.toBeNull();

    await service.reopen(MATCH_ID);
    expect((await store.participantOf(conversationId, ALICE))?.leftAt).toBeNull();
    expect((await store.participantOf(conversationId, BOB))?.leftAt).toBeNull();
  });
});
