/**
 * Conversations — opening them, listing them, and the four things a
 * participant may do to their own copy (`SOC-1`, feature map §19 row 3).
 *
 * ## Who may open one, per kind
 *
 * | Kind | The rule |
 * | --- | --- |
 * | `direct` | the recipient's `dmControl` allows it, and neither has blocked the other. Opening twice returns the existing thread. |
 * | `group` | every invitee passes the same block check; the opener is its `owner`; `messaging.group_participants_max` bounds it |
 * | `member_organizer` | opened like a group; P42 will supply who the organizers are |
 * | `user_business` | `FollowTargetRegistry`-style existence is not enough — the business's team is resolved by `BusinessInboxService`, which owns that half |
 * | `match`, `event` | refused. Catalogued for P67 and P50, and a chat created here would have none of their rules attached to it — a dating chat with no first-move timer is a way around `DATE-4`, not a head start on it. |
 *
 * ## `dmControl` is not this module's to decide
 *
 * `PROF-5` stores the setting on the profile and `MESSAGING_POLICY` decides it,
 * because of the four values only `friends` is a question this module can
 * answer. It supplies that one fact and asks; the port's header sets out the
 * split.
 *
 * ## The inbox is two stores, and that is PDD §5.1's split
 *
 * The **ordering** comes from Cassandra (`conversation_timeline`, one partition
 * read) and the **rows** from PostgreSQL. A conversation whose participant row
 * says the person has left is dropped after hydration rather than before,
 * because the timeline is a cache of an ordering and PostgreSQL is the truth
 * about membership.
 *
 * If the timeline is unavailable the inbox falls back to the relational query
 * (`conversationIdsFor` + `ORDER BY last_message_at`). That is slower and
 * correct, which is the right trade for a read: a person whose inbox will not
 * open cannot use the product at all.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  BUSINESS_CONVERSATION_KIND,
  type BusinessThreadStatus,
  type CreatableConversationKind,
} from '@jeiger/contracts';

import {
  MESSAGING_POLICY,
  type MessagingPolicy,
} from '../../profile/privacy/messaging-policy.port.js';
import { BlockStore } from '../blocks/block.store.js';
import { FriendStore } from '../friends/friend.store.js';
import type { SocialContext } from '../friends/friend.service.js';
import { BusinessInboxService } from '../inbox/business-inbox.service.js';
import { SocialEvents } from '../social.events.js';
import { ConversationStore, type NewParticipant } from './conversation.store.js';
import { MessageStore } from './message.store.js';
import { MessagingRulesService } from './messaging-rules.service.js';
import { SpamLimiterService } from './spam-limiter.service.js';
import type { ConversationParticipantRow } from '../entities/conversation-participant.entity.js';
import type { ConversationRow } from '../entities/conversation.entity.js';

export class ConversationRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'forbidden' | 'too_many_participants' | 'rate_limited',
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ConversationRejectedError';
  }
}

/** One line of somebody's inbox, hydrated. */
export interface ConversationView {
  readonly conversation: ConversationRow;
  readonly participants: readonly ConversationParticipantRow[];
  readonly self: ConversationParticipantRow;
  readonly unreadCount: number;
}

export interface OpenConversationInput {
  readonly kind: CreatableConversationKind;
  readonly participantIds: readonly string[];
  readonly businessId?: string | undefined;
  readonly title?: string | undefined;
  /**
   * Where a `user_business` thread starts, when §24's anti-spam heuristic has
   * already decided. Absent means `new`, which is where a legitimate enquiry
   * belongs; the caller resolves it through `BusinessInboxService.initialStatus`
   * because that needs the first message's body, which this method does not see.
   */
  readonly status?: BusinessThreadStatus | undefined;
}

/** How many unread messages are counted before a client is told "lots". */
const UNREAD_COUNT_CEILING = 100;

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ConversationStore,
    private readonly messages: MessageStore,
    private readonly blocks: BlockStore,
    private readonly friends: FriendStore,
    private readonly rules: MessagingRulesService,
    private readonly limiter: SpamLimiterService,
    private readonly events: SocialEvents,
    /*
     * The one reverse dependency in the module, and it is not a cycle:
     * `BusinessInboxService` reads `ConversationStore` and never this service.
     * It is injected here because a `user_business` thread's participants are
     * `permission.inbox.manage` at the business's scope and its opening status
     * is §24's anti-spam heuristic — two questions this service has no business
     * answering, and that a controller resolving them for it would put the
     * `INB-1` rules in the HTTP layer.
     */
    private readonly businessInbox: BusinessInboxService,
    @Inject(MESSAGING_POLICY) private readonly policy: MessagingPolicy,
  ) {}

  /**
   * Open a conversation, or return the direct one that already exists.
   *
   * The rate limiter is consumed **before** the write and released if the write
   * then throws — the `EntitlementInterceptor` argument: a check that runs
   * before a handler has charged somebody for a request that failed.
   */
  async open(
    openerId: string,
    input: OpenConversationInput,
    context: SocialContext,
  ): Promise<ConversationRow> {
    const others = [...new Set(input.participantIds)].filter((id) => id !== openerId);
    if (others.length === 0) {
      throw new ConversationRejectedError('forbidden', 'A conversation needs somebody else in it.');
    }

    // A direct conversation that already exists is not a new conversation, so
    // it costs no allowance and is returned as it is.
    if (input.kind === 'direct') {
      if (others.length !== 1) {
        throw new ConversationRejectedError(
          'too_many_participants',
          'A direct conversation is between two people.',
        );
      }
      const existing = await this.store.findDirectBetween(openerId, others[0] as string);
      if (existing !== null) return existing;
    }

    await this.assertMayOpen(openerId, input.kind, others, context);

    const rate = await this.rules.newConversationRate(context.config);
    const decision = await this.limiter.consumeNewConversation(openerId, rate);
    if (!decision.allowed) {
      throw new ConversationRejectedError(
        'rate_limited',
        'You have opened too many conversations. Try again shortly.',
        decision.retryAfterMs,
      );
    }

    try {
      const conversation = await this.dataSource.transaction(async (manager) => {
        // Re-checked inside the transaction: two clients pressing "message" at
        // the same instant both missed the first check.
        if (input.kind === 'direct') {
          const raced = await this.store.findDirectBetween(openerId, others[0] as string, manager);
          if (raced !== null) return raced;
        }

        const isBusinessThread = input.kind === BUSINESS_CONVERSATION_KIND;
        const businessId = isBusinessThread ? (input.businessId ?? null) : null;

        return this.store.create(
          {
            kind: input.kind,
            businessId,
            subjectType: null,
            subjectId: null,
            title: input.title ?? null,
            status: isBusinessThread ? (input.status ?? 'new') : null,
            createdBy: openerId,
          },
          isBusinessThread && businessId !== null
            ? await this.businessInbox.participantsFor(businessId, openerId)
            : [
                { userId: openerId, role: input.kind === 'group' ? 'owner' : 'member' },
                ...others.map((userId): NewParticipant => ({ userId, role: 'member' })),
              ],
          manager,
        );
      });

      await this.events.conversationUpdated({
        conversationId: conversation.id,
        change: 'created',
        actorId: openerId,
        kind: conversation.kind,
        businessId: conversation.businessId,
        status: conversation.status,
      });

      return conversation;
    } catch (error) {
      await this.limiter.release(openerId, 'new_conversation', new Date());
      throw error;
    }
  }

  /**
   * Whether this account may open this kind of conversation with these people.
   *
   * Blocks are checked for every invitee, in both directions, and the refusal is
   * the same 404 as an id that was never real.
   */
  private async assertMayOpen(
    openerId: string,
    kind: CreatableConversationKind,
    others: readonly string[],
    context: SocialContext,
  ): Promise<void> {
    if (kind === 'group' || kind === 'member_organizer') {
      const max = await this.rules.groupParticipantsMax(context.config);
      if (others.length + 1 > max) {
        throw new ConversationRejectedError(
          'too_many_participants',
          `A group conversation holds at most ${max} people.`,
        );
      }
    }

    const blocked = await Promise.all(
      others.map(async (id) => this.blocks.existsBetween(openerId, id)),
    );
    if (blocked.some(Boolean)) {
      throw new ConversationRejectedError('not_found', 'No such account.');
    }

    /*
     * `dmControl` applies to a *direct* conversation and to nothing else, which
     * is what `PROF-5` describes: a setting about who may start a conversation
     * with you. A group somebody adds you to is governed by who may add you,
     * which is P42's rule for `member_organizer` and the opener's own group for
     * `group` — and a business thread is one *you* opened.
     */
    if (kind === 'direct') {
      const recipientId = others[0] as string;
      const isFriend = await this.friends.areFriends(openerId, recipientId);
      const allowed = await this.policy.canReceiveDirectMessage(recipientId, openerId, {
        isFriend,
      });
      if (!allowed) {
        throw new ConversationRejectedError(
          'forbidden',
          'This account is not accepting messages from you.',
        );
      }
    }
  }

  /**
   * A conversation this account is in, or a 404.
   *
   * There is no 403 on this path. "You are not in it" and "it does not exist"
   * are the same answer, because the second is what a person who was removed
   * from a group should see and the first would confirm the group exists.
   */
  async requireParticipant(
    conversationId: string,
    userId: string,
  ): Promise<{ conversation: ConversationRow; self: ConversationParticipantRow }> {
    const [conversation, self] = await Promise.all([
      this.store.find(conversationId),
      this.store.participantOf(conversationId, userId),
    ]);
    if (conversation === null || self === null) {
      throw new ConversationRejectedError('not_found', 'No such conversation.');
    }
    return { conversation, self };
  }

  async view(conversationId: string, userId: string): Promise<ConversationView> {
    const { conversation, self } = await this.requireParticipant(conversationId, userId);
    const participants = await this.store.participantsOf(conversationId);
    const unreadCount = await this.unreadFor(conversation, self);
    return { conversation, participants, self, unreadCount };
  }

  /**
   * A page of somebody's inbox, newest activity first.
   *
   * Cassandra for the order, PostgreSQL for the rows, and the participant row
   * decides what is shown. Conversations the person has left are dropped after
   * hydration — see the header.
   *
   * Participants are included, in one batched query. They were not, and the
   * consequence was not subtle: `ConversationSchema` declares the field, every
   * client reads it, and it was always `[]` — so an inbox could not name a
   * single person in it.
   */
  async inbox(
    userId: string,
    page: { limit: number; before?: Date | undefined },
    options: { includeArchived: boolean },
  ): Promise<ConversationView[]> {
    const ids = await this.orderedConversationIds(userId, page);
    if (ids.length === 0) return [];

    const [rows, states, participants] = await Promise.all([
      this.store.hydrate(ids),
      this.store.participantStates(ids, userId),
      /*
       * Everyone in each thread, in one query.
       *
       * This used to be `participants: []` on every row — the field was on the
       * wire and always empty, so a client could not name anybody in its own
       * inbox and fell back to "Someone" for every conversation. One batched
       * `IN (…)` is the same shape `participantStates` above already uses, so
       * it costs one query for the page rather than one per row.
       */
      this.store.participantsOfEach(ids),
    ]);

    const views: ConversationView[] = [];
    for (const id of ids) {
      const conversation = rows.get(id);
      const self = states.get(id);
      if (conversation === undefined || self === undefined) continue;
      if (self.leftAt !== null) continue;
      if (!options.includeArchived && self.archivedAt !== null) continue;

      /*
       * One bounded Cassandra count per row of a page of at most `limit`, and
       * sequential on purpose: issuing them together would fan a page of fifty
       * into fifty concurrent partition reads, and `unreadFor` short-circuits
       * on a cheap comparison for the overwhelming majority of them.
       */
      // eslint-disable-next-line no-await-in-loop
      const unreadCount = await this.unreadFor(conversation, self);
      views.push({
        conversation,
        participants: participants.get(id) ?? [],
        self,
        unreadCount,
      });
    }
    return views;
  }

  /**
   * The ordering, from Cassandra, with the relational fallback behind it.
   *
   * The fallback is not a nicety: the timeline is a derived view, and a person
   * whose inbox will not open because a Cassandra node is down cannot use the
   * product. It is slower — a join and a sort — and it is correct.
   */
  private async orderedConversationIds(
    userId: string,
    page: { limit: number; before?: Date | undefined },
  ): Promise<string[]> {
    try {
      const entries = await this.messages.timeline(userId, page.limit, page.before);
      if (entries.length > 0 || page.before !== undefined) {
        return entries.map((entry) => entry.conversationId);
      }
      // An empty first page may mean an empty inbox *or* a timeline that has
      // never been written — a conversation opened but not yet spoken in. Fall
      // through to PostgreSQL, which knows the difference.
    } catch (error) {
      this.logger.warn(
        `conversation_timeline is unavailable for ${userId}; falling back to PostgreSQL: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    const ids = await this.store.conversationIdsFor(userId);
    if (ids.length === 0) return [];

    const rows = await this.store.hydrate(ids);
    return [...rows.values()]
      .toSorted(
        (left, right) =>
          (right.lastMessageAt ?? right.createdAt).getTime() -
          (left.lastMessageAt ?? left.createdAt).getTime(),
      )
      .slice(0, page.limit)
      .map((row) => row.id);
  }

  /**
   * How many messages arrived after this person's read cursor.
   *
   * Short-circuits on the cheap comparison first: a cursor at or after the
   * conversation's last message means zero, and that is the overwhelming
   * majority of the rows on an inbox page — so a page of fifty costs a handful
   * of Cassandra counts rather than fifty.
   */
  private async unreadFor(
    conversation: ConversationRow,
    self: ConversationParticipantRow,
  ): Promise<number> {
    if (conversation.lastMessageAt === null) return 0;
    if (self.lastReadAt !== null && self.lastReadAt >= conversation.lastMessageAt) return 0;

    try {
      return await this.messages.countSince(
        conversation.id,
        self.lastReadAt,
        conversation.lastMessageAt,
        UNREAD_COUNT_CEILING,
      );
    } catch (error) {
      // A badge is not worth failing an inbox for. "At least one" is the honest
      // degraded answer — the conversation *has* moved since this person read
      // it, which the comparison above already established.
      this.logger.warn(
        `Could not count unread messages in ${conversation.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return 1;
    }
  }

  /*
   * ---------------------------------------------- per-participant operations
   */

  /** `SOC-1` read state. Idempotent, and the cursor only ever moves forward. */
  async markRead(
    conversationId: string,
    userId: string,
    readAt: Date,
    messageId: string | null,
  ): Promise<void> {
    await this.requireParticipant(conversationId, userId);
    await this.store.markRead(conversationId, userId, readAt, messageId);
  }

  async setArchived(conversationId: string, userId: string, archived: boolean): Promise<void> {
    await this.requireParticipant(conversationId, userId);
    await this.store.setArchived(conversationId, userId, archived);
    await this.mirrorTimelineFlags(conversationId, userId, { archived });
  }

  async setMuted(conversationId: string, userId: string, until: Date | null): Promise<void> {
    await this.requireParticipant(conversationId, userId);
    await this.store.setMuted(conversationId, userId, until);
    await this.mirrorTimelineFlags(conversationId, userId, { muted: until !== null });
  }

  /**
   * Leave a conversation.
   *
   * The participant row stays with `left_at` set — the messages this person
   * sent are still in the thread and a reader has to be able to resolve the
   * sender — and the conversation leaves their inbox. A `direct` conversation
   * cannot be left, because leaving it would put the other person in a thread
   * that can never be answered; archiving is what that button is for.
   */
  async leave(conversationId: string, userId: string): Promise<void> {
    const { conversation, self } = await this.requireParticipant(conversationId, userId);
    if (conversation.kind === 'direct') {
      throw new ConversationRejectedError(
        'forbidden',
        'A direct conversation is archived rather than left.',
      );
    }
    if (self.leftAt !== null) return;

    await this.store.setLeft(conversationId, userId);
    await this.removeFromTimeline(conversationId, userId);
    await this.events.conversationUpdated({
      conversationId,
      change: 'participant_left',
      actorId: userId,
      kind: conversation.kind,
      businessId: conversation.businessId,
      status: conversation.status,
    });
  }

  /**
   * Add people to a group.
   *
   * Only the `owner` may, which is what the role column is for; a `direct`
   * conversation cannot grow into a group, because the other person agreed to
   * talk to one account and not to an audience.
   */
  async addParticipants(
    conversationId: string,
    actorId: string,
    userIds: readonly string[],
    context: SocialContext,
  ): Promise<void> {
    const { conversation, self } = await this.requireParticipant(conversationId, actorId);
    if (conversation.kind === 'direct') {
      throw new ConversationRejectedError(
        'forbidden',
        'A direct conversation cannot become a group.',
      );
    }
    if (self.role !== 'owner') {
      throw new ConversationRejectedError('forbidden', 'Only the owner may add people.');
    }

    const additions = [...new Set(userIds)];
    const blocked = await Promise.all(
      additions.map(async (id) => this.blocks.existsBetween(actorId, id)),
    );
    if (blocked.some(Boolean)) {
      throw new ConversationRejectedError('not_found', 'No such account.');
    }

    const max = await this.rules.groupParticipantsMax(context.config);
    await this.dataSource.transaction(async (manager) => {
      const current = await this.store.countActiveParticipants(conversationId, manager);
      if (current + additions.length > max) {
        throw new ConversationRejectedError(
          'too_many_participants',
          `A group conversation holds at most ${max} people.`,
        );
      }
      await this.store.addParticipants(
        conversationId,
        additions.map((userId): NewParticipant => ({ userId, role: 'member' })),
        manager,
      );
    });

    await this.events.conversationUpdated({
      conversationId,
      change: 'participant_added',
      actorId,
      kind: conversation.kind,
      businessId: conversation.businessId,
      status: conversation.status,
    });
  }

  /** Everyone still in a thread. What a message is delivered to and a room holds. */
  activeParticipants(conversationId: string): Promise<ConversationParticipantRow[]> {
    return this.store.activeParticipantsOf(conversationId);
  }

  /**
   * Mirror an archive or mute onto the Cassandra timeline row.
   *
   * Best-effort and never thrown: the truth is the PostgreSQL row, which has
   * already been written, and a timeline flag that did not follow costs one
   * mislabelled line in an inbox until the next message rewrites it. Failing
   * the request would mean a mute that reports failure after taking effect.
   */
  private async mirrorTimelineFlags(
    conversationId: string,
    userId: string,
    flags: { archived?: boolean; muted?: boolean },
  ): Promise<void> {
    try {
      await this.messages.setTimelineFlags(userId, conversationId, flags);
    } catch (error) {
      this.logger.warn(
        `Could not mirror timeline flags for ${userId}/${conversationId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  private async removeFromTimeline(conversationId: string, userId: string): Promise<void> {
    try {
      await this.messages.removeFromTimeline(userId, conversationId);
    } catch (error) {
      this.logger.warn(
        `Could not remove ${conversationId} from ${userId}'s timeline: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
