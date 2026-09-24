/**
 * Feature map §2 row 22's third column — "referral analytics" (P87d ·
 * `PROF-6`; ADR-109 §6).
 *
 * The `DatingFunnelRecorder` shape, deliberately: one call, two writes — the
 * `jeiger.profile.referrals{step}` counter a dashboard watches over hours, and
 * an `analytics_events` row (`referral.<step>`) P89's rollups report over
 * months — so the two can never disagree about what happened.
 *
 * ## Here rather than in `modules/analytics`
 *
 * The placement rule the two existing recorders were written under is that a
 * recorder moves to `modules/analytics` once **two** modules produce its
 * steps: `EventFunnelRecorder` is shared by `event` and `costshare`,
 * `DatingFunnelRecorder` by `dating` and `trust`, and neither may own the
 * other's metric (the P47 rule).
 *
 * Every referral step is produced by `ProfileRecommendationService` and by
 * nothing else, so this lives with its one producer. The obvious second
 * producer is `modules/identity` — a registration attributed to a link — and
 * that is a thing `PROF-6` does not ask for and nothing records today (PRD §12
 * q675). If it is ever built, this file moves and its callers do not change.
 *
 * ## It never throws, and it carries no person
 *
 * A link that was minted and then answered 500 because a metric failed would
 * be minted twice. And the `analytics_events` row names the *recommendation*,
 * which goes with the account's rows on erasure — never the sender, the
 * subject or whoever accepted it. `AnalyticsEventsService` writes `user_id`
 * `null` unconditionally, which is the backstop rather than the rule.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { metrics, type Counter, type Meter } from '@opentelemetry/api';
import { REFERRAL_ANALYTICS_PREFIX, type ReferralStep } from '@jeiger/contracts';

import { AnalyticsEventsService } from '../../analytics/analytics-events.service.js';
import { METER_NAMES, METRICS } from '../../../telemetry/metrics.constants.js';

export interface ReferralFact {
  /** The recommendation the step is about. Not a person. */
  readonly recommendationId: string;
  /** The alpha-2 country the request came from, when the producer knows it. */
  readonly region?: string | null;
}

@Injectable()
export class ReferralRecorder {
  private readonly logger = new Logger(ReferralRecorder.name);
  private readonly counter: Counter;

  constructor(
    private readonly analytics: AnalyticsEventsService,
    @Optional() meter: Meter = metrics.getMeter(METER_NAMES.profile),
  ) {
    this.counter = meter.createCounter(METRICS.referralFunnel.name, {
      description:
        'Referral steps (feature map §2 row 22): a profile recommended, its link opened, ' +
        'accepted or turned off by the person who sent it.',
    });
  }

  async record(step: ReferralStep, fact: ReferralFact): Promise<void> {
    try {
      this.counter.add(1, { step });
    } catch (error) {
      this.logger.error(
        `could not count ${step}: ` + (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    await this.analytics.record({
      type: `${REFERRAL_ANALYTICS_PREFIX}${step}`,
      entityType: 'profile_recommendation',
      entityId: fact.recommendationId,
      region: fact.region ?? null,
    });
  }
}
