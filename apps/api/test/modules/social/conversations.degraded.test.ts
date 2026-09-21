/**
 * Conversations and messages when something beside PostgreSQL fails (`SOC-1`).
 *
 * `conversations.test.ts` pins the rules on the happy stores. This file pins
 * the promise the two services make about everything *after* the durable
 * write: a Cassandra timeline, a broadcaster, a notification trigger or a
 * bookkeeping transaction that fails costs a stale ordering or a missed push —
 * never a refused request for something that already happened, and never an
 * inbox that will not open.
 *
 * It also walks the edges of the inbox read (a timeline naming a row that is
 * gone, a conversation nobody has spoken in, an unread count that cannot be
 * read) and the refusals the other suite does not reach: a restricted sender,
 * a message-rate bucket, a block or a ceiling on adding people, and deleting a
 * message that is not yours.
 */

import { describe, expect, it } from 'vitest';

import { ConversationService } from '../../../src/modules/social/messaging/conversation.service.js';
import { ConversationRulesRegistry } from '../../../src/modules/social/messaging/conversation-rules.registry.js';
import {
  lockedMessage,
  MessageService,
} from '../../../src/modules/social/messaging/message.service.js';
import { MessagingRulesService } from '../../../src/modules/social/messaging/messaging-rules.service.js';
import { BusinessInboxService } from '../../../src/modules/social/inbox/business-inbox.service.js';
import {
  ALICE,
  BOB,
  BUSINESS,
  CAROL,
  CONTEXT,
  CONVERSATION,
  FakeBlockStore,
  FakeChatBroadcaster,
  FakeChatExtras,
  FakeConversationStore,
  FakeEntitlements,
  FakeFriendStore,
  FakeMediaLookup,
  FakeMessageReview,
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
} from './support/social-fakes.js';

const OTHER = 'dddddddd-1919-4919-8919-191919191919';

function build(options: { restricted?: boolean; dataSource?: unknown } = {}) {
  const store = new FakeConversationStore();
  const messages = new FakeMessageStore();
  const blocks = new FakeBlockStore();
  const rules = new MessagingRulesService(fakeConfig({}));
  const limiter = new FakeSpamLimiter();
  const events = new FakeSocialEvents();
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
    new FakeFriendStore() as never,
    rules,
    limiter as never,
    events as never,
    inbox,
    new FakeMessagingPolicy(),
  );

  const notifications = new FakeNotifications();
  const broadcaster = new FakeChatBroadcaster();
  const registry = new ConversationRulesRegistry();

  const messageService = new MessageService(
    (options.dataSource ?? fakeDataSource()) as never,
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
    {
      isRestricted: async () => options.restricted === true,
      liveKinds: async () => [],
    } as never,
    broadcaster as never,
    registry,
    new FakeChatExtras() as never,
    new FakeMessageReview() as never,
  );

  return {
    store,
    messages,
    blocks,
    limiter,
    notifications,
    broadcaster,
    registry,
    conversations,
    messageService,
  };
}

function seedDirect(harness: ReturnType<typeof build>): void {
  harness.store.seed(conversationRow(), [
    participantRow({ userId: ALICE }),
    participantRow({ userId: BOB }),
  ]);
}

function seedGroup(harness: ReturnType<typeof build>): void {
  harness.store.seed(conversationRow({ kind: 'group' }), [
    participantRow({ userId: ALICE, role: 'owner' }),
    participantRow({ userId: BOB }),
  ]);
}

const failing = (what: unknown) => async (): Promise<never> => {
  throw what;
};

describe('opening a conversation', () => {
  it('returns the thread a concurrent request created between the check and the write', async () => {
    const harness = build();
    const raced = conversationRow({ id: OTHER });
    let asked = 0;
    harness.store.findDirectBetween = async () => {
      asked += 1;
      return asked === 1 ? null : raced;
    };

    const opened = await harness.conversations.open(
      ALICE,
      { kind: 'direct', participantIds: [BOB] },
      CONTEXT,
    );

    expect(opened).toBe(raced);
    expect(harness.store.createdWith).toBeUndefined();
  });

  it('files a business thread with no business id as an ordinary two-person thread, status `new`', async () => {
    const harness = build();

    await harness.conversations.open(
      ALICE,
      { kind: 'user_business', participantIds: [BOB] },
      CONTEXT,
    );

    expect(harness.store.createdWith?.conversation).toMatchObject({
      businessId: null,
      status: 'new',
    });
    expect(harness.store.createdWith?.people).toEqual([
      { userId: ALICE, role: 'member' },
      { userId: BOB, role: 'member' },
    ]);
  });

  it('keeps the status the inbox decided for a business thread', async () => {
    const harness = build();

    await harness.conversations.open(
      ALICE,
      { kind: 'user_business', participantIds: [BOB], businessId: BUSINESS, status: 'spam' },
      CONTEXT,
    );

    expect(harness.store.createdWith?.conversation).toMatchObject({
      businessId: BUSINESS,
      status: 'spam',
    });
  });
});

describe('the inbox when its sources disagree or fail', () => {
  it('skips a timeline entry whose row or participant state is gone', async () => {
    const harness = build();
    seedDirect(harness);
    harness.messages.timelines.set(ALICE, [
      { conversationId: OTHER } as never,
      { conversationId: CONVERSATION } as never,
    ]);

    const page = await harness.conversations.inbox(
      ALICE,
      { limit: 10 },
      { includeArchived: false },
    );

    expect(page.map((view) => view.conversation.id)).toEqual([CONVERSATION]);
  });

  it('shows no participants rather than failing when the batched read has none for a row', async () => {
    const harness = build();
    seedDirect(harness);
    harness.messages.timelines.set(ALICE, [{ conversationId: CONVERSATION } as never]);
    harness.store.participantsOfEach = async () => new Map();

    const [view] = await harness.conversations.inbox(
      ALICE,
      { limit: 10 },
      { includeArchived: false },
    );

    expect(view?.participants).toEqual([]);
  });

  it('answers an empty page after a cursor from the timeline, without the fallback', async () => {
    const harness = build();
    seedDirect(harness);

    const page = await harness.conversations.inbox(
      ALICE,
      { limit: 10, before: new Date('2026-01-01T00:00:00.000Z') },
      { includeArchived: false },
    );

    expect(page).toEqual([]);
  });

  it('orders the PostgreSQL fallback by last message, then creation, newest first', async () => {
    const harness = build();
    const quiet = conversationRow({
      id: OTHER,
      kind: 'group',
      lastMessageAt: null,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    const busy = conversationRow({ lastMessageAt: new Date('2026-02-01T00:00:00.000Z') });
    harness.store.seed(busy, [participantRow({ userId: ALICE })]);
    harness.store.seed(quiet, [participantRow({ conversationId: OTHER, userId: ALICE })]);
    harness.messages.timeline = failing('not an Error');

    const page = await harness.conversations.inbox(
      ALICE,
      { limit: 10 },
      { includeArchived: false },
    );

    expect(page.map((view) => view.conversation.id)).toEqual([OTHER, CONVERSATION]);
    // A conversation nobody has spoken in has nothing unread, without a count.
    expect(page[0]?.unreadCount).toBe(0);
  });

  it('answers an empty inbox when neither store knows of a conversation', async () => {
    const harness = build();
    expect(
      await harness.conversations.inbox(ALICE, { limit: 10 }, { includeArchived: false }),
    ).toEqual([]);
  });

  it('shows "at least one" unread when the count cannot be read', async () => {
    const harness = build();
    harness.store.seed(conversationRow({ lastMessageAt: new Date('2026-02-01T00:00:00.000Z') }), [
      participantRow({ userId: ALICE, lastReadAt: null }),
    ]);

    harness.messages.countSince = failing(new Error('cassandra is unavailable'));
    expect((await harness.conversations.view(CONVERSATION, ALICE)).unreadCount).toBe(1);

    harness.messages.countSince = failing('timeout');
    expect((await harness.conversations.view(CONVERSATION, ALICE)).unreadCount).toBe(1);
  });
});

describe('per-participant state when Cassandra fails', () => {
  it('archives and mutes even when the timeline flag cannot follow', async () => {
    const harness = build();
    seedDirect(harness);
    harness.messages.setTimelineFlags = failing(new Error('down'));

    await harness.conversations.setArchived(CONVERSATION, ALICE, true);
    expect((await harness.store.participantOf(CONVERSATION, ALICE))?.archivedAt).not.toBeNull();

    harness.messages.setTimelineFlags = failing('down');
    await expect(
      harness.conversations.setMuted(CONVERSATION, ALICE, new Date('2026-12-01T00:00:00.000Z')),
    ).resolves.toBeUndefined();
  });

  it('leaves a group even when the timeline row cannot be removed, and a second leave is a no-op', async () => {
    const harness = build();
    seedGroup(harness);
    harness.messages.removeFromTimeline = failing(new Error('down'));

    await harness.conversations.leave(CONVERSATION, BOB);
    const leftAt = (await harness.store.participantOf(CONVERSATION, BOB))?.leftAt;
    expect(leftAt).not.toBeNull();

    harness.messages.removeFromTimeline = failing('down');
    await harness.conversations.leave(CONVERSATION, BOB);
    expect((await harness.store.participantOf(CONVERSATION, BOB))?.leftAt).toBe(leftAt);
  });
});

describe('adding people to a group', () => {
  it('refuses anybody blocked with the owner, as a 404 that keeps the block quiet', async () => {
    const harness = build();
    seedGroup(harness);
    harness.blocks.block(CAROL, ALICE);

    await expect(
      harness.conversations.addParticipants(CONVERSATION, ALICE, [CAROL], CONTEXT),
    ).rejects.toMatchObject({ reason: 'not_found' });
    expect(await harness.store.participantOf(CONVERSATION, CAROL)).toBeNull();
  });

  it('refuses a group past the configured ceiling', async () => {
    const harness = build();
    seedGroup(harness);
    harness.store.countActiveParticipants = async () => 10_000;

    await expect(
      harness.conversations.addParticipants(CONVERSATION, ALICE, [CAROL], CONTEXT),
    ).rejects.toMatchObject({ reason: 'too_many_participants' });
  });
});

describe('sending when the follow-up work fails', () => {
  it('refuses a restricted sender before anything is written', async () => {
    const harness = build({ restricted: true });
    seedDirect(harness);

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'restricted' });
    expect(harness.messages.messages).toEqual([]);
  });

  it('refuses a sender over the message rate with the window it reported', async () => {
    const harness = build();
    seedDirect(harness);
    harness.limiter.decisions.message_rate = { allowed: false, retryAfterMs: 2_000 };

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'rate_limited', retryAfterMs: 2_000 });
    expect(harness.messages.messages).toEqual([]);
  });

  it.each([
    ['an Error', new Error('down')],
    ['a bare value', 'down'],
  ])(
    'delivers the message when bookkeeping, timelines and the broadcaster all fail with %s',
    async (_label, thrown) => {
      const broken = {
        transaction: async (): Promise<never> => {
          throw thrown;
        },
      };
      const harness = build({ dataSource: broken });
      seedDirect(harness);
      harness.messages.bumpTimeline = failing(thrown);
      harness.broadcaster.messageCreated = failing(thrown);

      const sent = await harness.messageService.send(
        CONVERSATION,
        ALICE,
        { body: 'hi' },
        SEND_CONTEXT,
      );

      expect(sent.body).toBe('hi');
      expect(harness.messages.messages).toHaveLength(1);
    },
  );

  it('delivers a business-thread message when the business.message trigger fails', async () => {
    const harness = build();
    harness.store.seed(conversationRow({ kind: 'user_business', businessId: BUSINESS }), [
      participantRow({ userId: ALICE }),
      participantRow({ userId: BOB, role: 'business' as never }),
    ]);
    harness.notifications.trigger = failing('provider down');

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'open?' }, SEND_CONTEXT),
    ).resolves.toMatchObject({ body: 'open?' });

    harness.notifications.trigger = failing(new Error('provider down'));
    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'still?' }, SEND_CONTEXT),
    ).resolves.toMatchObject({ body: 'still?' });
  });
});

/** A match chat whose owner lets everybody write. */
const allowAll = (harness: ReturnType<typeof build>) =>
  harness.registry.register({ kind: 'match', maySend: async () => ({ allowed: true }) });

describe('a match chat', () => {
  it('sends `dating.message` to the other person and survives the trigger failing', async () => {
    const harness = build();
    allowAll(harness);
    harness.store.seed(conversationRow({ kind: 'match' }), [
      participantRow({ userId: ALICE }),
      participantRow({ userId: BOB }),
    ]);

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT);
    expect(harness.notifications.triggered).toEqual([
      expect.objectContaining({ templateKey: 'dating.message', recipients: [{ userId: BOB }] }),
    ]);

    harness.notifications.trigger = failing(new Error('provider down'));
    await expect(
      harness.messageService.send(CONVERSATION, BOB, { body: 'hello' }, SEND_CONTEXT),
    ).resolves.toMatchObject({ body: 'hello' });

    harness.notifications.trigger = failing('provider down');
    await expect(
      harness.messageService.send(CONVERSATION, BOB, { body: 'again' }, SEND_CONTEXT),
    ).resolves.toMatchObject({ body: 'again' });
  });

  it('notifies nobody when the sender is the only one left in it', async () => {
    const harness = build();
    allowAll(harness);
    harness.store.seed(conversationRow({ kind: 'match' }), [participantRow({ userId: ALICE })]);

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT);

    expect(harness.notifications.triggered).toEqual([]);
  });
});

describe('deleting a message', () => {
  it('refuses a message that is not the caller’s own', async () => {
    const harness = build();
    seedDirect(harness);
    const sent = await harness.messageService.send(CONVERSATION, BOB, { body: 'hi' }, SEND_CONTEXT);

    await expect(harness.messageService.remove(CONVERSATION, ALICE, sent.id)).rejects.toMatchObject(
      { reason: 'not_found' },
    );
  });

  it('tombstones the message even when the update cannot be broadcast', async () => {
    const harness = build();
    seedDirect(harness);
    const sent = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hi' },
      SEND_CONTEXT,
    );
    let deleted = 0;
    harness.messages.softDelete = async () => {
      deleted += 1;
    };

    harness.broadcaster.messageUpdated = failing(new Error('socket closed'));
    await expect(
      harness.messageService.remove(CONVERSATION, ALICE, sent.id),
    ).resolves.toBeUndefined();

    harness.broadcaster.messageUpdated = failing('socket closed');
    await expect(
      harness.messageService.remove(CONVERSATION, ALICE, sent.id),
    ).resolves.toBeUndefined();
    expect(deleted).toBe(2);
  });

  it('broadcasts nothing when the tombstoned row cannot be read back', async () => {
    const harness = build();
    seedDirect(harness);
    const sent = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hi' },
      SEND_CONTEXT,
    );
    harness.messages.findOne = async () => null;

    await harness.messageService.remove(CONVERSATION, ALICE, sent.id);

    expect(harness.broadcaster.updated).toEqual([]);
  });
});

describe('lockedMessage', () => {
  it('has one sentence per closed reason, and a neutral one when the owner could not answer', () => {
    const sentences = (['first_move', 'expired', 'unmatched', 'mode_off', null] as const).map(
      lockedMessage,
    );

    expect(new Set(sentences).size).toBe(5);
    expect(lockedMessage('mode_off')).toMatch(/Date Mode/u);
    expect(lockedMessage(null)).toMatch(/cannot take messages/u);
  });
});
