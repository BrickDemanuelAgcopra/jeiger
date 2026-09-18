/**
 * Sending, reading and deleting messages (`SOC-1`, `INB-1`).
 *
 * ## The order of the checks, and why it is that order
 *
 * 1. **Membership.** `requireParticipant`, which 404s rather than 403s.
 * 2. **Left.** Somebody who left a group may not keep writing to it.
 * 3. **Restriction.** `TS-2`'s "restrict messaging", asked through the
 *    `RESTRICTIONS` port (P25). It is *not* a `FeatureKey` and must never
 *    become one — feature keys are what a plan sells, and a restriction that
 *    read as "upgrade to message" would be an enforcement decision wearing an
 *    upsell. It comes before the block check because it is one indexed lookup
 *    against the sender alone, and before everything below because a restricted
 *    account must not consume an allowance to be refused.
 * 4. **Block.** In both directions, for every other participant. A block placed
 *    after a conversation existed silences it, which is what §19 means by
 *    "hides both directions everywhere".
 * 5. **Shape.** `messaging.max_message_length` and
 *    `messaging.max_attachments_per_message`, and every attachment must be a
 *    media item that hangs off *this conversation* — checked against
 *    `MEDIA_LOOKUP`, so a client cannot attach somebody else's photo by id.
 * 6. **Dedupe.** A `clientToken` that has already produced a message returns
 *    that message. This comes after the cheap refusals and before anything that
 *    consumes an allowance, so a retry costs nothing.
 * 6b. **Review Before You Send** (P71 · `SOC-2`). The sender's own words — a
 *    body, or a custom Question Game question — go to `MessageReviewService`
 *    *before* anything is consumed or written ("runs before persist"): `warn`
 *    refuses unless the sender acknowledged it, `require_edit` and `block`
 *    refuse. A refused message costs no allowance and leaves no row.
 * 7. **Allowance.** The message-rate bucket always; the free daily DM cap only
 *    for an account without `dm.unlimited`.
 * 8. **Write.**
 *
 * Steps 7 and 8 are the pair that has to be undone together: the limiter is
 * consumed before the write and released if the write throws — the
 * `EntitlementInterceptor` argument, which is that a request that failed must
 * not have charged anybody.
 *
 * ## `dm.unlimited` gates nothing — it lifts a cap
 *
 * There is no `@Requires('dm.unlimited')` anywhere, and that is deliberate:
 * feature map §29 sells *unlimited* DMs, so gating the route on the key would
 * refuse every free account's first message. The pipeline is still consulted —
 * `EntitlementResolver.can(..., { consume: false })`, the full PDD §6 six steps
 * — and its answer decides whether `messaging.free_dm_daily_limit` applies. A
 * refusal for *any* of the six reasons (a flag, a region, a plan) means the cap
 * applies, which is the correct reading in every case: none of them is a reason
 * to grant an unlimited allowance.
 *
 * ## What is written, and in what order
 *
 * Cassandra first (the message is the record), then the PostgreSQL bump in a
 * transaction, then the per-participant timeline rows, then the notification,
 * the domain event and the socket broadcast. Everything after the Cassandra
 * write is best-effort and logged: the message exists and is readable in the
 * thread, so a lost inbox bump costs a stale ordering until the next message
 * and a lost broadcast costs a client one poll.
 *
 * ## Notifications
 *
 * A message into a **business inbox** fires `business.message`, which P09
 * catalogued for `INB-1` and left as a placeholder — so the trigger is
 * recorded, refused for want of copy, and answerable in `notification_log`.
 * A consumer DM fires **nothing**, because feature map §32's six trigger
 * families contain no template for one and inventing copy for an uncatalogued
 * key is exactly what CLAUDE.md forbids. PRD §12 records the question; the
 * `/ws/notifications` push and the unread count carry the feature meanwhile.
 * The one exception since P67 is a **match** chat, whose `dating.message`
 * template §32 does catalogue (`notifyMatch`).
 *
 * ## A kind another module governs (P67)
 *
 * `GATED_CONVERSATION_KINDS` (`match`) are asked about on every send through
 * `ConversationRulesRegistry`, which fails closed; the refusal is `locked`
 * with the owner's reason. See the registry's header.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  BUSINESS_CONVERSATION_KIND,
  reviewRefusalMessage,
  type BusinessThreadStatus,
  type FlagContext,
  type MatchChatLockReason,
  type Message,
  type MessageKind,
  type MessagePayload,
  type ReviewOutcome,
  type SendMessageExtra,
} from '@jeiger/contracts';

import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { BlockStore } from '../blocks/block.store.js';
import { CHAT_BROADCASTER, type ChatBroadcaster } from '../gateways/chat-broadcaster.port.js';
import type { SocialContext } from '../friends/friend.service.js';
import { SocialEvents } from '../social.events.js';
import { RESTRICTIONS, type RestrictionsPort } from '../../trust/enforcement/restriction.port.js';
import { ConversationRulesRegistry } from './conversation-rules.registry.js';
import { ChatExtrasService, type ResolvedExtra } from './extras/chat-extras.service.js';
import { MessageReviewService } from './review/message-review.service.js';
import { ConversationService } from './conversation.service.js';
import { ConversationStore } from './conversation.store.js';
import { MessageStore, type StoredMessage } from './message.store.js';
import { MessagingRulesService } from './messaging-rules.service.js';
import { SpamLimiterService } from './spam-limiter.service.js';
import type { ConversationParticipantRow } from '../entities/conversation-participant.entity.js';
import type { ConversationRow } from '../entities/conversation.entity.js';

export class MessageRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'forbidden'
      | 'too_long'
      | 'too_many_attachments'
      | 'bad_attachment'
      | 'rate_limited'
      | 'restricted'
      | 'locked'
      | 'empty'
      | 'review',
    message: string,
    readonly retryAfterMs?: number,
    /** `locked` only: the owning module's closed reason, or `null` when it could not answer. */
    readonly lock?: MatchChatLockReason | null,
    /** `review` only: which of the three refusals Review Before You Send made. */
    readonly review?: Exclude<ReviewOutcome, 'allow'>,
  ) {
    super(message);
    this.name = 'MessageRejectedError';
  }
}

/** The sentence a locked chat answers with, per reason (P67 · `DATE-4`). */
export function lockedMessage(reason: MatchChatLockReason | null): string {
  switch (reason) {
    case 'first_move':
      return 'Your match makes the first move. You can reply once they have written.';
    case 'expired':
      return 'This match has expired.';
    case 'unmatched':
      return 'This conversation is no longer available.';
    case 'mode_off':
      return 'Turn Date Mode on to write to your matches.';
    case null:
      return 'This conversation cannot take messages right now.';
  }
}

export interface SendMessageCommand {
  readonly body?: string | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
  readonly clientToken?: string | undefined;
  /** P71: a GIF, a voice note or a Question Game question. */
  readonly extra?: SendMessageExtra | undefined;
  /** P71: the sender saw a `review_warn` and sends anyway. */
  readonly reviewAcknowledged?: boolean | undefined;
}

/** The request facts a send is asked with. */
export type SendContext = SocialContext & {
  readonly entitlement: EntitlementContext;
  readonly flags: FlagContext;
  readonly locale?: string | undefined;
};

@Injectable()
export class MessageService {
  private readonly logger = new Logger(MessageService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly conversations: ConversationService,
    private readonly conversationStore: ConversationStore,
    private readonly store: MessageStore,
    private readonly blocks: BlockStore,
    private readonly rules: MessagingRulesService,
    private readonly limiter: SpamLimiterService,
    private readonly entitlements: EntitlementResolver,
    private readonly notifications: NotificationsService,
    private readonly events: SocialEvents,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    @Inject(RESTRICTIONS) private readonly restrictions: RestrictionsPort,
    @Inject(CHAT_BROADCASTER) private readonly broadcaster: ChatBroadcaster,
    private readonly gates: ConversationRulesRegistry,
    private readonly extras: ChatExtrasService,
    private readonly review: MessageReviewService,
  ) {}

  async send(
    conversationId: string,
    senderId: string,
    command: SendMessageCommand,
    context: SendContext,
  ): Promise<Message> {
    const { conversation, self } = await this.conversations.requireParticipant(
      conversationId,
      senderId,
    );
    if (self.leftAt !== null) {
      throw new MessageRejectedError('forbidden', 'You have left this conversation.');
    }

    /*
     * Step 3 — `TS-2`. The port fails *closed*: an unreachable trust database
     * answers "restricted", so a store outage stops messaging rather than
     * silently lifting an enforcement decision. See `restriction.port.ts`.
     */
    if (await this.restrictions.isRestricted(senderId, 'messaging')) {
      throw new MessageRejectedError(
        'restricted',
        'Messaging is unavailable on this account. See your account status for why.',
      );
    }

    const participants = await this.conversations.activeParticipants(conversationId);
    const others = participants.map((row) => row.userId).filter((id) => id !== senderId);
    await this.assertNotBlocked(senderId, others);

    /*
     * Step 4b — P67 · `DATE-4`. A kind another module governs (`match`) is
     * asked about on every send: the first-move rule, the timer, Date Mode
     * and the match's status are that module's columns. The registry fails
     * closed — nobody registered, or a throw, is `locked` with no reason —
     * and it comes before the shape and the allowances so a locked chat
     * consumes nothing.
     */
    const gate = await this.gates.maySend(conversation, senderId);
    if (!gate.allowed) {
      throw new MessageRejectedError('locked', lockedMessage(gate.reason), undefined, gate.reason);
    }

    /*
     * Step 4c — P71 · `SOC-2`. An extra resolves to a kind and a payload the
     * server built; its flag is asked inside. It carries no attachments (the
     * schema refuses both at once), and a question's wording becomes the body.
     */
    const extra: ResolvedExtra | null =
      command.extra === undefined
        ? null
        : await this.extras.resolve(conversationId, command.extra, context);
    const body = extra?.body ?? command.body?.trim() ?? '';
    const attachmentIds = extra === null ? [...new Set(command.attachmentIds ?? [])] : [];
    if (extra === null && body.length === 0 && attachmentIds.length === 0) {
      throw new MessageRejectedError('empty', 'A message needs a body or an attachment.');
    }
    await this.assertShape(conversationId, body, attachmentIds, context);

    if (command.clientToken !== undefined) {
      const existing = await this.store.findByClientToken(conversationId, command.clientToken);
      if (existing !== null) return toMessage(existing);
    }

    // Step 6b — before any allowance is consumed and before anything is written.
    await this.assertReviewed(
      extra === null ? body : (extra.reviewText ?? ''),
      senderId,
      command.reviewAcknowledged === true,
      context,
    );

    const consumed = await this.consumeAllowances(senderId, conversation, context);

    try {
      const stored = await this.store.append({
        conversationId,
        senderId,
        kind: extra?.kind ?? (attachmentIds.length > 0 ? ('media' satisfies MessageKind) : 'text'),
        body,
        attachmentIds,
        sentAt: new Date(),
        clientToken: command.clientToken ?? null,
        payload: extra?.payload ?? null,
      });

      await this.afterSend(conversation, stored, participants);
      return toMessage(stored);
    } catch (error) {
      // At most two, and both must complete before the caller sees the failure —
      // a released allowance that is still in flight is one the next request
      // has not got back.
      for (const bucket of consumed) {
        // eslint-disable-next-line no-await-in-loop
        await this.limiter.release(senderId, bucket, new Date());
      }
      throw error;
    }
  }

  /**
   * A `system` line the platform writes into a thread (`MESSAGE_KINDS`).
   *
   * P44's venue requests and theme notices open a business thread and say what
   * it is about in the thread itself, so the request appears in order beside
   * whatever the organizer and the venue then write. It belongs to nobody
   * (`senderId` null), so it moves no lead status, consumes no allowance and
   * passes no block check — there is no sender to block. The business-inbox
   * notification is **not** fired: the caller fires its own, more specific
   * template, and "you have a new message" beside "an organizer asked to hold
   * an event with you" would be the same news twice.
   */
  async appendSystem(conversationId: string, body: string): Promise<Message> {
    const conversation = await this.conversationStore.find(conversationId);
    if (conversation === null) {
      throw new MessageRejectedError('not_found', 'No such conversation.');
    }
    const participants = await this.conversations.activeParticipants(conversationId);

    const stored = await this.store.append({
      conversationId,
      senderId: null,
      kind: 'system',
      body,
      attachmentIds: [],
      sentAt: new Date(),
      clientToken: null,
    });
    await this.afterSend(conversation, stored, participants, { notifyBusiness: false });
    return toMessage(stored);
  }

  /**
   * A line **attributed to a person** that the platform writes on their behalf
   * (P71 · `SOC-2`): the `verification_request` a dater's "ask match to verify"
   * leaves in the match chat. The owning module has already decided the act
   * (once per match and asker, the target unverified) and sends its own
   * notification, so this passes no gate, consumes no allowance, fires no
   * chat notification and is **not a move** — `afterSent` is not called and
   * `message.sent` names the message kind, so a first-move timer ignores it.
   * A block still stands: a person blocked from the thread is not written to.
   */
  async appendOnBehalf(
    conversationId: string,
    senderId: string,
    kind: Extract<MessageKind, 'verification_request'>,
    payload: MessagePayload,
  ): Promise<Message> {
    const { conversation } = await this.conversations.requireParticipant(conversationId, senderId);
    const participants = await this.conversations.activeParticipants(conversationId);
    await this.assertNotBlocked(
      senderId,
      participants.map((row) => row.userId).filter((id) => id !== senderId),
    );
    const stored = await this.store.append({
      conversationId,
      senderId,
      kind,
      body: '',
      attachmentIds: [],
      sentAt: new Date(),
      clientToken: null,
      payload,
    });
    await this.afterSend(conversation, stored, participants, {
      notifyBusiness: false,
      platformLine: true,
    });
    return toMessage(stored);
  }

  /**
   * Everything that follows a successful write.
   *
   * All of it is best-effort: the message is durable, so a failure here costs a
   * stale ordering or a missed push, and failing the request would tell the
   * sender their message did not land when it did.
   */
  private async afterSend(
    conversation: ConversationRow,
    stored: StoredMessage,
    participants: readonly ConversationParticipantRow[],
    options: { readonly notifyBusiness: boolean; readonly platformLine?: boolean } = {
      notifyBusiness: true,
    },
  ): Promise<void> {
    const participantIds = participants.map((row) => row.userId);
    let lastMessageAt = stored.sentAt;
    try {
      lastMessageAt = await this.dataSource.transaction(async (manager) => {
        const bumped = await this.conversationStore.recordMessage(
          conversation.id,
          stored.sentAt,
          manager,
        );
        const status = nextBusinessStatus(conversation, stored.senderId, participants);
        if (status !== null) {
          await this.conversationStore.setStatus(conversation.id, status, manager);
        }
        return bumped;
      });
    } catch (error) {
      this.logger.error(
        `Could not record message ${stored.id} against ${conversation.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    await this.bumpTimelines(conversation, stored, participantIds, lastMessageAt);
    if (options.notifyBusiness) await this.notifyBusinessInbox(conversation, stored);
    // P67. The owner of a gated kind learns a message landed (the first move
    // stops a match's timer); it also subscribes to `message.sent` below.
    if (stored.senderId !== null && options.platformLine !== true) {
      await this.gates.afterSent(conversation, stored.senderId, stored.sentAt);
      await this.notifyMatch(conversation, stored, participantIds);
    }

    await this.events.messageSent({
      conversationId: conversation.id,
      messageId: stored.id,
      senderId: stored.senderId ?? conversation.createdBy,
      kind: conversation.kind,
      messageKind: stored.kind,
      businessId: conversation.businessId,
      recipientIds: participantIds.filter((id) => id !== stored.senderId),
    });

    try {
      await this.broadcaster.messageCreated(conversation.id, toMessage(stored));
    } catch (error) {
      this.logger.warn(
        `Could not broadcast message ${stored.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /** One timeline row per participant, each best-effort and independent. */
  private async bumpTimelines(
    conversation: ConversationRow,
    stored: StoredMessage,
    participantIds: readonly string[],
    lastMessageAt: Date,
  ): Promise<void> {
    await Promise.all(
      participantIds.map(async (userId) => {
        try {
          const previous = await this.store.timelinePosition(userId, conversation.id);
          await this.store.bumpTimeline(
            {
              userId,
              conversationId: conversation.id,
              lastMessageAt,
              kind: conversation.kind,
              title: conversation.title,
              preview: stored.body,
              lastSenderId: stored.senderId,
              /*
               * A new message un-archives a thread for everyone, which is the
               * behaviour every messaging product has: archiving says "I am
               * done with this", and somebody answering is the event that makes
               * that untrue. Muting is *not* cleared — that says "do not tell
               * me", and a new message is exactly what it was about.
               */
              archived: false,
              muted: false,
            },
            previous,
          );
        } catch (error) {
          this.logger.warn(
            `Could not bump ${userId}'s timeline for ${conversation.id}: ` +
              (error instanceof Error ? error.message : String(error)),
          );
        }
      }),
    );
  }

  /**
   * `business.message` for a message that landed in a business inbox.
   *
   * Only for the business side: telling a customer their own enquiry arrived is
   * not a notification. The template is a P09 placeholder with no copy, so this
   * produces a `notification_log` refusal rather than an email — which is the
   * honest state of a trigger whose copy an administrator has not written, and
   * is answerable in the support console.
   */
  private async notifyBusinessInbox(
    conversation: ConversationRow,
    stored: StoredMessage,
  ): Promise<void> {
    if (conversation.kind !== BUSINESS_CONVERSATION_KIND) return;

    try {
      const team = await this.conversationStore.activeParticipantsOf(conversation.id);
      const recipients = team
        .filter((row) => row.role === 'business' && row.userId !== stored.senderId)
        .map((row) => ({ userId: row.userId }));
      if (recipients.length === 0) return;

      await this.notifications.trigger({
        templateKey: 'business.message',
        recipients,
        // The id, never the text: a notification job is persisted in Redis and
        // logged in Cassandra, and neither is a place for private correspondence.
        variables: { conversationId: conversation.id },
        idempotencyKey: `business-message:${stored.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `Could not trigger business.message for ${conversation.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * `dating.message` for a message in a match chat (P67 · `DATE-4`; feature
   * map §32 "Dating: message").
   *
   * The one consumer-to-consumer kind with a catalogued template, so the
   * "a consumer DM fires nothing" rule in the header now reads "…except a
   * match". To the other person only, the conversation id only (the same
   * argument as `business.message`), keyed on the message id so a redelivery
   * enqueues once.
   */
  private async notifyMatch(
    conversation: ConversationRow,
    stored: StoredMessage,
    participantIds: readonly string[],
  ): Promise<void> {
    if (conversation.kind !== 'match' || stored.senderId === null) return;
    const recipients = participantIds
      .filter((id) => id !== stored.senderId)
      .map((userId) => ({ userId }));
    if (recipients.length === 0) return;

    try {
      await this.notifications.trigger({
        templateKey: 'dating.message',
        recipients,
        variables: { conversationId: conversation.id },
        idempotencyKey: `dating-message:${stored.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `Could not trigger dating.message for ${conversation.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * A page of a thread, newest first.
   *
   * `notBefore` is the conversation's own creation time, so the bucket walk
   * stops at the month it began rather than at an arbitrary bound.
   */
  async page(
    conversationId: string,
    userId: string,
    options: { limit: number; before?: Date | undefined },
  ): Promise<Message[]> {
    const { conversation } = await this.conversations.requireParticipant(conversationId, userId);
    const stored = await this.store.page(
      conversationId,
      options.limit,
      options.before,
      conversation.createdAt,
    );
    return stored.map(toMessage);
  }

  /**
   * Delete one's own message.
   *
   * A tombstone rather than a removal, for the reason the migration header
   * gives: a reader who already has the page has to see it disappear, which a
   * row with an empty body can express and a missing row cannot. Only the
   * sender may — a group owner deleting somebody else's words is moderation,
   * and moderation is `TS-1`.
   */
  async remove(conversationId: string, userId: string, messageId: string): Promise<void> {
    const { conversation } = await this.conversations.requireParticipant(conversationId, userId);

    const sent = await this.store.sentBy(userId, 200);
    const target = sent.find(
      (entry) => entry.messageId === messageId && entry.conversationId === conversationId,
    );
    if (target === undefined) {
      throw new MessageRejectedError('not_found', 'No such message of yours.');
    }

    const at = new Date();
    await this.store.softDelete(conversationId, target.bucket, target.sentAt, target.messageId, at);

    const updated = await this.store.findOne(
      conversationId,
      target.bucket,
      target.sentAt,
      target.messageId,
    );
    if (updated !== null) {
      try {
        await this.broadcaster.messageUpdated(conversation.id, toMessage(updated));
      } catch (error) {
        this.logger.warn(
          `Could not broadcast the deletion of ${messageId}: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
  }

  /*
   * --------------------------------------------------------------- the checks
   */

  /**
   * Step 6b: Review Before You Send. Empty text (a GIF, a voice note, a
   * catalogue question) is not reviewed; the service also answers `allow`
   * with the flag off or no threshold set, and decides a model outage by
   * `messaging.review_rules.onUnavailable`.
   */
  private async assertReviewed(
    text: string,
    senderId: string,
    acknowledged: boolean,
    context: SendContext,
  ): Promise<void> {
    if (text.trim().length === 0) return;
    const verdict = await this.review.review({
      text,
      senderId,
      country: context.entitlement.country,
      audience: context.entitlement.audience,
      surface: 'chat',
    });
    const outcome = verdict.outcome;
    if (outcome === 'allow' || (outcome === 'warn' && acknowledged)) return;
    throw new MessageRejectedError(
      'review',
      reviewRefusalMessage(outcome),
      undefined,
      undefined,
      outcome,
    );
  }

  private async assertNotBlocked(senderId: string, others: readonly string[]): Promise<void> {
    if (others.length === 0) return;
    const blocked = await Promise.all(
      others.map(async (id) => this.blocks.existsBetween(senderId, id)),
    );
    if (blocked.some(Boolean)) {
      // The conversation still exists and this person is in it, so a 404 on the
      // *conversation* would be a lie. The refusal names no reason.
      throw new MessageRejectedError('forbidden', 'This conversation is no longer available.');
    }
  }

  private async assertShape(
    conversationId: string,
    body: string,
    attachmentIds: readonly string[],
    context: SocialContext,
  ): Promise<void> {
    const [maxLength, maxAttachments] = await Promise.all([
      this.rules.maxMessageLength(context.config),
      this.rules.maxAttachments(context.config),
    ]);

    if (body.length > maxLength) {
      throw new MessageRejectedError(
        'too_long',
        `A message may be at most ${maxLength} characters.`,
      );
    }
    if (attachmentIds.length > maxAttachments) {
      throw new MessageRejectedError(
        'too_many_attachments',
        `A message may carry at most ${maxAttachments} attachments.`,
      );
    }
    if (attachmentIds.length === 0) return;

    /*
     * Every attachment must already hang off *this conversation*, which is what
     * makes attaching somebody else's photo by id impossible: the upload route
     * asked `MediaOwnerRegistry` whether the uploader was a participant, and
     * this asks whether the id is one of the results.
     */
    const owned = new Set(await this.media.mediaIdsFor('conversation', conversationId));
    const stranger = attachmentIds.find((id) => !owned.has(id));
    if (stranger !== undefined) {
      throw new MessageRejectedError(
        'bad_attachment',
        'An attachment does not belong to this conversation.',
      );
    }
  }

  /**
   * The two allowances a send may consume, and which ones it did.
   *
   * The message-rate bucket always. The free daily DM cap only when the PDD §6
   * pipeline refuses `dm.unlimited` *and* the conversation is a person-to-person
   * one: feature map §29 sells the entitlement as a consumer perk, and metering
   * a business's replies to its own customers under a consumer plan's ceiling
   * would be a different product.
   */
  private async consumeAllowances(
    senderId: string,
    conversation: ConversationRow,
    context: SocialContext & { readonly entitlement: EntitlementContext },
  ): Promise<('message_rate' | 'daily_dm')[]> {
    const consumed: ('message_rate' | 'daily_dm')[] = [];

    const rate = await this.rules.messageRate(context.config);
    const rateDecision = await this.limiter.consumeMessage(senderId, rate);
    if (!rateDecision.allowed) {
      throw new MessageRejectedError(
        'rate_limited',
        'You are sending messages too quickly.',
        rateDecision.retryAfterMs,
      );
    }
    consumed.push('message_rate');

    if (conversation.kind === BUSINESS_CONVERSATION_KIND) return consumed;

    const decision = await this.entitlements.can(context.entitlement, 'dm.unlimited', {
      consume: false,
    });
    if (decision.allowed) return consumed;

    const limit = await this.rules.freeDmDailyLimit(context.config);
    const capDecision = await this.limiter.consumeDailyDm(senderId, limit, new Date());
    if (!capDecision.allowed) {
      await this.limiter.release(senderId, 'message_rate', new Date());
      throw new MessageRejectedError(
        'rate_limited',
        `You have used today's ${limit} messages. Upgrade for unlimited messaging.`,
        capDecision.retryAfterMs,
      );
    }
    consumed.push('daily_dm');
    return consumed;
  }
}

/**
 * Where a business thread's status goes when somebody speaks, or `null` when it
 * does not move.
 *
 * Feature map §24: `new → open → replied → archived | spam`. Two rules, and both
 * are about making "unanswered leads" a number that means something:
 *
 *  - the **business** answering sets `replied`, from any status but `spam` —
 *    a thread filed as spam that the business then answers is a decision a
 *    person should make explicitly, not one a reply makes for them;
 *  - the **customer** writing again re-opens an `archived` or `replied` thread
 *    to `open`, because a thread with a new customer message in it is not one
 *    that has been dealt with.
 */
export function nextBusinessStatus(
  conversation: ConversationRow,
  senderId: string | null,
  participants: readonly Pick<ConversationParticipantRow, 'userId' | 'role'>[],
): BusinessThreadStatus | null {
  if (conversation.kind !== BUSINESS_CONVERSATION_KIND || senderId === null) return null;

  const fromBusiness = participants.some(
    (row) => row.userId === senderId && row.role === 'business',
  );
  const current = conversation.status;

  if (fromBusiness) {
    return current === 'spam' || current === 'replied' ? null : 'replied';
  }
  return current === 'archived' || current === 'replied' ? 'open' : null;
}

function toMessage(stored: StoredMessage): Message {
  return {
    id: stored.id,
    conversationId: stored.conversationId,
    senderId: stored.senderId,
    kind: stored.kind,
    body: stored.body,
    attachmentIds: [...stored.attachmentIds],
    sentAt: stored.sentAt.toISOString(),
    editedAt: stored.editedAt?.toISOString() ?? null,
    deletedAt: stored.deletedAt?.toISOString() ?? null,
    payload: stored.payload,
  };
}
