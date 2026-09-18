/* oxlint-disable no-await-in-loop -- these are in-memory fakes whose methods
   are `async` only because the real stores are. The loops await nothing that
   touches a socket, so `Promise.all` would buy nothing and would make the
   ordering the tests assert on nondeterministic. */
/**
 * In-memory stand-ins for everything `modules/social` reaches outside itself.
 *
 * The arrangement `test/modules/business/support/fakes.ts` established, and for
 * its reason: every dependency this module has *is* a narrow port in production
 * — `ConfigStore`'s typed `get`, `FlagsService.isOn`, `MESSAGING_POLICY`,
 * `PEOPLE_DISCOVERY`, `MEDIA_LOOKUP`, `EntitlementResolver.can`,
 * `CHAT_BROADCASTER` — which is what makes each of these a few lines rather
 * than a Testcontainers boot. The integration suite covers the SQL and the CQL;
 * these cover the rules.
 *
 * `FakeConfigStore` is re-exported from the business fakes rather than
 * reimplemented, so a test that passes here is asserting the behaviour the
 * **real catalogue defaults** produce.
 */

import { friendshipPair, type FriendshipState } from '@jeiger/contracts';

import type { ConversationParticipantRow } from '../../../../src/modules/social/entities/conversation-participant.entity.js';
import type { ConversationRow } from '../../../../src/modules/social/entities/conversation.entity.js';
import type { FollowRow } from '../../../../src/modules/social/entities/follow.entity.js';
import type { FriendshipRow } from '../../../../src/modules/social/entities/friendship.entity.js';
import type { UserBlockRow } from '../../../../src/modules/social/entities/user-block.entity.js';
import type { UserReportRow } from '../../../../src/modules/social/entities/user-report.entity.js';
import type { FriendView } from '../../../../src/modules/social/friends/friend.store.js';
import type { LimitDecision } from '../../../../src/modules/social/messaging/spam-limiter.service.js';
import type {
  StoredMessage,
  TimelineEntry,
} from '../../../../src/modules/social/messaging/message.store.js';

export { fakeConfig, FakeConfigStore } from '../../business/support/fakes.js';

export const ALICE = 'aaaaaaaa-1111-4111-8111-111111111111';
export const BOB = 'bbbbbbbb-1111-4111-8111-111111111111';
export const CAROL = 'cccccccc-1111-4111-8111-111111111111';
export const BUSINESS = 'dddddddd-1111-4111-8111-111111111111';
export const CONVERSATION = 'eeeeeeee-1111-4111-8111-111111111111';
export const COLLECTION = 'ffffffff-1111-4111-8111-111111111111';

/** A `SocialContext` with no region and no flag dimensions — the global chain. */
export const CONTEXT = { flags: {}, config: {} } as const;

/** The same, plus an entitlement context, for `MessageService`. */
export const SEND_CONTEXT = { ...CONTEXT, entitlement: { userId: ALICE } } as const;

export const fakeDataSource = () =>
  ({
    transaction: async <T>(work: (manager: unknown) => Promise<T> | T): Promise<T> => work({}),
  }) as never;

/*
 * ---------------------------------------------------------------------------
 * Flags and entitlements
 * ---------------------------------------------------------------------------
 */

export class FakeFlags {
  constructor(private readonly on: Record<string, boolean> = {}) {}
  setOn(key: string, value: boolean): void {
    this.on[key] = value;
  }
  async isOn(key: string): Promise<boolean> {
    return this.on[key] ?? true;
  }
}

export class FakeEntitlements {
  allowed = true;
  calls: string[] = [];
  async can(_context: unknown, featureKey: string): Promise<{ allowed: boolean }> {
    this.calls.push(featureKey);
    return { allowed: this.allowed };
  }
}

/*
 * ---------------------------------------------------------------------------
 * Stores
 * ---------------------------------------------------------------------------
 */

export class FakeFriendStore {
  readonly rows = new Map<string, FriendshipRow>();

  private key(a: string, b: string): string {
    const { low, high } = friendshipPair(a, b);
    return `${low}:${high}`;
  }

  seed(a: string, b: string, state: FriendshipState, requestedBy: string, at = new Date()): void {
    const { low, high } = friendshipPair(a, b);
    this.rows.set(this.key(a, b), {
      userLowId: low,
      userHighId: high,
      state,
      requestedBy,
      requestedAt: at,
      respondedAt: state === 'pending' ? null : at,
      createdAt: at,
      updatedAt: at,
    });
  }

  async find(a: string, b: string): Promise<FriendshipRow | null> {
    return this.rows.get(this.key(a, b)) ?? null;
  }

  async findForUpdate(a: string, b: string): Promise<FriendshipRow | null> {
    return this.find(a, b);
  }

  async areFriends(a: string, b: string): Promise<boolean> {
    return (await this.find(a, b))?.state === 'accepted';
  }

  async request(requesterId: string, targetId: string, now: Date): Promise<FriendshipRow> {
    this.seed(requesterId, targetId, 'pending', requesterId, now);
    return this.rows.get(this.key(requesterId, targetId)) as FriendshipRow;
  }

  async setState(a: string, b: string, state: FriendshipState, now: Date): Promise<void> {
    const row = this.rows.get(this.key(a, b));
    if (row === undefined) return;
    this.rows.set(this.key(a, b), { ...row, state, respondedAt: now });
  }

  async deletePair(a: string, b: string): Promise<boolean> {
    return this.rows.delete(this.key(a, b));
  }

  async list(
    userId: string,
    state: FriendshipState,
  ): Promise<{ items: FriendView[]; total: number }> {
    const items = [...this.rows.values()]
      .filter(
        (row) => row.state === state && (row.userLowId === userId || row.userHighId === userId),
      )
      .map((row) => toView(row, userId));
    return { items, total: items.length };
  }

  async pending(
    userId: string,
    direction: 'incoming' | 'outgoing',
  ): Promise<{ items: FriendView[]; total: number }> {
    const items = [...this.rows.values()]
      .filter(
        (row) =>
          row.state === 'pending' &&
          (row.userLowId === userId || row.userHighId === userId) &&
          (direction === 'outgoing' ? row.requestedBy === userId : row.requestedBy !== userId),
      )
      .map((row) => toView(row, userId));
    return { items, total: items.length };
  }

  async countAccepted(userId: string): Promise<number> {
    return (await this.list(userId, 'accepted')).total;
  }

  async countOutgoingPending(userId: string): Promise<number> {
    return (await this.pending(userId, 'outgoing')).total;
  }

  async friendIds(userId: string): Promise<string[]> {
    return (await this.list(userId, 'accepted')).items.map((item) => item.userId);
  }

  async rowsFor(userId: string): Promise<FriendshipRow[]> {
    return [...this.rows.values()].filter(
      (row) => row.userLowId === userId || row.userHighId === userId,
    );
  }

  async eraseFor(userId: string): Promise<number> {
    const doomed = await this.rowsFor(userId);
    for (const row of doomed) this.rows.delete(`${row.userLowId}:${row.userHighId}`);
    return doomed.length;
  }
}

function toView(row: FriendshipRow, userId: string): FriendView {
  return {
    userId: row.userLowId === userId ? row.userHighId : row.userLowId,
    state: row.state,
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt,
    respondedAt: row.respondedAt,
  };
}

export class FakeBlockStore {
  readonly pairs = new Set<string>();
  readonly reports: UserReportRow[] = [];
  throwOnExists = false;

  block(blockerId: string, blockedId: string): void {
    this.pairs.add(`${blockerId}:${blockedId}`);
  }

  async existsBetween(a: string, b: string): Promise<boolean> {
    if (this.throwOnExists) throw new Error('user_blocks is unavailable');
    return this.pairs.has(`${a}:${b}`) || this.pairs.has(`${b}:${a}`);
  }

  async idsBlockedWith(userId: string): Promise<string[]> {
    const others: string[] = [];
    for (const pair of this.pairs) {
      const [left, right] = pair.split(':') as [string, string];
      if (left === userId) others.push(right);
      if (right === userId) others.push(left);
    }
    return [...new Set(others)];
  }

  async placedBy(blockerId: string, blockedId: string): Promise<boolean> {
    return this.pairs.has(`${blockerId}:${blockedId}`);
  }

  async listPlacedBy(blockerId: string): Promise<UserBlockRow[]> {
    return [...this.pairs]
      .filter((pair) => pair.startsWith(`${blockerId}:`))
      .map((pair) => ({
        blockerId,
        blockedId: pair.split(':')[1] as string,
        createdAt: new Date(),
      }));
  }

  async place(blockerId: string, blockedId: string): Promise<void> {
    this.block(blockerId, blockedId);
  }

  async remove(blockerId: string, blockedId: string): Promise<boolean> {
    return this.pairs.delete(`${blockerId}:${blockedId}`);
  }

  async report(input: {
    reporterId: string;
    reportedUserId: string;
    conversationId: string | null;
    reason: UserReportRow['reason'];
    note: string | null;
  }): Promise<UserReportRow> {
    const existing = this.reports.find(
      (row) =>
        row.reporterId === input.reporterId &&
        row.reportedUserId === input.reportedUserId &&
        row.conversationId === input.conversationId,
    );
    if (existing !== undefined) return existing;

    const row: UserReportRow = {
      id: `report-${this.reports.length + 1}`,
      ...input,
      state: 'open',
      createdAt: new Date(),
      resolvedAt: null,
    };
    this.reports.push(row);
    return row;
  }
}

export class FakeFollowStore {
  readonly rows: FollowRow[] = [];

  async follow(followerId: string, targetType: FollowRow['targetType'], targetId: string) {
    if (await this.exists(followerId, targetType, targetId)) return false;
    this.rows.push({ followerId, targetType, targetId, createdAt: new Date() });
    return true;
  }

  async unfollow(followerId: string, targetType: FollowRow['targetType'], targetId: string) {
    const index = this.rows.findIndex(
      (row) =>
        row.followerId === followerId && row.targetType === targetType && row.targetId === targetId,
    );
    if (index < 0) return false;
    this.rows.splice(index, 1);
    return true;
  }

  async exists(followerId: string, targetType: FollowRow['targetType'], targetId: string) {
    return this.rows.some(
      (row) =>
        row.followerId === followerId && row.targetType === targetType && row.targetId === targetId,
    );
  }

  async following(followerId: string, targetType: FollowRow['targetType']) {
    const items = this.rows.filter(
      (row) => row.followerId === followerId && row.targetType === targetType,
    );
    return { items, total: items.length };
  }

  async followers(targetType: FollowRow['targetType'], targetId: string) {
    const items = this.rows.filter(
      (row) => row.targetType === targetType && row.targetId === targetId,
    );
    return { items, total: items.length };
  }

  async countFollowing(followerId: string, targetType: FollowRow['targetType']) {
    return (await this.following(followerId, targetType)).total;
  }

  async countFollowers(targetType: FollowRow['targetType'], targetId: string) {
    return (await this.followers(targetType, targetId)).total;
  }

  async unfollowBetweenUsers(a: string, b: string): Promise<number> {
    const before = this.rows.length;
    for (const pair of [
      [a, b],
      [b, a],
    ] as const) {
      await this.unfollow(pair[0], 'user', pair[1]);
    }
    return before - this.rows.length;
  }

  async rowsFor(userId: string): Promise<FollowRow[]> {
    return this.rows.filter(
      (row) => row.followerId === userId || (row.targetType === 'user' && row.targetId === userId),
    );
  }

  async eraseFor(userId: string): Promise<number> {
    const doomed = await this.rowsFor(userId);
    for (const row of doomed) this.rows.splice(this.rows.indexOf(row), 1);
    return doomed.length;
  }
}

/*
 * ---------------------------------------------------------------------------
 * Conversations and messages
 * ---------------------------------------------------------------------------
 */

export function conversationRow(overrides: Partial<ConversationRow> = {}): ConversationRow {
  return {
    id: CONVERSATION,
    kind: 'direct',
    businessId: null,
    subjectType: null,
    subjectId: null,
    title: null,
    status: null,
    aiSummary: null,
    createdBy: ALICE,
    lastMessageAt: null,
    messageCount: 0,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

export function participantRow(
  overrides: Partial<ConversationParticipantRow> = {},
): ConversationParticipantRow {
  return {
    conversationId: CONVERSATION,
    userId: ALICE,
    role: 'member',
    lastReadAt: null,
    lastReadMessageId: null,
    archivedAt: null,
    mutedUntil: null,
    leftAt: null,
    joinedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

export class FakeConversationStore {
  readonly conversations = new Map<string, ConversationRow>();
  readonly participants: ConversationParticipantRow[] = [];
  createdWith: { conversation: unknown; people: unknown } | undefined;

  seed(conversation: ConversationRow, people: ConversationParticipantRow[]): void {
    this.conversations.set(conversation.id, conversation);
    this.participants.push(...people);
  }

  async create(input: Record<string, unknown>, people: unknown[]): Promise<ConversationRow> {
    const row = conversationRow({ ...(input as Partial<ConversationRow>), id: CONVERSATION });
    this.createdWith = { conversation: input, people };
    this.conversations.set(row.id, row);
    this.participants.push(
      ...(people as { userId: string; role: ConversationParticipantRow['role'] }[]).map((person) =>
        participantRow({ conversationId: row.id, ...person }),
      ),
    );
    return row;
  }

  async find(id: string): Promise<ConversationRow | null> {
    return this.conversations.get(id) ?? null;
  }

  /** P44's `BUSINESS_THREADS` lookup: the thread about one subject. */
  async findBySubject(subjectType: string, subjectId: string): Promise<ConversationRow | null> {
    for (const conversation of this.conversations.values()) {
      if (conversation.subjectType === subjectType && conversation.subjectId === subjectId) {
        return conversation;
      }
    }
    return null;
  }

  async participantOf(
    conversationId: string,
    userId: string,
  ): Promise<ConversationParticipantRow | null> {
    return (
      this.participants.find(
        (row) => row.conversationId === conversationId && row.userId === userId,
      ) ?? null
    );
  }

  async participantsOf(conversationId: string): Promise<ConversationParticipantRow[]> {
    return this.participants.filter((row) => row.conversationId === conversationId);
  }

  async activeParticipantsOf(conversationId: string): Promise<ConversationParticipantRow[]> {
    return (await this.participantsOf(conversationId)).filter((row) => row.leftAt === null);
  }

  async findDirectBetween(a: string, b: string): Promise<ConversationRow | null> {
    for (const conversation of this.conversations.values()) {
      if (conversation.kind !== 'direct') continue;
      const people = await this.participantsOf(conversation.id);
      const ids = new Set(people.map((row) => row.userId));
      if (ids.size === 2 && ids.has(a) && ids.has(b)) return conversation;
    }
    return null;
  }

  async recordMessage(conversationId: string, sentAt: Date): Promise<Date> {
    const row = this.conversations.get(conversationId);
    if (row === undefined) throw new Error('no such conversation');
    const next =
      row.lastMessageAt === null || sentAt > row.lastMessageAt ? sentAt : row.lastMessageAt;
    this.conversations.set(conversationId, {
      ...row,
      lastMessageAt: next,
      messageCount: row.messageCount + 1,
    });
    return next;
  }

  async setStatus(conversationId: string, status: ConversationRow['status']): Promise<void> {
    const row = this.conversations.get(conversationId);
    if (row !== undefined) this.conversations.set(conversationId, { ...row, status });
  }

  async markRead(
    conversationId: string,
    userId: string,
    readAt: Date,
    messageId: string | null,
  ): Promise<void> {
    const row = await this.participantOf(conversationId, userId);
    if (row === null) return;
    if (row.lastReadAt !== null && readAt < row.lastReadAt) return;
    row.lastReadAt = readAt;
    row.lastReadMessageId = messageId;
  }

  async setArchived(conversationId: string, userId: string, archived: boolean): Promise<void> {
    const row = await this.participantOf(conversationId, userId);
    if (row !== null) row.archivedAt = archived ? new Date() : null;
  }

  async setMuted(conversationId: string, userId: string, until: Date | null): Promise<void> {
    const row = await this.participantOf(conversationId, userId);
    if (row !== null) row.mutedUntil = until;
  }

  async setLeft(conversationId: string, userId: string): Promise<void> {
    const row = await this.participantOf(conversationId, userId);
    if (row !== null) row.leftAt = new Date();
  }

  async rejoin(conversationId: string, userId: string): Promise<void> {
    const row = await this.participantOf(conversationId, userId);
    if (row !== null) row.leftAt = null;
  }

  async addParticipants(
    conversationId: string,
    people: { userId: string; role: ConversationParticipantRow['role'] }[],
  ): Promise<void> {
    for (const person of people) {
      if ((await this.participantOf(conversationId, person.userId)) !== null) continue;
      this.participants.push(participantRow({ conversationId, ...person }));
    }
  }

  async countActiveParticipants(conversationId: string): Promise<number> {
    return (await this.activeParticipantsOf(conversationId)).length;
  }

  async hydrate(ids: readonly string[]): Promise<Map<string, ConversationRow>> {
    return new Map(
      ids
        .map((id) => this.conversations.get(id))
        .filter((row): row is ConversationRow => row !== undefined)
        .map((row) => [row.id, row]),
    );
  }

  async participantStates(
    ids: readonly string[],
    userId: string,
  ): Promise<Map<string, ConversationParticipantRow>> {
    const entries = await Promise.all(
      ids.map(async (id) => [id, await this.participantOf(id, userId)] as const),
    );
    return new Map(
      entries.filter((entry): entry is [string, ConversationParticipantRow] => entry[1] !== null),
    );
  }

  /** The batched `participantsOf`, which is what lets an inbox name people. */
  async participantsOfEach(
    ids: readonly string[],
  ): Promise<Map<string, ConversationParticipantRow[]>> {
    const byConversation = new Map<string, ConversationParticipantRow[]>();
    for (const id of ids) {
      const rows = this.participants.filter((row) => row.conversationId === id);
      if (rows.length > 0) byConversation.set(id, rows);
    }
    return byConversation;
  }

  async conversationIdsFor(userId: string): Promise<string[]> {
    return this.participants
      .filter((row) => row.userId === userId && row.leftAt === null)
      .map((row) => row.conversationId);
  }

  async inbox(filter: { businessId: string; status?: string; query?: string }) {
    const items = [...this.conversations.values()].filter(
      (row) =>
        row.kind === 'user_business' &&
        row.businessId === filter.businessId &&
        (filter.status === undefined || row.status === filter.status),
    );
    return { items, total: items.length };
  }

  async countBusinessThreadsSince(): Promise<number> {
    return 0;
  }

  async staleBefore(cutoff: Date, limit: number): Promise<ConversationRow[]> {
    return [...this.conversations.values()]
      .filter((row) => row.lastMessageAt !== null && row.lastMessageAt < cutoff)
      .slice(0, limit);
  }

  async delete(conversationId: string): Promise<void> {
    this.conversations.delete(conversationId);
  }

  /*
   * ------------------------------------------------------------------ AUTH-6
   */

  async orphanedFor(userId: string): Promise<string[]> {
    const ids: string[] = [];
    for (const conversation of this.conversations.values()) {
      if (conversation.createdBy !== userId) continue;
      const others = (await this.participantsOf(conversation.id)).filter(
        (row) => row.userId !== userId,
      );
      if (others.length === 0) ids.push(conversation.id);
    }
    return ids;
  }

  async eraseParticipationFor(userId: string): Promise<number> {
    const doomed = this.participants.filter((row) => row.userId === userId);
    for (const row of doomed) this.participants.splice(this.participants.indexOf(row), 1);
    return doomed.length;
  }

  async deleteMany(ids: readonly string[]): Promise<number> {
    let removed = 0;
    for (const id of ids) if (this.conversations.delete(id)) removed += 1;
    return removed;
  }
}

export class FakeMessageStore {
  readonly messages: StoredMessage[] = [];
  readonly timelines = new Map<string, TimelineEntry[]>();
  readonly droppedBuckets: string[] = [];
  private sequence = 0;
  timelineThrows = false;

  async append(input: {
    conversationId: string;
    senderId: string | null;
    kind: StoredMessage['kind'];
    body: string;
    attachmentIds: readonly string[];
    sentAt: Date;
    clientToken: string | null;
    payload?: StoredMessage['payload'] | undefined;
  }): Promise<StoredMessage> {
    this.sequence += 1;
    const stored: StoredMessage = {
      id: `message-${this.sequence}`,
      conversationId: input.conversationId,
      senderId: input.senderId,
      kind: input.kind,
      body: input.body,
      attachmentIds: input.attachmentIds,
      sentAt: input.sentAt,
      editedAt: null,
      deletedAt: null,
      payload: input.payload ?? null,
    };
    this.messages.push(stored);
    if (input.clientToken !== null) this.tokens.set(tokenKey(input), stored);
    return stored;
  }

  private readonly tokens = new Map<string, StoredMessage>();

  async findByClientToken(
    conversationId: string,
    clientToken: string,
  ): Promise<StoredMessage | null> {
    return this.tokens.get(`${conversationId}:${clientToken}`) ?? null;
  }

  async findOne(
    _conversationId: string,
    _bucket: string,
    _sentAt: Date,
    messageId: string,
  ): Promise<StoredMessage | null> {
    return this.messages.find((message) => message.id === messageId) ?? null;
  }

  async page(conversationId: string, limit: number): Promise<StoredMessage[]> {
    return this.messages
      .filter((message) => message.conversationId === conversationId)
      .toReversed()
      .slice(0, limit);
  }

  async countSince(conversationId: string, since: Date | null): Promise<number> {
    return this.messages.filter(
      (message) =>
        message.conversationId === conversationId && (since === null || message.sentAt > since),
    ).length;
  }

  async softDelete(): Promise<void> {}

  async timelinePosition(userId: string, conversationId: string): Promise<Date | null> {
    return (
      this.timelines.get(userId)?.find((entry) => entry.conversationId === conversationId)
        ?.lastMessageAt ?? null
    );
  }

  async bumpTimeline(update: {
    userId: string;
    conversationId: string;
    lastMessageAt: Date;
    kind: string;
    title: string | null;
    preview: string | null;
    lastSenderId: string | null;
    archived: boolean;
    muted: boolean;
  }): Promise<void> {
    if (this.timelineThrows) throw new Error('cassandra is unavailable');
    const entries = this.timelines.get(update.userId) ?? [];
    const without = entries.filter((entry) => entry.conversationId !== update.conversationId);
    without.unshift({ ...update });
    this.timelines.set(update.userId, without);
  }

  async timeline(userId: string, limit: number): Promise<TimelineEntry[]> {
    if (this.timelineThrows) throw new Error('cassandra is unavailable');
    return (this.timelines.get(userId) ?? []).slice(0, limit);
  }

  async setTimelineFlags(): Promise<void> {}

  async removeFromTimeline(userId: string, conversationId: string): Promise<void> {
    const entries = this.timelines.get(userId) ?? [];
    this.timelines.set(
      userId,
      entries.filter((entry) => entry.conversationId !== conversationId),
    );
  }

  async dropBucket(conversationId: string, bucket: string): Promise<void> {
    this.droppedBuckets.push(`${conversationId}:${bucket}`);
  }

  async sentBy(
    senderId: string,
  ): Promise<{ conversationId: string; bucket: string; sentAt: Date; messageId: string }[]> {
    return this.messages
      .filter((message) => message.senderId === senderId)
      .map((message) => ({
        conversationId: message.conversationId,
        bucket: message.sentAt.toISOString().slice(0, 7),
        sentAt: message.sentAt,
        messageId: message.id,
      }));
  }

  async eraseMessagesFrom(senderId: string): Promise<number> {
    const doomed = this.messages.filter((message) => message.senderId === senderId);
    for (const message of doomed) this.messages.splice(this.messages.indexOf(message), 1);
    return doomed.length;
  }

  async eraseTimelineFor(userId: string): Promise<void> {
    this.timelines.delete(userId);
  }
}

function tokenKey(input: { conversationId: string; clientToken: string | null }): string {
  return `${input.conversationId}:${input.clientToken ?? ''}`;
}

/*
 * ---------------------------------------------------------------------------
 * Ports
 * ---------------------------------------------------------------------------
 */

export class FakeMessagingPolicy {
  allow = true;
  seen: { ownerId: string; senderId: string; isFriend: boolean }[] = [];

  async canReceiveDirectMessage(
    ownerId: string,
    senderId: string,
    context: { isFriend: boolean },
  ): Promise<boolean> {
    this.seen.push({ ownerId, senderId, isFriend: context.isFriend });
    return this.allow;
  }
}

export class FakeMediaLookup {
  owned: string[] = [];
  async countFor(): Promise<number> {
    return 0;
  }
  async profileMediaIds(): Promise<string[]> {
    return [];
  }
  async mediaIdsFor(): Promise<string[]> {
    return this.owned;
  }
}

export class FakeChatBroadcaster {
  created: { conversationId: string; messageId: string }[] = [];
  updated: string[] = [];
  receipts: unknown[] = [];
  typings: unknown[] = [];

  async messageCreated(conversationId: string, message: { id: string }): Promise<void> {
    this.created.push({ conversationId, messageId: message.id });
  }
  async messageUpdated(_conversationId: string, message: { id: string }): Promise<void> {
    this.updated.push(message.id);
  }
  async readReceipt(receipt: unknown): Promise<void> {
    this.receipts.push(receipt);
  }
  async typing(event: unknown): Promise<void> {
    this.typings.push(event);
  }
}

export class FakeSocialEvents {
  published: { name: string; payload: unknown }[] = [];

  async blocked(actorId: string, otherId: string, active: boolean): Promise<void> {
    this.published.push({ name: 'social.blocked', payload: { actorId, otherId, active } });
  }
  async messageSent(input: unknown): Promise<void> {
    this.published.push({ name: 'message.sent', payload: input });
  }
  async conversationUpdated(input: unknown): Promise<void> {
    this.published.push({ name: 'conversation.updated', payload: input });
  }
}

export class FakeNotifications {
  triggered: { templateKey: string; recipients: unknown[] }[] = [];
  async trigger(input: { templateKey: string; recipients: unknown[] }): Promise<{
    notificationId: string;
    enqueued: number;
  }> {
    this.triggered.push(input);
    return { notificationId: 'n1', enqueued: input.recipients.length };
  }
}

/**
 * A limiter that records what it was asked and answers what a test told it to.
 *
 * Deliberately not the real one with a fake Redis: the interesting assertions
 * about `SpamLimiterService` are in its own test, and the services above only
 * need to know *that* it refused and what they did next.
 */
export class FakeSpamLimiter {
  decisions: Record<string, LimitDecision> = {};
  consumed: string[] = [];
  released: string[] = [];
  businessThreadsToday: number | null = 0;

  private answer(name: string): LimitDecision {
    this.consumed.push(name);
    return this.decisions[name] ?? { allowed: true };
  }

  async consumeNewConversation(): Promise<LimitDecision> {
    return this.answer('new_conversation');
  }
  async consumeMessage(): Promise<LimitDecision> {
    return this.answer('message_rate');
  }
  async consumeDailyDm(): Promise<LimitDecision> {
    return this.answer('daily_dm');
  }
  async countBusinessThreadsToday(): Promise<number | null> {
    return this.businessThreadsToday;
  }
  async release(_userId: string, which: string): Promise<void> {
    this.released.push(which);
  }
}

/** A Redis counter a test drives, including the failures that matter. */
export class FakeRedisCounter {
  readonly values = new Map<string, number>();
  readonly ttls = new Map<string, number>();
  throws = false;

  async incr(key: string): Promise<number> {
    if (this.throws) throw new Error('redis is unavailable');
    const next = (this.values.get(key) ?? 0) + 1;
    this.values.set(key, next);
    return next;
  }
  async decr(key: string): Promise<number> {
    if (this.throws) throw new Error('redis is unavailable');
    const next = (this.values.get(key) ?? 0) - 1;
    this.values.set(key, next);
    return next;
  }
  async expire(key: string, seconds: number): Promise<number> {
    this.ttls.set(key, seconds);
    return 1;
  }
  async pttl(key: string): Promise<number> {
    return (this.ttls.get(key) ?? 0) * 1000;
  }
  async get(key: string): Promise<string | null> {
    const value = this.values.get(key);
    return value === undefined ? null : String(value);
  }
  async sadd(): Promise<number> {
    return 1;
  }
  async spop(): Promise<string[]> {
    return [];
  }
  async scard(): Promise<number> {
    return 0;
  }
}

/**
 * P71 · `SOC-2`. Review Before You Send answering a fixed outcome, recording
 * what it was asked — for the send path's ordering tests. The real service,
 * over a mocked model, is `message-review.test.ts`.
 */
export class FakeMessageReview {
  outcome: 'allow' | 'warn' | 'require_edit' | 'block' = 'allow';
  readonly asked: { text: string; senderId: string; surface: string }[] = [];

  async review(input: { text: string; senderId: string; surface: string }) {
    this.asked.push({ text: input.text, senderId: input.senderId, surface: input.surface });
    return { outcome: this.outcome, skipped: null, score: null };
  }
}

/** P71. The chat extras resolver: a fixed answer per extra type, or a throw. */
export class FakeChatExtras {
  readonly resolved: unknown[] = [];
  failWith: Error | null = null;

  async resolve(_conversationId: string, extra: { type: string; text?: string }) {
    this.resolved.push(extra);
    if (this.failWith !== null) throw this.failWith;
    if (extra.type === 'question') {
      const text = extra.text ?? 'Catalogue question?';
      return {
        kind: 'question' as const,
        payload: {
          type: 'question' as const,
          source: extra.text === undefined ? ('catalog' as const) : ('custom' as const),
          key: extra.text === undefined ? 'q1' : null,
          text,
        },
        reviewText: extra.text ?? null,
        body: text,
      };
    }
    return {
      kind: 'voice' as const,
      payload: { type: 'voice' as const, mediaId: '99999999-0000-4000-8000-000000000001' },
      reviewText: null,
      body: '',
    };
  }
}
