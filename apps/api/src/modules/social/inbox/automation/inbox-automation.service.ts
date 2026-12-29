/**
 * Inbox automation (TASK-332 · `INB-2`, PRD §12 q1520).
 *
 * Three things happen on their own, and each is written **into the thread**
 * as a line marked automatic:
 *
 * - an **instant reply** to a customer's first message, once per thread;
 * - an **away message** to a customer who writes while the business is away,
 *   once per away period;
 * - **follow-ups** after the business wrote last and the customer has not
 *   answered — stopped the moment the customer writes, opts out, books with
 *   the business, or the thread is closed, and judged again at the instant
 *   each one is due.
 *
 * The feature is closed until `inbox.automation_rules` is set: with no limits
 * nothing can be saved and nothing is sent, whatever a business stored before.
 *
 * **Email and push, no SMS.** A person's reply in a business thread tells the
 * customer nothing outside the app, so an automatic line has its own notice:
 * `business.automatic_reply`, to the thread's customer, under their own
 * notification settings, keyed by the claim that wrote the line so a retried
 * job tells nobody twice. The template ships with no copy and switched off.
 * Texts need a registered sender and quiet hours, and neither exists yet (PRD
 * §12 q1340), so no text is attempted from here.
 *
 * **A booking is heard, not looked up.** Reservations, appointments and venue
 * bookings belong to other modules; their domain events tell this one
 * (`onBooking`), which keeps the instant on the thread's own row. The sweep
 * reads that row when a line is due.
 *
 * Every automatic line is **claimed before it is written** (a stamp on the
 * thread, or the follow-up row leaving `pending`), so a redelivered event or a
 * second sweep writes nothing twice; the cost of a failed write is a missing
 * line, never a duplicate.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  automaticLine,
  awayAt,
  followUpDueAt,
  followUpVerdict,
  inboxAutomationProblems,
  isInboxOptOut,
  type FieldError,
  type InboxAutomationRules,
  type InboxAutomationView,
  type InboxAutomationWrite,
  type SavedReply,
  type SavedReplyWrite,
} from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import { NotificationsService } from '../../../notification/notifications.service.js';
import { ConversationStore } from '../../messaging/conversation.store.js';
import { MessageService } from '../../messaging/message.service.js';
import { MessageStore } from '../../messaging/message.store.js';
import { BusinessInboxService } from '../business-inbox.service.js';
import { InboxAutomationStore, type SavedReplyRow } from './inbox-automation.store.js';

/** The most follow-ups one sweep sends. The rest wait a few minutes for the next. */
export const INBOX_FOLLOW_UP_BATCH = 200;

/** Thread statuses a line may still be written into. */
const WRITABLE = new Set(['new', 'open', 'replied']);

export class InboxAutomationRejectedError extends Error {
  constructor(
    readonly reason: 'not_open' | 'invalid' | 'limit' | 'not_found',
    message: string,
    readonly fieldErrors: readonly FieldError[] = [],
  ) {
    super(message);
    this.name = 'InboxAutomationRejectedError';
  }
}

export interface InboxAutomationSweepResult {
  readonly sent: number;
  readonly stopped: number;
}

@Injectable()
export class InboxAutomationService {
  private readonly logger = new Logger(InboxAutomationService.name);

  constructor(
    private readonly store: InboxAutomationStore,
    private readonly config: ConfigStore,
    private readonly inbox: BusinessInboxService,
    private readonly conversations: ConversationStore,
    private readonly messages: MessageService,
    private readonly messageStore: MessageStore,
    private readonly notifications: NotificationsService,
  ) {}

  /* ------------------------------------------------------------- settings */

  async view(businessId: string): Promise<InboxAutomationView> {
    const [rules, settings] = await Promise.all([this.rules(), this.store.settingsOf(businessId)]);
    return { rules, settings };
  }

  async save(
    businessId: string,
    input: InboxAutomationWrite,
    actorId: string,
  ): Promise<InboxAutomationView> {
    const rules = await this.openRules();
    const problems = inboxAutomationProblems(input, rules);
    if (problems.length > 0) {
      throw new InboxAutomationRejectedError(
        'invalid',
        'Those settings cannot be saved as written.',
        problems,
      );
    }
    await this.store.saveSettings(businessId, input, actorId);
    return { rules, settings: input };
  }

  /* -------------------------------------------------------- saved replies */

  async replies(businessId: string): Promise<SavedReply[]> {
    return (await this.store.listReplies(businessId)).map((row) => toReply(row));
  }

  async addReply(businessId: string, input: SavedReplyWrite, actorId: string): Promise<SavedReply> {
    const rules = await this.openRules();
    this.assertReply(input, rules);
    if ((await this.store.countReplies(businessId)) >= rules.savedRepliesMax) {
      throw new InboxAutomationRejectedError(
        'limit',
        `A business keeps at most ${String(rules.savedRepliesMax)} saved replies.`,
      );
    }
    return toReply(await this.store.insertReply(businessId, input, actorId));
  }

  async editReply(
    businessId: string,
    replyId: string,
    input: SavedReplyWrite,
  ): Promise<SavedReply> {
    this.assertReply(input, await this.openRules());
    const row = await this.store.updateReply(businessId, replyId, input);
    if (row === null) throw new InboxAutomationRejectedError('not_found', 'No such saved reply.');
    return toReply(row);
  }

  /** Never gated: a business may always take its own words down. */
  async removeReply(businessId: string, replyId: string): Promise<void> {
    if (!(await this.store.deleteReply(businessId, replyId))) {
      throw new InboxAutomationRejectedError('not_found', 'No such saved reply.');
    }
  }

  /* ------------------------------------------------------- a message sent */

  /**
   * A person wrote in a business thread. Records which side, then does what
   * that message calls for. Returns what it did, for the listener's log and
   * the tests.
   */
  async onMessage(input: {
    readonly conversationId: string;
    readonly messageId: string;
    readonly senderId: string;
    readonly at: Date;
  }): Promise<'ignored' | 'customer' | 'business'> {
    const conversation = await this.conversations.find(input.conversationId);
    if (conversation === null || conversation.kind !== 'user_business') return 'ignored';
    const businessId = conversation.businessId;
    if (businessId === null) return 'ignored';

    const team = await this.inbox.teamOf(businessId);
    const side = team.includes(input.senderId) ? 'business' : 'customer';
    const rules = await this.rules();

    if (side === 'business') {
      await this.store.recordMessage({
        conversationId: input.conversationId,
        businessId,
        side,
        at: input.at,
        optOut: false,
      });
      // A newer message from the business starts a new sequence; the old one ends.
      await this.store.stopPending(input.conversationId, 'business_wrote_again', input.at);
      if (rules !== null) await this.schedule(input.conversationId, businessId, input.at, rules);
      return 'business';
    }

    const optOut = isInboxOptOut(await this.bodyOf(conversation, input.messageId));
    const before = await this.store.recordMessage({
      conversationId: input.conversationId,
      businessId,
      side,
      at: input.at,
      optOut,
    });
    // Whatever was waiting stops: the customer answered, or told us to stop.
    await this.store.stopPending(input.conversationId, optOut ? 'opted_out' : 'customer_replied');
    if (rules === null || optOut || before?.optedOutAt != null) return 'customer';

    const settings = await this.store.settingsOf(businessId);
    if (awayAt(settings.away, input.at)) {
      // Once per away period: a thread told "we are away" is not told again
      // until the business has been back (its newer message) and gone again.
      if (
        await this.store.claimLine(
          input.conversationId,
          'away',
          input.at,
          before?.businessLastAt ?? null,
        )
      ) {
        await this.write(input.conversationId, automaticLine('away', settings.away.body), {
          line: 'away',
          // One per away period: the customer's message that was answered.
          key: `away:${input.conversationId}:${String(input.at.getTime())}`,
        });
      }
      return 'customer';
    }
    const first = before === null || before.customerLastAt === null;
    if (first && settings.instantReply.enabled && settings.instantReply.body.trim().length > 0) {
      if (await this.store.claimLine(input.conversationId, 'instant', input.at, null)) {
        await this.write(
          input.conversationId,
          automaticLine('instant', settings.instantReply.body),
          { line: 'instant', key: `instant:${input.conversationId}` },
        );
      }
    }
    return 'customer';
  }

  /* ------------------------------------------------------------ a booking */

  /**
   * Somebody booked with a business (a reservation, an appointment, a venue
   * booking — `inboxBookingOf` decided that it is one). Their threads with
   * that business remember when, and whatever follow-up was waiting stops:
   * what it was asking for has happened.
   *
   * Somebody who works at the business is not its customer: a venue's own
   * "accepted" names the team member who pressed it.
   */
  async onBooking(input: {
    readonly businessId: string;
    readonly userId: string;
    readonly at: Date;
  }): Promise<'ignored' | 'recorded'> {
    const team = await this.inbox.teamOf(input.businessId);
    if (team.includes(input.userId)) return 'ignored';
    const threads = await this.conversations.businessThreadIdsOf(input.businessId, input.userId);
    if (threads.length === 0) return 'ignored';
    await this.store.recordBooking(threads, input.at);
    // Only the sequences that began before it: a later one was started knowing.
    await Promise.all(
      threads.map((conversationId) =>
        this.store.stopPending(conversationId, 'customer_booked', input.at),
      ),
    );
    return 'recorded';
  }

  private async schedule(
    conversationId: string,
    businessId: string,
    anchorAt: Date,
    rules: InboxAutomationRules,
  ): Promise<void> {
    const activity = await this.store.activityOf(conversationId);
    if (activity?.optedOutAt != null) return;
    const settings = await this.store.settingsOf(businessId);
    // Only what still passes the platform's limits is scheduled.
    if (inboxAutomationProblems(settings, rules).length > 0) return;
    await this.store.scheduleFollowUps(
      settings.followUps.map((step, index) => ({
        conversationId,
        businessId,
        step: index,
        body: step.body,
        anchorAt,
        dueAt: followUpDueAt(anchorAt, step.afterHours),
      })),
    );
  }

  /* ------------------------------------------------------------ the sweep */

  /** Send the follow-ups that have fallen due, each judged again now. */
  async sweep(now = new Date()): Promise<InboxAutomationSweepResult> {
    const rules = await this.rules();
    const due = await this.store.due(now, INBOX_FOLLOW_UP_BATCH);
    const outcomes = await Promise.all(
      due.map(async (row) => {
        try {
          const [conversation, activity, settings] = await Promise.all([
            this.conversations.find(row.conversationId),
            this.store.activityOf(row.conversationId),
            this.store.settingsOf(row.businessId),
          ]);
          const verdict = followUpVerdict({
            anchorAt: new Date(row.anchorAt),
            customerLastAt: activity?.customerLastAt ?? null,
            customerBookedAt: activity?.customerBookedAt ?? null,
            businessLastAt: activity?.businessLastAt ?? null,
            optedOut: activity?.optedOutAt != null,
            threadOpen:
              conversation !== null &&
              conversation.status !== null &&
              WRITABLE.has(conversation.status),
            stillConfigured: rules !== null && settings.followUps.length > row.step,
          });
          // Claimed before it is written: only the caller that moved the row sends.
          if (!(await this.store.settleFollowUp(row.id, verdict === 'send' ? 'sent' : verdict))) {
            return 'skipped' as const;
          }
          if (verdict !== 'send') return 'stopped' as const;
          await this.write(row.conversationId, automaticLine('follow_up', row.body), {
            line: 'follow_up',
            key: `follow-up:${row.id}`,
          });
          return 'sent' as const;
        } catch (error) {
          this.logger.error(
            `follow-up ${row.id} could not be settled and will be tried again: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
          return 'skipped' as const;
        }
      }),
    );
    return {
      sent: outcomes.filter((outcome) => outcome === 'sent').length,
      stopped: outcomes.filter((outcome) => outcome === 'stopped').length,
    };
  }

  /* ---------------------------------------------------------------- facts */

  /** The limits, or `null` while the feature is closed. */
  private async rules(): Promise<InboxAutomationRules | null> {
    try {
      return await this.config.get('inbox.automation_rules');
    } catch {
      return null;
    }
  }

  private async openRules(): Promise<InboxAutomationRules> {
    const rules = await this.rules();
    if (rules === null) {
      throw new InboxAutomationRejectedError('not_open', 'Inbox automation is not available yet.');
    }
    return rules;
  }

  private assertReply(input: SavedReplyWrite, rules: InboxAutomationRules): void {
    if (input.body.length > rules.bodyMax) {
      throw new InboxAutomationRejectedError('invalid', 'That reply is too long.', [
        {
          path: 'body',
          code: 'too_long',
          message: `Keep it to ${String(rules.bodyMax)} characters.`,
        },
      ]);
    }
  }

  /** The words of the message just sent, to recognise an opt-out. Unreadable is "not one". */
  private async bodyOf(
    conversation: { readonly id: string; readonly createdAt: Date },
    messageId: string,
  ): Promise<string> {
    try {
      const recent = await this.messageStore.page(
        conversation.id,
        10,
        undefined,
        conversation.createdAt,
      );
      return recent.find((message) => message.id === messageId)?.body ?? '';
    } catch {
      return '';
    }
  }

  /**
   * An automatic line in the thread, then its notice to the customer. Logged,
   * never thrown: the claim has already been made. A line that was not written
   * is not announced.
   */
  private async write(
    conversationId: string,
    body: string,
    notice: { readonly line: 'instant' | 'away' | 'follow_up'; readonly key: string },
  ): Promise<void> {
    try {
      await this.messages.appendSystem(conversationId, body);
    } catch (error) {
      this.logger.warn(
        `an automatic line could not be written into ${conversationId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return;
    }
    await this.tellCustomer(conversationId, notice);
  }

  /**
   * `business.automatic_reply`, by email and push, to the thread's customer.
   *
   * To the `member` rows only (the team wrote it, in effect), and not to
   * somebody who muted the thread: that says "do not tell me" about exactly
   * this. Everything else — the family's toggles, suppression, the template
   * being switched off — is the notification module's to decide and to log.
   * The ids and which line, never the words: a notification job is kept in
   * Redis and logged, and neither is a place for correspondence. `key` is the
   * claim that allowed the line, so the same claim enqueues once.
   */
  private async tellCustomer(
    conversationId: string,
    notice: { readonly line: 'instant' | 'away' | 'follow_up'; readonly key: string },
  ): Promise<void> {
    try {
      const conversation = await this.conversations.find(conversationId);
      if (conversation === null || conversation.businessId === null) return;
      const now = Date.now();
      const recipients = (await this.conversations.activeParticipantsOf(conversationId))
        .filter(
          (row) =>
            row.role === 'member' && (row.mutedUntil === null || row.mutedUntil.getTime() <= now),
        )
        .map((row) => ({ userId: row.userId }));
      if (recipients.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.automatic_reply',
        recipients,
        variables: { businessId: conversation.businessId, conversationId, line: notice.line },
        idempotencyKey: `inbox-automatic:${notice.key}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not trigger business.automatic_reply for ${conversationId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function toReply(row: SavedReplyRow): SavedReply {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
