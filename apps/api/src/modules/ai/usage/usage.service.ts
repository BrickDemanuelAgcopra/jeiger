/**
 * Recording what an AI call did — feature map §33's "Usage/cost/errors/logs".
 *
 * ## Two sinks, because they answer two different questions
 *
 * | Sink | Question | Carries an account? |
 * | --- | --- | --- |
 * | Cassandra `analytics_events` | what is the platform doing, at population level | **No** |
 * | Postgres `ai_usage_daily` | what has *this account* used, and what did it cost | Yes |
 *
 * The split is not duplication. `analytics_events` is the platform's one event
 * stream (PDD §5.1) and P21 fixed the rule that it carries no `user_id` until
 * P89 owns an erasure contributor for it — so it cannot answer the per-account
 * question, and a module that wrote an account id into it anyway would be a
 * module whose rows survive an erasure, silently. The daily aggregate *is*
 * per-account, which is exactly why `modules/ai` registers a contributor for
 * it.
 *
 * ## The log is metadata, and never the text
 *
 * An AI call's prompt and response are user content — a review being
 * summarised, a message being checked, a profile being critiqued. Feature map
 * §33 asks for "logs" and says nothing about what one contains; storing the
 * text would turn an operations log into a searchable archive of everything
 * users typed, inheriting the confidentiality of every feature that ever uses
 * the module.
 *
 * So a row carries the prompt key and version, the model, the provider, token
 * counts, cost, latency, the outcome — and the *count* of what the PII scrubber
 * removed, never what it removed. "Which prompt is expensive, failing or slow"
 * is answerable; "what did this person ask" is not. Confirmed with the user and
 * recorded as a PRD §12 open question.
 *
 * ## Recording never fails the thing it records
 *
 * Both writes swallow. A summary that was produced and then threw because
 * Cassandra was unreachable is a far worse outcome than a missing metric — the
 * rule `AnalyticsEventsService`, `ActivityTrailService` and
 * `IdentityNotifications` all follow.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  AI_EVENT_TYPES,
  type AiCapability,
  type AiProviderName,
  type AiRefusalReason,
  type AiUsage,
  type CurrencyCode,
  type PiiRedactionCounts,
} from '@jeiger/contracts';

import { AnalyticsEventsService } from '../../analytics/analytics-events.service.js';
import { UsageStore, utcDay } from './usage.store.js';

/** What one completed call is recorded as. */
export interface CallRecord {
  readonly promptKey: string;
  readonly promptVersion: number | null;
  readonly capability: AiCapability;
  readonly provider: AiProviderName;
  readonly model: string;
  readonly userId: string | null;
  readonly region: string | null;
  readonly usage: AiUsage;
  readonly costMicros: number;
  readonly currency: CurrencyCode;
  readonly latencyMs: number;
  readonly redactions: PiiRedactionCounts;
  /** Absent on success; a short machine-readable code on failure. */
  readonly error?: string | undefined;
}

/** What one call that never reached a provider is recorded as. */
export interface RefusalRecord {
  readonly promptKey: string;
  readonly reason: AiRefusalReason;
  readonly userId: string | null;
  readonly region: string | null;
  /** `can()`'s own deny reason, when `reason` is `not_entitled`. */
  readonly denyReason?: string | undefined;
}

@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);

  constructor(
    private readonly store: UsageStore,
    private readonly analytics: AnalyticsEventsService,
  ) {}

  /** A call that reached a provider, whether or not the provider answered. */
  async recordCall(record: CallRecord): Promise<void> {
    const failed = record.error !== undefined;

    // The per-account aggregate. This one is awaited and its failure is
    // logged rather than thrown — see the header.
    try {
      await this.store.increment({
        day: utcDay(),
        userId: record.userId,
        promptKey: record.promptKey,
        model: record.model,
        inputTokens: record.usage.inputTokens,
        outputTokens: record.usage.outputTokens,
        costMicros: record.costMicros,
        currency: record.currency,
        failed,
      });
    } catch (error) {
      this.logger.error(
        `could not record AI usage for ${record.promptKey}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }

    // The population stream. `AnalyticsEventsService.record` already swallows.
    await this.analytics.record({
      type: failed ? AI_EVENT_TYPES.error : AI_EVENT_TYPES.completion,
      entityType: 'ai_prompt',
      region: record.region,
      // Every value is a string, because the column is `map<text, text>` and a
      // number the driver stringified would read back as a different type than
      // it was written as.
      properties: {
        promptKey: record.promptKey,
        promptVersion: String(record.promptVersion ?? ''),
        capability: record.capability,
        provider: record.provider,
        model: record.model,
        inputTokens: String(record.usage.inputTokens),
        outputTokens: String(record.usage.outputTokens),
        costMicros: String(record.costMicros),
        currency: record.currency,
        latencyMs: String(record.latencyMs),
        // A count, not what was found. The whole reason this log is safe to
        // keep is that it never holds the text.
        piiRedacted: String(
          Object.values(record.redactions).reduce<number>(
            (total, count) => total + (count ?? 0),
            0,
          ),
        ),
        outcome: failed ? 'error' : 'ok',
        ...(record.error === undefined ? {} : { error: record.error }),
      },
    });
  }

  /**
   * A call that a gate refused before any provider was reached.
   *
   * Recorded, and deliberately **not** counted in `ai_usage_daily`: nothing was
   * spent and nothing was consumed, so counting it would make the error rate on
   * the cost dashboard include people who were correctly told no. The
   * population stream is where "how often is the quota biting" is answerable.
   */
  async recordRefusal(record: RefusalRecord): Promise<void> {
    await this.analytics.record({
      type: AI_EVENT_TYPES.refusal,
      entityType: 'ai_prompt',
      region: record.region,
      properties: {
        promptKey: record.promptKey,
        reason: record.reason,
        ...(record.denyReason === undefined ? {} : { denyReason: record.denyReason }),
      },
    });
  }

  /** How many calls this account has made against one prompt today. */
  callsToday(userId: string | null, promptKey: string): Promise<number> {
    return this.store.callsToday(utcDay(), userId, promptKey);
  }
}
