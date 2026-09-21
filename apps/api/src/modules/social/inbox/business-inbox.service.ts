/**
 * The unified business inbox — `INB-1`, feature map §24.
 *
 * > "Message business, quote requests, conversation history, project details,
 * > AI lead summary, SMS/email/push responses, attachments, lead status, spam
 * > report, archive, search, CRM sync"
 *
 * This is the messaging foundation of that row: a `user_business` conversation,
 * its lead status, its search, and the seams the rest hangs off. What is
 * **not** here is named where it belongs — venue and theme-product requests
 * route in at P44, the AI lead summary is written by P84 into a column that
 * already exists, quotes are `SVC-1` (P80), and CRM sync consumes the
 * `message.sent` and `conversation.updated` domain events rather than calling
 * anything here.
 *
 * ## Who is "the business side"
 *
 * A `user_business` conversation holds the customer as a `member` and everyone
 * who may answer as a `business`. That set is `permission.inbox.manage` at the
 * business's scope — the permission P13 catalogued for exactly this row — which
 * is resolved through `RbacService.assignmentsAt(businessId)` and never by
 * reading a business table. A team change therefore takes effect on the *next*
 * message rather than retroactively; the participant rows are a snapshot, and
 * `refreshTeam` is what re-syncs them when the inbox is opened.
 *
 * That snapshot is deliberate rather than a limitation. A thread is a record of
 * who was in a conversation, and back-dating a new hire into every historical
 * thread would rewrite that record — while leaving a departed colleague's rows
 * in place is what keeps the thread readable.
 *
 * ## Anti-spam files, it does not refuse
 *
 * `messaging.business_inbox_auto_spam` decides whether a *new* thread lands as
 * `spam` instead of `new`. It never refuses the write, and it ships **off**:
 * §24 asks for "anti-spam" and states no thresholds, and a heuristic that
 * shipped on would decide, on day one, that some real customer enquiries are
 * spam — with the business never seeing them. Filing is recoverable; refusing
 * is not.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  ASSIGNABLE_BUSINESS_THREAD_STATUSES,
  BUSINESS_CONVERSATION_KIND,
  type BusinessThreadStatus,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { SocialContext } from '../friends/friend.service.js';
import { ConversationStore, type NewParticipant } from '../messaging/conversation.store.js';
import { MessagingRulesService } from '../messaging/messaging-rules.service.js';
import { SpamLimiterService } from '../messaging/spam-limiter.service.js';
import { SocialEvents } from '../social.events.js';
import type { ConversationRow } from '../entities/conversation.entity.js';

export class InboxRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'forbidden' | 'not_assignable',
    message: string,
  ) {
    super(message);
    this.name = 'InboxRejectedError';
  }
}

@Injectable()
export class BusinessInboxService {
  private readonly logger = new Logger(BusinessInboxService.name);

  constructor(
    private readonly store: ConversationStore,
    private readonly rbac: RbacService,
    private readonly rules: MessagingRulesService,
    private readonly limiter: SpamLimiterService,
    private readonly events: SocialEvents,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
  ) {}

  /**
   * Whether `conversations.ai_summary` may be rendered at all (P84b · `INB-1`).
   *
   * Asked per request and with no country: an inbox is a shared screen and a
   * summary that appeared for one team member and not another would be a bug
   * three people report as three different bugs.
   *
   * Both gates fail **closed** — an unreadable `ai.enabled` is a kill switch
   * that cannot be read during an incident, and `FlagsService` already
   * resolves every failure to off. The text stays in the column: turning AI
   * back on brings it back, and deleting it would make an operator's incident
   * switch destructive.
   */
  async summariesVisible(): Promise<boolean> {
    if (!(await this.flags.isOn('ai_lead_summaries', {}))) return false;
    try {
      return await this.config.get('ai.enabled');
    } catch {
      return false;
    }
  }

  /**
   * Write one thread's AI summary (P84b).
   *
   * The only writer is `modules/services`, through `BUSINESS_THREADS`: this
   * module stores the column and knows nothing about what a lead is, and that
   * module composes the sentence and knows nothing about conversations. The
   * flag is **not** asked here — the caller has already asked it, and a second
   * answer arriving a moment later would make "did it write?" depend on which
   * of two reads won.
   */
  async setAiSummary(conversationId: string, summary: string | null): Promise<void> {
    await this.store.setAiSummary(conversationId, summary);
  }

  /**
   * Who may answer for this business, right now.
   *
   * `permission.inbox.manage` at the business's scope. Resolved per call rather
   * than cached here, because `RbacService` already caches grants in Redis and a
   * second cache would be a second thing to invalidate when somebody leaves.
   */
  async teamOf(businessId: string): Promise<string[]> {
    const assignments = await this.rbac.assignmentsAt(businessId);
    const candidates = [...new Set(assignments.map((assignment) => assignment.userId))];

    const allowed = await Promise.all(
      candidates.map(async (userId) =>
        (await this.rbac.can(userId, 'permission.inbox.manage', businessId)) ? userId : null,
      ),
    );
    return allowed.filter((userId): userId is string => userId !== null);
  }

  /** The participant rows a new business thread starts with. */
  async participantsFor(businessId: string, customerId: string): Promise<NewParticipant[]> {
    const team = await this.teamOf(businessId);
    return [
      { userId: customerId, role: 'member' },
      ...team
        .filter((userId) => userId !== customerId)
        .map((userId): NewParticipant => ({ userId, role: 'business' })),
    ];
  }

  /**
   * Where a new thread should be filed.
   *
   * `new` unless the heuristic is on and this account has opened more business
   * threads today than it allows, or the first message is shorter than the
   * configured floor. A count Redis could not produce means the heuristic does
   * not fire — see `SpamLimiterService.countBusinessThreadsToday`.
   */
  async initialStatus(
    customerId: string,
    firstBody: string,
    context: SocialContext,
  ): Promise<BusinessThreadStatus> {
    const rule = await this.rules.businessInboxAutoSpam(context.config);
    if (!rule.enabled) return 'new';

    if (firstBody.trim().length < rule.min_body_length) return 'spam';

    const today = await this.limiter.countBusinessThreadsToday(customerId, new Date());
    if (today !== null && today > rule.threads_per_day) return 'spam';
    return 'new';
  }

  /**
   * Re-sync the participant rows with the business's current team.
   *
   * Called when the inbox is opened, so somebody who joined the team yesterday
   * can answer today's thread. Only *adds*: a colleague who has left keeps
   * their rows, because a thread is a record of who was in a conversation and
   * their messages have to stay attributable.
   */
  async refreshTeam(conversation: ConversationRow): Promise<void> {
    if (conversation.businessId === null) return;

    try {
      const [team, existing] = await Promise.all([
        this.teamOf(conversation.businessId),
        this.store.participantsOf(conversation.id),
      ]);
      const known = new Set(existing.map((row) => row.userId));
      const additions = team
        .filter((userId) => !known.has(userId))
        .map((userId): NewParticipant => ({ userId, role: 'business' }));
      if (additions.length === 0) return;

      await this.store.addParticipants(conversation.id, additions);
    } catch (error) {
      // Never fatal: an inbox that will not open because a team sync failed is
      // worse than one showing yesterday's team.
      this.logger.warn(
        `Could not refresh the team on ${conversation.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /** Feature map §24's inbox listing: by status, with a text search. */
  async list(
    businessId: string,
    filter: {
      status?: BusinessThreadStatus | undefined;
      query?: string | undefined;
      subjectType?: string | undefined;
    },
    page: { limit: number; offset: number },
  ): Promise<{ items: ConversationRow[]; total: number }> {
    return this.store.inbox({ businessId, ...filter }, page.limit, page.offset);
  }

  /** One thread, which must belong to this business. */
  async thread(businessId: string, conversationId: string): Promise<ConversationRow> {
    const conversation = await this.store.find(conversationId);
    if (
      conversation === null ||
      conversation.kind !== BUSINESS_CONVERSATION_KIND ||
      conversation.businessId !== businessId
    ) {
      throw new InboxRejectedError('not_found', 'No such thread.');
    }
    return conversation;
  }

  /**
   * Move a thread's lead status.
   *
   * `replied` is refused: it is the *system's* to set, when somebody on the
   * business side actually answers. A team that could mark a thread replied by
   * hand would be a team whose "unanswered leads" number means nothing.
   */
  async setStatus(
    businessId: string,
    conversationId: string,
    status: BusinessThreadStatus,
    actorId: string,
  ): Promise<ConversationRow> {
    if (!(ASSIGNABLE_BUSINESS_THREAD_STATUSES as readonly string[]).includes(status)) {
      throw new InboxRejectedError(
        'not_assignable',
        '"replied" is set when the business answers, not by hand.',
      );
    }

    const conversation = await this.thread(businessId, conversationId);
    await this.store.setStatus(conversationId, status);

    await this.events.conversationUpdated({
      conversationId,
      change: 'status_changed',
      actorId,
      kind: conversation.kind,
      businessId,
      status,
    });

    return { ...conversation, status };
  }
}
