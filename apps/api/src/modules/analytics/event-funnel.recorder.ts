/**
 * PDD §17's Event funnel, recorded once for both of its readers (P47 · `CS-6`).
 *
 * > "Event funnel | created → sent → accepted → confirmed, counter-proposal
 * > rounds, expiry rate" — PDD §17
 *
 * One call, two writes: the `jeiger.event.funnel` counter that the Grafana
 * dashboard watches over hours, and an `analytics_events` row
 * (`event_funnel.<step>`) that P89's rollups report over months. P40's note on
 * the placeholder panel said the two are separate and should not be merged;
 * they are written together here so they can never disagree about what
 * happened.
 *
 * **It never throws** — the `AnalyticsEventsService.record` rule: a confirmed
 * event that then answered 500 because a metric failed would be retried into an
 * illegal transition. **No account id**: the row carries the event id and the
 * step's bounded properties; the counter carries neither.
 *
 * Here rather than in `modules/costshare` because two modules produce steps:
 * `event` creates (`created`), `costshare` negotiates (everything else).
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { metrics, type Counter, type Meter } from '@opentelemetry/api';
import type { CostShareEventType, EventFunnelStep } from '@jeiger/contracts';

import { METER_NAMES, METRICS } from '../../telemetry/metrics.constants.js';
import { AnalyticsEventsService } from './analytics-events.service.js';

export interface FunnelFact {
  readonly eventId: string;
  readonly eventType: CostShareEventType;
  /** String values only (`analytics_events.properties` is `map<text, text>`). */
  readonly properties?: Readonly<Record<string, string>>;
}

export const FUNNEL_ANALYTICS_PREFIX = 'event_funnel.';

@Injectable()
export class EventFunnelRecorder {
  private readonly logger = new Logger(EventFunnelRecorder.name);
  private readonly counter: Counter;

  constructor(
    private readonly analytics: AnalyticsEventsService,
    @Optional() meter: Meter = metrics.getMeter(METER_NAMES.event),
  ) {
    this.counter = meter.createCounter(METRICS.eventFunnel.name, {
      description:
        'Event funnel steps (PDD §17): created, sent, accepted, confirmed, counter-proposal ' +
        'rounds and their outcomes, and expiry — by cost-share event type.',
    });
  }

  async record(step: EventFunnelStep, fact: FunnelFact): Promise<void> {
    try {
      this.counter.add(1, { step, event_type: fact.eventType });
    } catch (error) {
      this.logger.error(
        `could not count ${step}: ` + (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    await this.analytics.record({
      type: `${FUNNEL_ANALYTICS_PREFIX}${step}`,
      entityType: 'event',
      entityId: fact.eventId,
      properties: { eventType: fact.eventType, ...fact.properties },
    });
  }
}
