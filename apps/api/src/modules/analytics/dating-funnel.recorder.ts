/**
 * The dating funnel, recorded once for both of its readers (P75 · `ANA-1`;
 * feature map §41 "Dating funnels").
 *
 * The `EventFunnelRecorder` shape, deliberately: one call, two writes — the
 * `jeiger.dating.funnel{step}` counter the Grafana dashboard watches over
 * hours, and an `analytics_events` row (`dating_funnel.<step>`) P89's rollups
 * report over months — so the two can never disagree about what happened.
 *
 * **It never throws**: a like that committed and then answered 500 because a
 * metric failed would be retried into `already_swiped`. **No account id**: a
 * swipe row carries no entity at all, a match step carries the match id and a
 * verification step the attempt id — neither is a person, and both are gone
 * with the person's rows on erasure.
 *
 * Here rather than in `modules/dating` because two modules produce steps:
 * `dating` (swipes, matches) and `trust` (verification decisions), and neither
 * may own the other's metric (the P47 rule).
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { metrics, type Counter, type Meter } from '@opentelemetry/api';
import { DATING_FUNNEL_ANALYTICS_PREFIX, type DatingFunnelStep } from '@jeiger/contracts';

import { METER_NAMES, METRICS } from '../../telemetry/metrics.constants.js';
import { AnalyticsEventsService } from './analytics-events.service.js';

export interface DatingFunnelFact {
  /** `match` or `person_verification`; absent for a swipe, which is about two people. */
  readonly entityType?: 'match' | 'person_verification';
  readonly entityId?: string;
  /** The alpha-2 country the request came from, when the producer knows it. */
  readonly region?: string | null;
}

@Injectable()
export class DatingFunnelRecorder {
  private readonly logger = new Logger(DatingFunnelRecorder.name);
  private readonly counter: Counter;

  constructor(
    private readonly analytics: AnalyticsEventsService,
    @Optional() meter: Meter = metrics.getMeter(METER_NAMES.dating),
  ) {
    this.counter = meter.createCounter(METRICS.datingFunnel.name, {
      description:
        'Dating funnel steps (feature map §41): likes, passes, SuperSwipes, Notes, matches, first ' +
        'moves, expiries and the photo/ID verification outcomes.',
    });
  }

  async record(step: DatingFunnelStep, fact: DatingFunnelFact = {}): Promise<void> {
    try {
      this.counter.add(1, { step });
    } catch (error) {
      this.logger.error(
        `could not count ${step}: ` + (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    await this.analytics.record({
      type: `${DATING_FUNNEL_ANALYTICS_PREFIX}${step}`,
      entityType: fact.entityType ?? null,
      entityId: fact.entityId ?? null,
      region: fact.region ?? null,
    });
  }

  /** Several steps of one fact (a SuperSwipe is `liked` and `superswiped`). */
  async recordAll(steps: readonly DatingFunnelStep[], fact: DatingFunnelFact = {}): Promise<void> {
    for (const step of steps) {
      // oxlint-disable-next-line no-await-in-loop -- at most two, and each never throws.
      await this.record(step, fact);
    }
  }
}
