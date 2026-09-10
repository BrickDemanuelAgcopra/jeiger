/**
 * Every number `modules/social` runs on, resolved from `config`.
 *
 * The `FeedRulesService` arrangement, and for its reason: one place resolves
 * the rules and every caller uses it, so the admin console and the enforcement
 * path cannot end up describing different numbers. Nothing in this module holds
 * a product rule as a constant — CLAUDE.md is explicit, and the only numbers
 * that stayed in code are the two that are *operational* rather than product
 * (`MAX_MESSAGE_BUCKET_SCAN` and the counter TTL ceiling, both in
 * `social.constants.ts` with their arguments).
 *
 * ## Scopes, and why they differ per key
 *
 * `messaging.free_dm_daily_limit`, `social.friends_max` and
 * `social.follow_limits` are **plan**-scoped, because feature map §29 sells
 * exactly those three as things a plan differs by — and resolving them with a
 * plan scope is how the ladder is expressed without a single `if (plan ===`
 * anywhere. The nearby-discovery radii are **region**-scoped, because "nearby"
 * means a different distance in Tokyo and in Wyoming. The rest are global.
 *
 * The caller hands over the scope; this service never infers one, and no code
 * here branches on a plan name or a country.
 *
 * ## `messaging.retention_days` is the one read that is allowed to fail
 *
 * It has no catalogued default — no design document states a retention period —
 * so `ConfigStore` **refuses** it until an administrator writes a row. That
 * refusal is not an error here: it means "keep everything", which is the only
 * safe reading of an unanswered question about deleting people's messages.
 * `retentionDays()` turns the refusal into `null` and says so in the log once,
 * rather than letting an exception escape into a nightly job.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { ConfigContext } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';

/** A rate bucket as the catalogue stores it. */
export interface RateRule {
  readonly limit: number;
  readonly windowSeconds: number;
}

@Injectable()
export class MessagingRulesService {
  private readonly logger = new Logger(MessagingRulesService.name);
  /** So an unconfigured retention period is logged once, not once a night forever. */
  private retentionUnsetLogged = false;

  constructor(private readonly config: ConfigStore) {}

  /** `messaging.max_message_length` — the ceiling a body is refused above. */
  maxMessageLength(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('messaging.max_message_length', scope);
  }

  maxAttachments(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('messaging.max_attachments_per_message', scope);
  }

  groupParticipantsMax(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('messaging.group_participants_max', scope);
  }

  /**
   * The daily allowance an account without `dm.unlimited` has.
   *
   * Plan-scoped, so a paid tier below "unlimited" can still be more generous
   * than free without another feature key.
   */
  freeDmDailyLimit(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('messaging.free_dm_daily_limit', scope);
  }

  async newConversationRate(scope: ConfigContext = {}): Promise<RateRule> {
    const rule = await this.config.get('messaging.new_conversation_rate', scope);
    return { limit: rule.limit, windowSeconds: rule.window_seconds };
  }

  async messageRate(scope: ConfigContext = {}): Promise<RateRule> {
    const rule = await this.config.get('messaging.message_rate', scope);
    return { limit: rule.limit, windowSeconds: rule.window_seconds };
  }

  businessInboxAutoSpam(
    scope: ConfigContext = {},
  ): Promise<{ enabled: boolean; threads_per_day: number; min_body_length: number }> {
    return this.config.get('messaging.business_inbox_auto_spam', scope);
  }

  /**
   * How long a message is kept, or `null` when no administrator has decided.
   *
   * `null` means keep. See the header — and PRD §12, which records the question
   * this key is waiting on an answer to.
   */
  async retentionDays(scope: ConfigContext = {}): Promise<number | null> {
    try {
      return await this.config.get('messaging.retention_days', scope);
    } catch {
      if (!this.retentionUnsetLogged) {
        this.retentionUnsetLogged = true;
        this.logger.log(
          'messaging.retention_days has no value; messages are kept indefinitely. ' +
            'Set the key to enable the retention sweep.',
        );
      }
      return null;
    }
  }

  retentionBatchSize(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('messaging.retention_batch_size', scope);
  }

  retentionCron(scope: ConfigContext = {}): Promise<string> {
    return this.config.get('messaging.retention_cron', scope);
  }

  /*
   * ----------------------------------------------------------- social graph
   */

  friendsMax(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('social.friends_max', scope);
  }

  pendingRequestsMax(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('social.friend_requests_pending_max', scope);
  }

  friendRequestCooloffHours(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('social.friend_request_cooloff_hours', scope);
  }

  /**
   * How many of one target type an account may follow.
   *
   * The row is a record keyed by target type, and a type absent from it is
   * **unlimited** rather than zero: the key is a ceiling an operator opts into
   * per type, and reading a missing entry as zero would make a target type
   * added later unfollowable until somebody noticed.
   */
  async followLimit(targetType: string, scope: ConfigContext = {}): Promise<number | null> {
    const limits = await this.config.get('social.follow_limits', scope);
    return limits[targetType] ?? null;
  }

  async nearbyRadiusKm(requested: number | undefined, scope: ConfigContext = {}): Promise<number> {
    const [fallback, max] = await Promise.all([
      this.config.get('social.nearby_default_radius_km', scope),
      this.config.get('social.nearby_max_radius_km', scope),
    ]);
    return Math.min(requested ?? fallback, max);
  }

  nearbyResultLimit(scope: ConfigContext = {}): Promise<number> {
    return this.config.get('social.nearby_result_limit', scope);
  }

  /** Which report reasons cannot be filed without a note. */
  reportNoteRequiredFor(scope: ConfigContext = {}): Promise<string[]> {
    return this.config.get('social.report_note_required_for', scope);
  }
}
