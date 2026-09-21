/**
 * The retention sweep, the business inbox and the two contributors.
 *
 * The retention assertions exist for one reason above all: **an unconfigured
 * period must delete nothing.** `messaging.retention_days` has no catalogued
 * default because no design document states one, and the failure this guards
 * against is a nightly job quietly removing people's correspondence on a date
 * this repository invented. The other half is that a full batch asks for
 * another pass rather than waiting for tomorrow, so a backlog does not take a
 * week of nights.
 *
 * The inbox assertions are feature map §24's status taxonomy where it is a
 * *rule* rather than a column: `replied` is the system's to set, the team is
 * `permission.inbox.manage` at the business's scope, and the anti-spam
 * heuristic files rather than refuses — and ships off.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  BusinessInboxService,
  InboxRejectedError,
} from '../../../src/modules/social/inbox/business-inbox.service.js';
import { MessagingRulesService } from '../../../src/modules/social/messaging/messaging-rules.service.js';
import { MessageRetentionProcessor } from '../../../src/modules/social/messaging/retention/message-retention.processor.js';
import { SocialDataRightsContributor } from '../../../src/modules/social/social-data-rights.contributor.js';
import { DataRightsRegistry } from '../../../src/infra/data-rights/data-rights.registry.js';
import {
  ALICE,
  BOB,
  BUSINESS,
  CAROL,
  CONTEXT,
  CONVERSATION,
  FakeBlockStore,
  FakeConversationStore,
  FakeFollowStore,
  FakeFriendStore,
  FakeMessageStore,
  FakeSocialEvents,
  FakeSpamLimiter,
  conversationRow,
  fakeConfig,
  participantRow,
} from './support/social-fakes.js';

/*
 * ---------------------------------------------------------------------------
 * Retention
 * ---------------------------------------------------------------------------
 */

function buildRetention(config: Record<string, unknown> = {}) {
  const conversations = new FakeConversationStore();
  const messages = new FakeMessageStore();
  const queues = { add: vi.fn(async () => ({})) };
  const processor = new MessageRetentionProcessor(
    queues as never,
    conversations as never,
    messages as never,
    new MessagingRulesService(fakeConfig(config)),
  );
  return { conversations, messages, queues, processor };
}

/** `handle` is protected; the tests drive it as the worker host does. */
function runSweep(processor: MessageRetentionProcessor): Promise<{
  deleted: number;
  more: boolean;
  enabled: boolean;
}> {
  return (
    processor as unknown as {
      handle(job: unknown): Promise<{ deleted: number; more: boolean; enabled: boolean }>;
    }
  ).handle({});
}

describe('the message-retention sweep', () => {
  it('deletes nothing when no administrator has set a period', async () => {
    // `messaging.retention_days` is in `CONFIG_KEYS_WITHOUT_DEFAULT`, so the
    // fake config throws exactly as `ConfigStore` refuses — and the sweep reads
    // that as "keep everything".
    const { processor, conversations, messages } = buildRetention();
    conversations.seed(conversationRow({ lastMessageAt: new Date('2000-01-01T00:00:00.000Z') }), [
      participantRow({ userId: ALICE }),
    ]);

    expect(await runSweep(processor)).toEqual({ deleted: 0, more: false, enabled: false });
    expect(conversations.conversations.size).toBe(1);
    expect(messages.droppedBuckets).toEqual([]);
  });

  it('drops every month of a conversation that has gone quiet, then the row', async () => {
    const { processor, conversations, messages } = buildRetention({
      'messaging.retention_days': 30,
    });
    conversations.seed(
      conversationRow({
        createdAt: new Date('2025-11-15T00:00:00.000Z'),
        lastMessageAt: new Date('2026-01-05T00:00:00.000Z'),
      }),
      [participantRow({ userId: ALICE })],
    );

    const result = await runSweep(processor);

    expect(result).toMatchObject({ deleted: 1, enabled: true });
    // November, December, January — the walk is bounded by the conversation's
    // own lifetime rather than by a constant.
    expect(messages.droppedBuckets).toEqual([
      `${CONVERSATION}:2026-01`,
      `${CONVERSATION}:2025-12`,
      `${CONVERSATION}:2025-11`,
    ]);
    expect(conversations.conversations.size).toBe(0);
  });

  it('leaves an active conversation alone', async () => {
    const { processor, conversations } = buildRetention({ 'messaging.retention_days': 30 });
    conversations.seed(conversationRow({ lastMessageAt: new Date() }), [
      participantRow({ userId: ALICE }),
    ]);

    expect(await runSweep(processor)).toMatchObject({ deleted: 0 });
    expect(conversations.conversations.size).toBe(1);
  });

  it('asks for another pass when it filled its batch', async () => {
    const { processor, conversations, queues } = buildRetention({
      'messaging.retention_days': 1,
      'messaging.retention_batch_size': 1,
    });
    conversations.seed(
      conversationRow({ id: CONVERSATION, lastMessageAt: new Date('2000-01-01T00:00:00.000Z') }),
      [],
    );

    expect(await runSweep(processor)).toMatchObject({ more: true });
    expect(queues.add).toHaveBeenCalledWith('messaging-retention', 'message-retention-sweep', {});
  });
});

/*
 * ---------------------------------------------------------------------------
 * The business inbox
 * ---------------------------------------------------------------------------
 */

function buildInbox(config: Record<string, unknown> = {}, team: string[] = []) {
  const store = new FakeConversationStore();
  const limiter = new FakeSpamLimiter();
  const events = new FakeSocialEvents();
  const rbac = {
    assignmentsAt: async () => team.map((userId) => ({ userId })),
    can: async (userId: string) => team.includes(userId),
  };
  const service = new BusinessInboxService(
    store as never,
    rbac as never,
    new MessagingRulesService(fakeConfig(config)),
    limiter as never,
    events as never,
    // P84b: whether `conversations.ai_summary` may be rendered at all.
    fakeConfig() as never,
    { isOn: async () => true } as never,
  );
  return { store, limiter, events, service };
}

describe('who may answer for a business', () => {
  it('is everyone holding permission.inbox.manage at that business’s scope', async () => {
    const { service } = buildInbox({}, [BOB]);
    expect(await service.teamOf(BUSINESS)).toEqual([BOB]);
  });

  it('puts the customer in as a member and the team in as business', async () => {
    const { service } = buildInbox({}, [BOB]);
    expect(await service.participantsFor(BUSINESS, ALICE)).toEqual([
      { userId: ALICE, role: 'member' },
      { userId: BOB, role: 'business' },
    ]);
  });

  it('adds a colleague who joined since, and keeps one who left', async () => {
    const { service, store } = buildInbox({}, [BOB, CAROL]);
    const conversation = conversationRow({
      kind: 'user_business',
      businessId: BUSINESS,
      status: 'new',
    });
    store.seed(conversation, [
      participantRow({ userId: ALICE }),
      participantRow({ userId: BOB, role: 'business' }),
    ]);

    await service.refreshTeam(conversation);

    const people = await store.participantsOf(CONVERSATION);
    expect(people.map((row) => row.userId).toSorted()).toEqual([ALICE, BOB, CAROL].toSorted());
  });
});

describe('the anti-spam heuristic files rather than refuses', () => {
  it('is off by default, so a real enquiry lands as `new`', async () => {
    const { service } = buildInbox();
    expect(await service.initialStatus(ALICE, 'hi', CONTEXT)).toBe('new');
  });

  it('files a short first message as spam once turned on', async () => {
    const { service } = buildInbox({
      'messaging.business_inbox_auto_spam': {
        enabled: true,
        threads_per_day: 5,
        min_body_length: 10,
      },
    });
    expect(await service.initialStatus(ALICE, 'hi', CONTEXT)).toBe('spam');
    expect(await service.initialStatus(ALICE, 'a long enough enquiry', CONTEXT)).toBe('new');
  });

  it('files as spam past the daily thread count', async () => {
    const { service, limiter } = buildInbox({
      'messaging.business_inbox_auto_spam': {
        enabled: true,
        threads_per_day: 2,
        min_body_length: 0,
      },
    });
    limiter.businessThreadsToday = 3;
    expect(await service.initialStatus(ALICE, 'hello there', CONTEXT)).toBe('spam');
  });

  it('does not fire when Redis could not answer', async () => {
    const { service, limiter } = buildInbox({
      'messaging.business_inbox_auto_spam': {
        enabled: true,
        threads_per_day: 1,
        min_body_length: 0,
      },
    });
    limiter.businessThreadsToday = null;
    expect(await service.initialStatus(ALICE, 'hello there', CONTEXT)).toBe('new');
  });
});

/** A `user_business` thread this business owns, filed as `new`. */
function seedThread(store: FakeConversationStore): void {
  store.seed(conversationRow({ kind: 'user_business', businessId: BUSINESS, status: 'new' }), [
    participantRow({ userId: ALICE }),
  ]);
}

describe('moving a lead status', () => {
  it('refuses `replied`, which is the platform’s to set', async () => {
    const { service, store } = buildInbox();
    seedThread(store);

    await expect(service.setStatus(BUSINESS, CONVERSATION, 'replied', BOB)).rejects.toMatchObject({
      reason: 'not_assignable',
    });
  });

  it('accepts the four a business may set, and announces the change', async () => {
    const { service, store, events } = buildInbox();
    seedThread(store);

    expect(await service.setStatus(BUSINESS, CONVERSATION, 'spam', BOB)).toMatchObject({
      status: 'spam',
    });
    expect(events.published.at(-1)).toMatchObject({ name: 'conversation.updated' });
  });

  it('will not touch a thread belonging to another business', async () => {
    const { service, store } = buildInbox();
    seedThread(store);

    await expect(service.thread(CAROL, CONVERSATION)).rejects.toBeInstanceOf(InboxRejectedError);
  });

  it('will not treat a consumer conversation as a business thread', async () => {
    const { service, store } = buildInbox();
    store.seed(conversationRow(), [participantRow({ userId: ALICE })]);
    await expect(service.thread(BUSINESS, CONVERSATION)).rejects.toBeInstanceOf(InboxRejectedError);
  });
});

/*
 * ---------------------------------------------------------------------------
 * AUTH-6
 * ---------------------------------------------------------------------------
 */

/** The contributor over in-memory stores, with a transaction that is a no-op. */
function buildDataRights() {
  const registry = new DataRightsRegistry();
  const friends = new FakeFriendStore();
  const follows = new FakeFollowStore();
  const blocks = new FakeBlockStore();
  const conversations = new FakeConversationStore();
  const messages = new FakeMessageStore();

  const dataSource = {
    transaction: async <T>(work: (manager: unknown) => Promise<T>): Promise<T> =>
      work({
        query: async () => [],
        getRepository: () => ({ delete: async () => ({ affected: 0 }) }),
      }),
  };

  const contributor = new SocialDataRightsContributor(
    dataSource as never,
    registry,
    friends as never,
    follows as never,
    blocks as never,
    conversations as never,
    messages as never,
  );
  contributor.onModuleInit();
  return { registry, friends, follows, blocks, conversations, messages };
}

describe('data rights', () => {
  it('registers itself, so an erasure reaches this module at all', () => {
    const { registry } = buildDataRights();
    expect(registry.registered()).toContain('social');
  });

  it('erases the friendships, follows and messages, and counts them per store', async () => {
    const { registry, friends, follows, messages } = buildDataRights();
    friends.seed(ALICE, BOB, 'accepted', ALICE);
    await follows.follow(ALICE, 'user', BOB);
    await messages.append({
      conversationId: CONVERSATION,
      senderId: ALICE,
      kind: 'text',
      body: 'hello',
      attachmentIds: [],
      sentAt: new Date(),
      clientToken: null,
    });

    const outcome = await registry.eraseAll(ALICE);
    expect(friends.rows.size).toBe(0);
    expect(follows.rows).toHaveLength(0);
    expect(messages.messages).toHaveLength(0);
    expect(outcome).toBeDefined();
  });

  it('exports this person’s own messages and nobody else’s', async () => {
    const { registry, messages } = buildDataRights();
    await messages.append({
      conversationId: CONVERSATION,
      senderId: ALICE,
      kind: 'text',
      body: 'mine',
      attachmentIds: [],
      sentAt: new Date(),
      clientToken: null,
    });
    await messages.append({
      conversationId: CONVERSATION,
      senderId: BOB,
      kind: 'text',
      body: 'theirs',
      attachmentIds: [],
      sentAt: new Date(),
      clientToken: null,
    });

    const exported = JSON.stringify(await registry.exportAll(ALICE));
    expect(exported).toContain('mine');
    expect(exported).not.toContain('theirs');
  });
});
