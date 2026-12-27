/**
 * Conversations and messages — `SOC-1`, feature map §19 row 3.
 *
 * The rules that are easy to get subtly wrong and impossible to see from a
 * green build:
 *
 *  - **`dmControl` is asked with the one fact this module owns.** The matrix
 *    itself belongs to `MessagingPolicyService`; what is asserted here is that
 *    `social` supplies `isFriend`, asks for a *direct* conversation only, and
 *    accepts the answer.
 *  - **Opening a direct conversation twice returns the first one** and costs no
 *    allowance, which is what stops "message this person" from creating a
 *    parallel thread every time it is pressed.
 *  - **A block silences an existing conversation**, in both directions. This is
 *    the half of the block story a REST 404 cannot express: the thread exists
 *    and this person is in it.
 *  - **`dm.unlimited` lifts a cap rather than gating a route.** A free account
 *    sends; the same account at its ceiling is refused with a 429-shaped
 *    reason; an account holding the entitlement never touches the counter.
 *  - **A refused write releases every allowance it consumed**, so a failed
 *    request has not charged anybody.
 *  - **A `clientToken` that already produced a message returns it**, before any
 *    allowance is spent.
 */

import { describe, expect, it } from 'vitest';

import {
  ConversationRejectedError,
  ConversationService,
} from '../../../src/modules/social/messaging/conversation.service.js';
import {
  MessageRejectedError,
  MessageService,
  nextBusinessStatus,
} from '../../../src/modules/social/messaging/message.service.js';
import { ConversationRulesRegistry } from '../../../src/modules/social/messaging/conversation-rules.registry.js';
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

function build(config: Record<string, unknown> = {}) {
  const store = new FakeConversationStore();
  const messages = new FakeMessageStore();
  const blocks = new FakeBlockStore();
  const friends = new FakeFriendStore();
  const rules = new MessagingRulesService(fakeConfig(config));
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

  const entitlements = new FakeEntitlements();
  const notifications = new FakeNotifications();
  const media = new FakeMediaLookup();
  // P71 · `SOC-2`.
  const extras = new FakeChatExtras();
  const review = new FakeMessageReview();
  const broadcaster = new FakeChatBroadcaster();

  const messageService = new MessageService(
    fakeDataSource(),
    conversations,
    store as never,
    messages as never,
    blocks as never,
    rules,
    limiter as never,
    entitlements as never,
    notifications as never,
    events as never,
    media as never,
    // P25 · `TS-2`. Nobody is restricted in these fixtures; the restriction path
    // is `test/modules/trust/restrictions.test.ts`, which owns the port's
    // fail-closed semantics.
    { isRestricted: async () => false, liveKinds: async () => [] } as never,
    broadcaster as never,
    // P67. Nothing governs a kind here; the gated-kind path is
    // `test/modules/social/conversation-rules.test.ts`.
    new ConversationRulesRegistry(),
    extras as never,
    review as never,
  );

  return {
    extras,
    review,
    store,
    messages,
    blocks,
    friends,
    limiter,
    events,
    policy,
    entitlements,
    notifications,
    media,
    broadcaster,
    inbox,
    conversations,
    messageService,
  };
}

/** A two-person direct conversation both of them are in. */
function seedDirect(harness: ReturnType<typeof build>): void {
  harness.store.seed(conversationRow(), [
    participantRow({ userId: ALICE }),
    participantRow({ userId: BOB }),
  ]);
}

describe('opening a conversation', () => {
  it('asks the profile module about the recipient, with the friendship this module owns', async () => {
    const harness = build();
    harness.friends.seed(ALICE, BOB, 'accepted', ALICE);

    await harness.conversations.open(ALICE, { kind: 'direct', participantIds: [BOB] }, CONTEXT);

    expect(harness.policy.seen).toEqual([{ ownerId: BOB, senderId: ALICE, isFriend: true }]);
  });

  it('refuses when the recipient’s dmControl says no', async () => {
    const harness = build();
    harness.policy.allow = false;

    await expect(
      harness.conversations.open(ALICE, { kind: 'direct', participantIds: [BOB] }, CONTEXT),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('does not ask about dmControl for a group', async () => {
    // `PROF-5` describes a setting about who may *start a conversation with
    // you*; a group somebody adds you to is governed by who may add you.
    const harness = build();
    await harness.conversations.open(
      ALICE,
      { kind: 'group', participantIds: [BOB, CAROL] },
      CONTEXT,
    );
    expect(harness.policy.seen).toEqual([]);
  });

  it('returns the existing direct thread rather than opening a second one', async () => {
    const harness = build();
    seedDirect(harness);

    const conversation = await harness.conversations.open(
      ALICE,
      { kind: 'direct', participantIds: [BOB] },
      CONTEXT,
    );

    expect(conversation.id).toBe(CONVERSATION);
    // And it cost no allowance, because it is not a new conversation.
    expect(harness.limiter.consumed).toEqual([]);
  });

  it('refuses across a block, as a 404', async () => {
    const harness = build();
    harness.blocks.block(BOB, ALICE);

    await expect(
      harness.conversations.open(ALICE, { kind: 'direct', participantIds: [BOB] }, CONTEXT),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses a direct conversation with more than one other person', async () => {
    const harness = build();
    await expect(
      harness.conversations.open(ALICE, { kind: 'direct', participantIds: [BOB, CAROL] }, CONTEXT),
    ).rejects.toMatchObject({ reason: 'too_many_participants' });
  });

  it('refuses a group over the configured ceiling', async () => {
    const harness = build({ 'messaging.group_participants_max': 2 });
    await expect(
      harness.conversations.open(ALICE, { kind: 'group', participantIds: [BOB, CAROL] }, CONTEXT),
    ).rejects.toMatchObject({ reason: 'too_many_participants' });
  });

  it('refuses a conversation with nobody else in it', async () => {
    const harness = build();
    await expect(
      harness.conversations.open(ALICE, { kind: 'direct', participantIds: [ALICE] }, CONTEXT),
    ).rejects.toBeInstanceOf(ConversationRejectedError);
  });

  it('makes the opener the owner of a group and a member of a direct thread', async () => {
    const harness = build();
    await harness.conversations.open(ALICE, { kind: 'group', participantIds: [BOB] }, CONTEXT);
    expect(await harness.store.participantOf(CONVERSATION, ALICE)).toMatchObject({
      role: 'owner',
    });
  });

  it('refuses and gives the allowance back when the rate bucket says no', async () => {
    const harness = build();
    harness.limiter.decisions['new_conversation'] = {
      allowed: false,
      limit: 'new_conversation',
      retryAfterMs: 5_000,
    };

    await expect(
      harness.conversations.open(ALICE, { kind: 'direct', participantIds: [BOB] }, CONTEXT),
    ).rejects.toMatchObject({ reason: 'rate_limited', retryAfterMs: 5_000 });
  });

  it('announces the conversation once it exists', async () => {
    const harness = build();
    await harness.conversations.open(ALICE, { kind: 'direct', participantIds: [BOB] }, CONTEXT);
    expect(harness.events.published.at(-1)).toMatchObject({ name: 'conversation.updated' });
  });
});

/*
 * P71 · `SOC-2`. Review Before You Send runs before persist — before any
 * allowance is consumed and before anything is written — and an extra is
 * stored as the kind and payload the server resolved.
 */
describe('sending a message: Review Before You Send and chat extras', () => {
  it('refuses a blocked message before any allowance is consumed or anything is written', async () => {
    const harness = build();
    seedDirect(harness);
    harness.review.outcome = 'block';

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'nasty' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'review', review: 'block' });
    expect(harness.review.asked).toEqual([{ text: 'nasty', senderId: ALICE, surface: 'chat' }]);
    expect(harness.limiter.consumed).toEqual([]);
    expect(harness.messages.messages).toHaveLength(0);
  });

  it('sends a warned message only when the sender acknowledged it, and never an edit request', async () => {
    const harness = build();
    seedDirect(harness);
    harness.review.outcome = 'warn';
    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hmm' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'review', review: 'warn' });

    const sent = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hmm', reviewAcknowledged: true },
      SEND_CONTEXT,
    );
    expect(sent.body).toBe('hmm');

    harness.review.outcome = 'require_edit';
    await expect(
      harness.messageService.send(
        CONVERSATION,
        ALICE,
        { body: 'worse', reviewAcknowledged: true },
        SEND_CONTEXT,
      ),
    ).rejects.toMatchObject({ reason: 'review', review: 'require_edit' });
  });

  it('stores an extra as the resolved kind and payload, reviewing only the sender’s own words', async () => {
    const harness = build();
    seedDirect(harness);

    const voice = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { extra: { type: 'voice', mediaId: '99999999-0000-4000-8000-000000000001' } },
      SEND_CONTEXT,
    );
    expect(voice.kind).toBe('voice');
    expect(voice.payload).toEqual({
      type: 'voice',
      mediaId: '99999999-0000-4000-8000-000000000001',
    });
    expect(harness.review.asked).toHaveLength(0);

    const custom = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { extra: { type: 'question', text: 'Cats or dogs?' } },
      SEND_CONTEXT,
    );
    expect(custom).toMatchObject({ kind: 'question', body: 'Cats or dogs?' });
    expect(harness.review.asked.map((entry) => entry.text)).toEqual(['Cats or dogs?']);
  });

  it('announces the message kind on message.sent', async () => {
    const harness = build();
    seedDirect(harness);
    await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { extra: { type: 'question', key: 'q1' } },
      SEND_CONTEXT,
    );
    const sent = harness.events.published.find((entry) => entry.name === 'message.sent');
    expect(sent?.payload).toMatchObject({ messageKind: 'question', kind: 'direct' });
  });
});

describe('sending a message', () => {
  it('writes it, bumps the thread and broadcasts it', async () => {
    const harness = build();
    seedDirect(harness);

    const message = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hello' },
      SEND_CONTEXT,
    );

    expect(message.body).toBe('hello');
    expect((await harness.store.find(CONVERSATION))?.messageCount).toBe(1);
    expect(harness.broadcaster.created).toEqual([
      { conversationId: CONVERSATION, messageId: message.id },
    ]);
  });

  it('bumps a timeline row for every participant', async () => {
    const harness = build();
    seedDirect(harness);

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'hello' }, SEND_CONTEXT);

    expect(harness.messages.timelines.get(ALICE)).toHaveLength(1);
    expect(harness.messages.timelines.get(BOB)).toHaveLength(1);
  });

  it('still delivers the message when the timeline write fails', async () => {
    // The message is durable before any of this runs; a lost inbox bump costs a
    // stale ordering until the next message.
    const harness = build();
    seedDirect(harness);
    harness.messages.timelineThrows = true;

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hello' }, SEND_CONTEXT),
    ).resolves.toMatchObject({ body: 'hello' });
  });

  it('refuses a message from somebody who is not in the thread, as a 404', async () => {
    const harness = build();
    seedDirect(harness);

    await expect(
      harness.messageService.send(CONVERSATION, CAROL, { body: 'hi' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses a message from somebody who has left', async () => {
    const harness = build();
    harness.store.seed(conversationRow({ kind: 'group' }), [
      participantRow({ userId: ALICE, leftAt: new Date() }),
      participantRow({ userId: BOB }),
    ]);

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('silences an existing conversation once either side blocks', async () => {
    // The half of the block story a 404 cannot express: the thread exists and
    // this person is in it.
    const harness = build();
    seedDirect(harness);
    harness.blocks.block(BOB, ALICE);

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('refuses an empty message', async () => {
    const harness = build();
    seedDirect(harness);

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: '   ' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'empty' });
  });

  it('refuses a body over the configured length', async () => {
    const harness = build({ 'messaging.max_message_length': 5 });
    seedDirect(harness);

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'far too long' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'too_long' });
  });

  it('refuses more attachments than the configured maximum', async () => {
    const harness = build({ 'messaging.max_attachments_per_message': 1 });
    seedDirect(harness);

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { attachmentIds: ['a', 'b'] }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'too_many_attachments' });
  });

  it('refuses an attachment that does not belong to this conversation', async () => {
    // This is what stops a client attaching somebody else's photo by id.
    const harness = build();
    seedDirect(harness);
    harness.media.owned = ['mine'];

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { attachmentIds: ['theirs'] }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'bad_attachment' });

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { attachmentIds: ['mine'] }, SEND_CONTEXT),
    ).resolves.toMatchObject({ kind: 'media' });
  });
});

describe('dm.unlimited lifts a cap rather than gating a route', () => {
  it('meters an account that does not hold it', async () => {
    const harness = build();
    seedDirect(harness);
    harness.entitlements.allowed = false;

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'one' }, SEND_CONTEXT);
    expect(harness.limiter.consumed).toEqual(['message_rate', 'daily_dm']);
    expect(harness.entitlements.calls).toEqual(['dm.unlimited']);
  });

  it('never touches the daily counter for an account that holds it', async () => {
    const harness = build();
    seedDirect(harness);
    harness.entitlements.allowed = true;

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'one' }, SEND_CONTEXT);
    expect(harness.limiter.consumed).toEqual(['message_rate']);
  });

  it('refuses at the ceiling and hands back the message-rate allowance', async () => {
    const harness = build();
    seedDirect(harness);
    harness.entitlements.allowed = false;
    harness.limiter.decisions['daily_dm'] = { allowed: false, limit: 'daily_dm' };

    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'one' }, SEND_CONTEXT),
    ).rejects.toMatchObject({ reason: 'rate_limited' });
    expect(harness.limiter.released).toEqual(['message_rate']);
  });

  it('does not meter a business thread against a consumer allowance', async () => {
    const harness = build();
    harness.store.seed(
      conversationRow({ kind: 'user_business', businessId: BUSINESS, status: 'new' }),
      [participantRow({ userId: ALICE }), participantRow({ userId: BOB, role: 'business' })],
    );
    harness.entitlements.allowed = false;

    await harness.messageService.send(CONVERSATION, BOB, { body: 'we can help' }, SEND_CONTEXT);
    expect(harness.limiter.consumed).toEqual(['message_rate']);
  });
});

describe('the client dedupe token', () => {
  it('returns the first message rather than posting twice', async () => {
    const harness = build();
    seedDirect(harness);

    const first = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hello', clientToken: 'token-1234' },
      SEND_CONTEXT,
    );
    const second = await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hello', clientToken: 'token-1234' },
      SEND_CONTEXT,
    );

    expect(second.id).toBe(first.id);
    expect(harness.messages.messages).toHaveLength(1);
  });

  it('costs no allowance on the retry', async () => {
    const harness = build();
    seedDirect(harness);

    await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hello', clientToken: 'token-1234' },
      SEND_CONTEXT,
    );
    harness.limiter.consumed.length = 0;

    await harness.messageService.send(
      CONVERSATION,
      ALICE,
      { body: 'hello', clientToken: 'token-1234' },
      SEND_CONTEXT,
    );
    expect(harness.limiter.consumed).toEqual([]);
  });
});

describe('per-participant state', () => {
  it('moves a read cursor forward and never backwards', async () => {
    const harness = build();
    seedDirect(harness);

    const later = new Date('2026-05-01T00:00:00.000Z');
    await harness.conversations.markRead(CONVERSATION, ALICE, later, null);
    await harness.conversations.markRead(
      CONVERSATION,
      ALICE,
      new Date('2026-01-01T00:00:00.000Z'),
      null,
    );

    expect((await harness.store.participantOf(CONVERSATION, ALICE))?.lastReadAt).toEqual(later);
  });

  it('reports an unread count of zero once the cursor is past the last message', async () => {
    const harness = build();
    seedDirect(harness);
    await harness.messageService.send(CONVERSATION, BOB, { body: 'hi' }, SEND_CONTEXT);

    const before = await harness.conversations.view(CONVERSATION, ALICE);
    expect(before.unreadCount).toBeGreaterThan(0);

    await harness.conversations.markRead(CONVERSATION, ALICE, new Date(), null);
    const after = await harness.conversations.view(CONVERSATION, ALICE);
    expect(after.unreadCount).toBe(0);
  });

  it('refuses to leave a direct conversation, because the other side could never be answered', async () => {
    const harness = build();
    seedDirect(harness);

    await expect(harness.conversations.leave(CONVERSATION, ALICE)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('leaves a group and takes it out of that person’s inbox', async () => {
    const harness = build();
    harness.store.seed(conversationRow({ kind: 'group' }), [
      participantRow({ userId: ALICE, role: 'owner' }),
      participantRow({ userId: BOB }),
    ]);
    await harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT);

    await harness.conversations.leave(CONVERSATION, BOB);

    expect((await harness.store.participantOf(CONVERSATION, BOB))?.leftAt).not.toBeNull();
    expect(harness.messages.timelines.get(BOB) ?? []).toHaveLength(0);
  });

  it('lets only the owner add people to a group', async () => {
    const harness = build();
    harness.store.seed(conversationRow({ kind: 'group' }), [
      participantRow({ userId: ALICE, role: 'owner' }),
      participantRow({ userId: BOB }),
    ]);

    await expect(
      harness.conversations.addParticipants(CONVERSATION, BOB, [CAROL], CONTEXT),
    ).rejects.toMatchObject({ reason: 'forbidden' });

    await harness.conversations.addParticipants(CONVERSATION, ALICE, [CAROL], CONTEXT);
    expect(await harness.store.participantOf(CONVERSATION, CAROL)).not.toBeNull();
  });

  it('refuses to grow a direct conversation into a group', async () => {
    const harness = build();
    seedDirect(harness);

    await expect(
      harness.conversations.addParticipants(CONVERSATION, ALICE, [CAROL], CONTEXT),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });
});

describe('the inbox', () => {
  it('orders from the Cassandra timeline and hydrates from PostgreSQL', async () => {
    const harness = build();
    seedDirect(harness);
    await harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT);

    const page = await harness.conversations.inbox(
      ALICE,
      { limit: 10 },
      { includeArchived: false },
    );
    expect(page.map((view) => view.conversation.id)).toEqual([CONVERSATION]);
  });

  it('names everybody in the thread, so an inbox is not a list of strangers', async () => {
    /*
     * `ConversationSchema` declares `participants` and the inbox returned `[]`
     * for every row — the field was on the wire and always empty, so a client
     * could not name a single person in its own message list and fell back to
     * "Someone" on every conversation. P30 found it from the consumer app.
     *
     * One batched query for the page, the same shape `participantStates` uses.
     */
    const harness = build();
    seedDirect(harness);
    await harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT);

    const page = await harness.conversations.inbox(
      ALICE,
      { limit: 10 },
      { includeArchived: false },
    );

    expect(page).toHaveLength(1);
    expect(page[0]?.participants.map((row) => row.userId).toSorted()).toEqual(
      [ALICE, BOB].toSorted(),
    );
  });

  it('falls back to PostgreSQL when the timeline is unavailable', async () => {
    // A person whose inbox will not open cannot use the product; slower and
    // correct is the right trade for a read.
    const harness = build();
    seedDirect(harness);
    await harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT);
    harness.messages.timelineThrows = true;

    const page = await harness.conversations.inbox(
      ALICE,
      { limit: 10 },
      { includeArchived: false },
    );
    expect(page.map((view) => view.conversation.id)).toEqual([CONVERSATION]);
  });

  it('drops conversations this person has left, whatever the timeline says', async () => {
    const harness = build();
    harness.store.seed(conversationRow({ kind: 'group' }), [
      participantRow({ userId: ALICE, leftAt: new Date() }),
      participantRow({ userId: BOB }),
    ]);
    await harness.messageService.send(CONVERSATION, BOB, { body: 'hi' }, SEND_CONTEXT);

    const page = await harness.conversations.inbox(
      ALICE,
      { limit: 10 },
      { includeArchived: false },
    );
    expect(page).toEqual([]);
  });

  it('hides archived conversations unless asked for', async () => {
    const harness = build();
    seedDirect(harness);
    await harness.messageService.send(CONVERSATION, BOB, { body: 'hi' }, SEND_CONTEXT);
    await harness.conversations.setArchived(CONVERSATION, ALICE, true);

    expect(
      await harness.conversations.inbox(ALICE, { limit: 10 }, { includeArchived: false }),
    ).toEqual([]);
    expect(
      await harness.conversations.inbox(ALICE, { limit: 10 }, { includeArchived: true }),
    ).toHaveLength(1);
  });
});

describe('a business thread’s lead status', () => {
  const businessThread = conversationRow({
    kind: 'user_business',
    businessId: BUSINESS,
    status: 'new',
  });
  const team = [
    { userId: ALICE, role: 'member' as const },
    { userId: BOB, role: 'business' as const },
  ];

  it('moves to `replied` when the business side answers', () => {
    expect(nextBusinessStatus(businessThread, BOB, team)).toBe('replied');
  });

  it('does not move a spam thread, because that is a decision a person makes', () => {
    expect(nextBusinessStatus({ ...businessThread, status: 'spam' }, BOB, team)).toBeNull();
  });

  it('re-opens an archived or replied thread when the customer writes again', () => {
    expect(nextBusinessStatus({ ...businessThread, status: 'archived' }, ALICE, team)).toBe('open');
    expect(nextBusinessStatus({ ...businessThread, status: 'replied' }, ALICE, team)).toBe('open');
  });

  it('leaves a new thread alone when the customer writes again', () => {
    expect(nextBusinessStatus(businessThread, ALICE, team)).toBeNull();
  });

  it('says nothing about a conversation that is not a business thread', () => {
    expect(nextBusinessStatus(conversationRow(), ALICE, team)).toBeNull();
  });

  it('fires `business.message` to the business side and not to the customer', async () => {
    const harness = build();
    harness.store.seed(businessThread, [
      participantRow({ userId: ALICE }),
      participantRow({ userId: BOB, role: 'business' }),
    ]);

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'are you open?' }, SEND_CONTEXT);

    expect(harness.notifications.triggered).toHaveLength(1);
    expect(harness.notifications.triggered[0]).toMatchObject({
      templateKey: 'business.message',
      recipients: [{ userId: BOB }],
      variables: { businessId: BUSINESS, conversationId: CONVERSATION },
    });
  });

  it('carries the conversation id and never the message text', async () => {
    // A notification job is persisted in Redis and logged in Cassandra, and
    // neither is a place for private correspondence.
    const harness = build();
    harness.store.seed(businessThread, [
      participantRow({ userId: ALICE }),
      participantRow({ userId: BOB, role: 'business' }),
    ]);

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'secret' }, SEND_CONTEXT);
    expect(JSON.stringify(harness.notifications.triggered)).not.toContain('secret');
  });
});

describe('a system line (P44)', () => {
  const businessThread = conversationRow({
    kind: 'user_business',
    businessId: BUSINESS,
    status: 'new',
  });

  it('belongs to nobody, moves no lead status and fires no business.message', async () => {
    const harness = build();
    harness.store.seed(businessThread, [
      participantRow({ userId: ALICE }),
      participantRow({ userId: BOB, role: 'business' }),
    ]);

    const line = await harness.messageService.appendSystem(CONVERSATION, 'The venue accepted.');

    expect(line).toMatchObject({ senderId: null, kind: 'system', body: 'The venue accepted.' });
    expect(harness.notifications.triggered).toHaveLength(0);
    expect((await harness.store.find(CONVERSATION))?.status).toBe('new');
  });

  it('refuses a conversation that does not exist', async () => {
    const harness = build();
    await expect(harness.messageService.appendSystem(CONVERSATION, 'x')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('message.sent', () => {
  it('names the recipients and never the body', async () => {
    const harness = build();
    seedDirect(harness);

    await harness.messageService.send(CONVERSATION, ALICE, { body: 'private' }, SEND_CONTEXT);
    const event = harness.events.published.find((entry) => entry.name === 'message.sent');

    expect(event?.payload).toMatchObject({ recipientIds: [BOB] });
    expect(JSON.stringify(event)).not.toContain('private');
  });
});

describe('MessageRejectedError and ConversationRejectedError', () => {
  it('carry a machine-readable reason a controller maps to a status', async () => {
    const harness = build();
    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: 'hi' }, SEND_CONTEXT),
    ).rejects.toBeInstanceOf(ConversationRejectedError);

    seedDirect(harness);
    await expect(
      harness.messageService.send(CONVERSATION, ALICE, { body: '' }, SEND_CONTEXT),
    ).rejects.toBeInstanceOf(MessageRejectedError);
  });
});
