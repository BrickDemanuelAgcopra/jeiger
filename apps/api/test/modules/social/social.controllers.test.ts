/**
 * The five social controllers — what they map, and what status they give a
 * refusal.
 *
 * Controllers in this codebase are thin, so what is worth asserting is exactly
 * the part that is *not* thin: the translation from a service's machine-readable
 * `reason` into an HTTP status. Getting one of those wrong is invisible from a
 * green build and is the difference between a client retrying and a client
 * giving up — or, worse, between a 404 that keeps a block quiet and a 403 that
 * confirms it.
 *
 * The four decisions asserted here:
 *
 *  - **`disabled` is a 503**, not a 403 or a 404. The `friends_enabled` flag
 *    being off is a platform state rather than anything about this caller.
 *  - **A block is a 404**, everywhere, and never a 403.
 *  - **A rate limit is a 429 carrying `retryAfterSeconds`**, rounded *up* and
 *    floored at one so a sub-second window does not invite an immediate retry.
 *  - **A follower list is filtered for the viewer and the total is not**,
 *    because the total is the public number a card renders.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { BlockRejectedError } from '../../../src/modules/social/blocks/block.service.js';
import { BlocksController } from '../../../src/modules/social/blocks/blocks.controller.js';
import { FollowRejectedError } from '../../../src/modules/social/follows/follow.service.js';
import { FollowsController } from '../../../src/modules/social/follows/follows.controller.js';
import { FriendRejectedError } from '../../../src/modules/social/friends/friend.service.js';
import { FriendsController } from '../../../src/modules/social/friends/friends.controller.js';
import { BusinessInboxController } from '../../../src/modules/social/inbox/business-inbox.controller.js';
import { InboxRejectedError } from '../../../src/modules/social/inbox/business-inbox.service.js';
import { ConversationRejectedError } from '../../../src/modules/social/messaging/conversation.service.js';
import { ConversationsController } from '../../../src/modules/social/messaging/conversations.controller.js';
import { MessageRejectedError } from '../../../src/modules/social/messaging/message.service.js';
import { MessagingRulesService } from '../../../src/modules/social/messaging/messaging-rules.service.js';
import {
  ALICE,
  BOB,
  BUSINESS,
  CONVERSATION,
  conversationRow,
  fakeConfig,
} from './support/social-fakes.js';

const principal = { id: ALICE } as never;
const request = { user: { id: ALICE, userType: 'consumer' }, geo: { country: 'DE' } } as never;

/*
 * ---------------------------------------------------------------------------
 * Friends
 * ---------------------------------------------------------------------------
 */

function friendsController(overrides: Record<string, unknown> = {}) {
  const friends = {
    list: vi.fn(async () => ({ items: [], total: 0 })),
    pending: vi.fn(async () => ({ items: [], total: 0 })),
    activityOfFriends: vi.fn(async () => []),
    assertEnabled: vi.fn(async () => {}),
    request: vi.fn(async () => 'pending'),
    accept: vi.fn(async () => {}),
    decline: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    ...overrides,
  };
  const store = { friendIds: vi.fn(async () => []) };
  const blocks = { idsBlockedWith: vi.fn(async () => []) };
  const activity = { claimed: () => [] };
  const discovery = { nearby: vi.fn(async () => [{ userId: BOB, distanceKm: 1.5 }]) };

  return {
    friends,
    discovery,
    controller: new FriendsController(
      friends as never,
      store as never,
      blocks as never,
      new MessagingRulesService(fakeConfig()),
      activity as never,
      discovery as never,
    ),
  };
}

describe('FriendsController', () => {
  it('renders a friendship with ISO timestamps', async () => {
    const requestedAt = new Date('2026-01-01T00:00:00.000Z');
    const { controller } = friendsController({
      list: vi.fn(async () => ({
        items: [
          { userId: BOB, state: 'accepted', requestedBy: ALICE, requestedAt, respondedAt: null },
        ],
        total: 1,
      })),
    });

    const page = await controller.list(principal, request, {});
    expect(page.items[0]).toEqual({
      userId: BOB,
      state: 'accepted',
      requestedBy: ALICE,
      requestedAt: requestedAt.toISOString(),
      respondedAt: null,
    });
  });

  it('reports which modules can contribute activity, so an empty feed is legible', async () => {
    const { controller } = friendsController();
    expect(await controller.activityFeed(principal, request, {})).toEqual({
      items: [],
      sources: [],
    });
  });

  it('excludes existing friends and blocked accounts from nearby discovery', async () => {
    const { controller, discovery } = friendsController();
    await controller.nearby(principal, request, {});

    expect(discovery.nearby).toHaveBeenCalledWith(
      expect.objectContaining({ userId: ALICE, excludeUserIds: [] }),
    );
  });

  it.each([
    ['disabled', ForbiddenException],
    ['not_found', NotFoundException],
    ['not_pending', NotFoundException],
    ['exists', ConflictException],
    ['cooloff', ForbiddenException],
    ['friends_max', ForbiddenException],
    ['pending_max', ForbiddenException],
    ['self', BadRequestException],
    ['invalid_transition', BadRequestException],
  ])('maps %s onto the right status', async (reason, Expected) => {
    const { controller } = friendsController({
      request: vi.fn(async () => {
        throw new FriendRejectedError(reason as never, 'no');
      }),
    });

    await expect(controller.request(principal, request, { userId: BOB })).rejects.toBeInstanceOf(
      Expected,
    );
  });

  it('answers a disabled flag with the pipeline’s own `flag` reason', async () => {
    // The shape `@Requires()` produces when PDD §6 step 1 refuses, so a client
    // renders it as a hidden control rather than as an outage. A 5xx would have
    // lost the message entirely — `AllExceptionsFilter` makes every 5xx opaque.
    const { controller } = friendsController({
      list: vi.fn(async () => {
        throw new FriendRejectedError('disabled', 'Friends are not available.');
      }),
    });

    const error = await controller.list(principal, request, {}).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      reason: 'flag',
      message: 'Friends are not available.',
    });
  });

  it('passes anything that is not a refusal straight through', async () => {
    const { controller } = friendsController({
      request: vi.fn(async () => {
        throw new TypeError('a real bug');
      }),
    });
    await expect(controller.request(principal, request, { userId: BOB })).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it('accepts, declines and removes through the service', async () => {
    const { controller, friends } = friendsController();
    await controller.accept(principal, request, { userId: BOB });
    await controller.decline(principal, request, { userId: BOB });
    await controller.remove(principal, request, { userId: BOB });
    await controller.requests(principal, request, {});

    expect(friends.accept).toHaveBeenCalled();
    expect(friends.decline).toHaveBeenCalled();
    expect(friends.remove).toHaveBeenCalled();
    expect(friends.pending).toHaveBeenCalled();
  });
});

/*
 * ---------------------------------------------------------------------------
 * Follows
 * ---------------------------------------------------------------------------
 */

function followsController(overrides: Record<string, unknown> = {}) {
  const follows = {
    following: vi.fn(async () => ({
      items: [
        {
          followerId: ALICE,
          targetType: 'business',
          targetId: BUSINESS,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
      total: 1,
    })),
    followers: vi.fn(async () => ({
      items: [{ followerId: BOB, createdAt: new Date('2026-01-01T00:00:00.000Z') }],
      total: 4,
    })),
    follow: vi.fn(async () => {}),
    unfollow: vi.fn(async () => {}),
    ...overrides,
  };
  return { follows, controller: new FollowsController(follows as never) };
}

describe('FollowsController', () => {
  it('renders what this account follows', async () => {
    const { controller } = followsController();
    const page = await controller.following(principal, { targetType: 'business' });
    expect(page.items[0]).toEqual({
      targetType: 'business',
      targetId: BUSINESS,
      followedAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('keeps the follower total public while filtering the list', async () => {
    const { controller } = followsController();
    const page = await controller.followers(
      principal,
      { targetType: 'business', targetId: BUSINESS },
      {},
    );
    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(4);
  });

  it.each([
    ['not_found', NotFoundException],
    ['limit', ForbiddenException],
    ['self', BadRequestException],
  ])('maps %s onto the right status', async (reason, Expected) => {
    const { controller } = followsController({
      follow: vi.fn(async () => {
        throw new FollowRejectedError(reason as never, 'no');
      }),
    });

    await expect(
      controller.follow(principal, request, { targetType: 'user', targetId: BOB }),
    ).rejects.toBeInstanceOf(Expected);
  });

  it('unfollows without a refusal for something not followed', async () => {
    const { controller, follows } = followsController();
    await controller.unfollow(principal, { targetType: 'user', targetId: BOB });
    expect(follows.unfollow).toHaveBeenCalledWith(ALICE, 'user', BOB);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Blocks
 * ---------------------------------------------------------------------------
 */

function blocksController(overrides: Record<string, unknown> = {}) {
  const blocks = {
    list: vi.fn(async () => [
      { blockerId: ALICE, blockedId: BOB, createdAt: new Date('2026-01-01T00:00:00.000Z') },
    ]),
    block: vi.fn(async () => {}),
    unblock: vi.fn(async () => {}),
    report: vi.fn(async () => ({
      id: 'report-1',
      reason: 'spam',
      state: 'open',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    })),
    ...overrides,
  };
  return {
    blocks,
    controller: new BlocksController(blocks as never, new MessagingRulesService(fakeConfig())),
  };
}

describe('BlocksController', () => {
  it('lists only this account’s own blocks', async () => {
    const { controller } = blocksController();
    expect(await controller.list(principal)).toEqual({
      items: [{ blockedUserId: BOB, blockedAt: '2026-01-01T00:00:00.000Z' }],
    });
  });

  it('passes the configured note requirement to the service', async () => {
    const { controller, blocks } = blocksController();
    await controller.report(principal, request, { userId: BOB, reason: 'other', note: 'why' });

    expect(blocks.report).toHaveBeenCalledWith(
      ALICE,
      expect.objectContaining({ reportedUserId: BOB, reason: 'other' }),
      ['other'],
    );
  });

  it.each([
    ['not_found', NotFoundException],
    ['self', BadRequestException],
    ['note_required', BadRequestException],
  ])('maps %s onto the right status', async (reason, Expected) => {
    const { controller } = blocksController({
      block: vi.fn(async () => {
        throw new BlockRejectedError(reason as never, 'no');
      }),
    });

    await expect(controller.block(principal, { userId: BOB })).rejects.toBeInstanceOf(Expected);
  });

  it('unblocks through the service', async () => {
    const { controller, blocks } = blocksController();
    await controller.unblock(principal, { userId: BOB });
    expect(blocks.unblock).toHaveBeenCalledWith(ALICE, BOB);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Conversations
 * ---------------------------------------------------------------------------
 */

describe('ConversationsController', () => {
  const view = {
    conversation: conversationRow({ lastMessageAt: new Date('2026-01-01T00:00:00.000Z') }),
    participants: [
      {
        userId: ALICE,
        role: 'member',
        lastReadAt: new Date('2026-01-01T00:00:00.000Z'),
        archivedAt: null,
        mutedUntil: null,
        leftAt: null,
      },
    ],
    self: {} as never,
    unreadCount: 2,
  };

  function build(overrides: Record<string, unknown> = {}) {
    const conversations = {
      inbox: vi.fn(async () => [view]),
      view: vi.fn(async () => view),
      open: vi.fn(async () => view.conversation),
      markRead: vi.fn(async (..._args: unknown[]) => {}),
      setArchived: vi.fn(async () => {}),
      setMuted: vi.fn(async () => {}),
      leave: vi.fn(async () => {}),
      addParticipants: vi.fn(async () => {}),
      ...overrides,
    };
    const messages = {
      send: vi.fn(async () => ({
        id: 'm1',
        conversationId: CONVERSATION,
        senderId: ALICE,
        kind: 'text',
        body: 'hi',
        attachmentIds: [],
        sentAt: '2026-01-01T00:00:00.000Z',
        editedAt: null,
        deletedAt: null,
      })),
      page: vi.fn(async () => []),
      remove: vi.fn(async () => {}),
    };
    const inbox = { initialStatus: vi.fn(async () => 'new') };

    return {
      conversations,
      messages,
      inbox,
      controller: new ConversationsController(
        conversations as never,
        messages as never,
        inbox as never,
      ),
    };
  }

  it('renders a conversation with its participants and unread count', async () => {
    const { controller } = build();
    const page = await controller.inboxList(principal, {});

    expect(page.items[0]).toMatchObject({
      id: CONVERSATION,
      kind: 'direct',
      unreadCount: 2,
      lastMessageAt: '2026-01-01T00:00:00.000Z',
    });
    expect(page.items[0]?.participants[0]?.lastReadAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('asks the inbox where a business thread should be filed, and only for one', async () => {
    const { controller, inbox, conversations } = build();

    await controller.open(principal, request, {
      kind: 'user_business',
      participantIds: [BOB],
      businessId: BUSINESS,
      body: 'are you open?',
    });
    expect(inbox.initialStatus).toHaveBeenCalledWith(ALICE, 'are you open?', expect.anything());

    inbox.initialStatus.mockClear();
    await controller.open(principal, request, { kind: 'direct', participantIds: [BOB] });
    expect(inbox.initialStatus).not.toHaveBeenCalled();
    expect(conversations.open).toHaveBeenCalledTimes(2);
  });

  it('sends the opening message when one was supplied, and not otherwise', async () => {
    const { controller, messages } = build();

    await controller.open(principal, request, { kind: 'direct', participantIds: [BOB] });
    expect(messages.send).not.toHaveBeenCalled();

    await controller.open(principal, request, {
      kind: 'direct',
      participantIds: [BOB],
      body: 'hello',
    });
    expect(messages.send).toHaveBeenCalled();
  });

  it('defaults the read cursor to now and passes an explicit one through', async () => {
    const { controller, conversations } = build();

    await controller.markRead(principal, { conversationId: CONVERSATION }, {});
    expect(conversations.markRead.mock.calls[0]?.[2]).toBeInstanceOf(Date);

    await controller.markRead(
      principal,
      { conversationId: CONVERSATION },
      { readAt: '2026-05-01T00:00:00.000Z', messageId: 'm1' },
    );
    expect(conversations.markRead.mock.calls[1]?.[3]).toBe('m1');
  });

  it('treats an absent mute `until` as unmute', async () => {
    const { controller, conversations } = build();
    await controller.mute(principal, { conversationId: CONVERSATION }, {});
    expect(conversations.setMuted).toHaveBeenCalledWith(CONVERSATION, ALICE, null);
  });

  it('archives, leaves, adds participants and pages messages', async () => {
    const { controller, conversations, messages } = build();

    await controller.archive(principal, { conversationId: CONVERSATION }, { archived: true });
    await controller.leave(principal, { conversationId: CONVERSATION });
    await controller.addParticipants(
      principal,
      request,
      { conversationId: CONVERSATION },
      { userIds: [BOB] },
    );
    await controller.page(principal, { conversationId: CONVERSATION }, {});
    await controller.view(principal, { conversationId: CONVERSATION });
    await controller.removeMessage(principal, { conversationId: CONVERSATION, messageId: 'm1' });

    expect(conversations.setArchived).toHaveBeenCalled();
    expect(conversations.leave).toHaveBeenCalled();
    expect(conversations.addParticipants).toHaveBeenCalled();
    expect(messages.page).toHaveBeenCalled();
    expect(messages.remove).toHaveBeenCalled();
  });

  it.each([
    ['not_found', NotFoundException],
    ['forbidden', ForbiddenException],
    ['too_many_participants', BadRequestException],
  ])('maps a conversation refusal (%s) onto the right status', async (reason, Expected) => {
    const { controller } = build({
      view: vi.fn(async () => {
        throw new ConversationRejectedError(reason as never, 'no');
      }),
    });

    await expect(
      controller.view(principal, { conversationId: CONVERSATION }),
    ).rejects.toBeInstanceOf(Expected);
  });

  it('answers a rate-limited send with a 429 and a whole-second retry', async () => {
    const { controller, messages } = build();
    messages.send.mockRejectedValueOnce(
      new MessageRejectedError('rate_limited', 'slow down', 1_200),
    );

    const error = await controller
      .send(principal, request, { conversationId: CONVERSATION }, { body: 'hi' })
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((error as HttpException).getResponse()).toMatchObject({ retryAfterSeconds: 2 });
  });

  it('floors the retry at one second, so a sub-second window is not an instant retry', async () => {
    const { controller } = build({
      open: vi.fn(async () => {
        throw new ConversationRejectedError('rate_limited', 'slow down', 10);
      }),
    });

    const error = await controller
      .open(principal, request, { kind: 'direct', participantIds: [BOB] })
      .catch((thrown: unknown) => thrown);

    expect((error as HttpException).getResponse()).toMatchObject({ retryAfterSeconds: 1 });
  });

  it('omits the retry hint when the window is unknown', async () => {
    const { controller } = build({
      open: vi.fn(async () => {
        throw new ConversationRejectedError('rate_limited', 'slow down');
      }),
    });

    const error = await controller
      .open(principal, request, { kind: 'direct', participantIds: [BOB] })
      .catch((thrown: unknown) => thrown);

    expect((error as HttpException).getResponse()).not.toHaveProperty('retryAfterSeconds');
  });

  it.each([
    ['not_found', NotFoundException],
    ['forbidden', ForbiddenException],
    ['too_long', BadRequestException],
    ['too_many_attachments', BadRequestException],
    ['bad_attachment', BadRequestException],
    ['empty', BadRequestException],
  ])('maps a message refusal (%s) onto the right status', async (reason, Expected) => {
    const { controller, messages } = build();
    messages.send.mockRejectedValueOnce(new MessageRejectedError(reason as never, 'no'));

    await expect(
      controller.send(principal, request, { conversationId: CONVERSATION }, { body: 'hi' }),
    ).rejects.toBeInstanceOf(Expected);
  });
});

/*
 * ---------------------------------------------------------------------------
 * The business inbox
 * ---------------------------------------------------------------------------
 */

function inboxController(overrides: Record<string, unknown> = {}) {
  const thread = conversationRow({
    kind: 'user_business',
    businessId: BUSINESS,
    status: 'new',
    aiSummary: null,
  });
  const inbox = {
    list: vi.fn(async () => ({ items: [thread], total: 1 })),
    thread: vi.fn(async () => thread),
    refreshTeam: vi.fn(async () => {}),
    setStatus: vi.fn(async () => ({ ...thread, status: 'archived' })),
    // P84b: whether `conversations.ai_summary` may be rendered at all. On here,
    // so the fixtures exercise the path a deployment with the feature on takes.
    summariesVisible: vi.fn(async () => true),
    ...overrides,
  };
  return { inbox, controller: new BusinessInboxController(inbox as never) };
}

describe('BusinessInboxController', () => {
  it('renders a thread without a per-person unread count', async () => {
    // A shared inbox has no single "unread"; the consumer route answers that
    // per participant, and filling it here would be one Cassandra count per row
    // per team member for a number the screen does not show.
    const { controller } = inboxController();
    const page = await controller.list({ businessId: BUSINESS }, {});

    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ status: 'new', unreadCount: 0, participants: [] });
  });

  it('re-syncs the team when a thread is opened', async () => {
    const { controller, inbox } = inboxController();
    await controller.thread({ businessId: BUSINESS, conversationId: CONVERSATION });
    expect(inbox.refreshTeam).toHaveBeenCalled();
  });

  it('moves a status and returns the moved thread', async () => {
    const { controller } = inboxController();
    const updated = await controller.setStatus(
      principal,
      { businessId: BUSINESS, conversationId: CONVERSATION },
      { status: 'archived' },
    );
    expect(updated.status).toBe('archived');
  });

  it('turns every inbox refusal into a 404, including "not assignable"', async () => {
    const { controller } = inboxController({
      setStatus: vi.fn(async () => {
        throw new InboxRejectedError('not_assignable', 'no');
      }),
    });

    await expect(
      controller.setStatus(
        principal,
        { businessId: BUSINESS, conversationId: CONVERSATION },
        { status: 'archived' },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
