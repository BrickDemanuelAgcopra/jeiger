/**
 * "Emit metrics (delivery success by provider)" — the P09 prompt, PDD §17.
 *
 * Three instruments, all recorded through the OpenTelemetry **API** rather than
 * a provider of this module's own. That matters: `@opentelemetry/api` is a no-op
 * until a `MeterProvider` is registered, and the one that exports to the
 * collector is installed in `telemetry/otel.ts` before the app is imported — the
 * same arrangement tracing already uses. So this file has no configuration, no
 * exporter and no lifecycle, and a unit test can read the counters through a
 * fake meter without a collector.
 *
 * **Attributes are bounded on purpose.** Every one of them is drawn from a
 * closed set — channel, provider, outcome, template key from the catalogue — so
 * the cardinality of the time series is the product of four small numbers. A
 * recipient id or an error message as an attribute would make one series per
 * user; that belongs in the log line, which is where it is.
 *
 * **P40 moved the three names into `telemetry/metrics.constants.ts`.** The
 * strings are unchanged; what changed is that a Grafana panel referencing one of
 * them now fails a unit test if the instrument here is renamed
 * (`test/infra/observability.test.ts`). A dashboard cannot notice a missing
 * metric — it draws an empty graph, and an empty graph reads as "quiet".
 */

import { Injectable, Optional } from '@nestjs/common';
import { metrics, type Counter, type Histogram, type Meter } from '@opentelemetry/api';

import { METRICS } from '../../telemetry/metrics.constants.js';
import { NOTIFICATION_METER_NAME } from './notification.constants.js';

/** The attributes every delivery records. */
export interface DeliveryAttributes {
  readonly channel: string;
  readonly provider: string;
  readonly outcome: string;
  readonly template: string;
}

@Injectable()
export class NotificationMetrics {
  private readonly deliveries: Counter;
  private readonly triggers: Counter;
  private readonly latency: Histogram;

  /**
   * @param meter injected by the tests. Defaults to the global API meter, which
   * is a no-op until `telemetry/otel.ts` registers a provider — so a process
   * without telemetry still runs, it just records nothing.
   *
   * `@Optional()` is what makes the default reachable: Nest resolves every
   * constructor parameter from the emitted metadata, and a `Meter` is an
   * interface with no token, so without it the container would refuse to build
   * this provider rather than falling through to the default.
   */
  constructor(@Optional() meter: Meter = metrics.getMeter(NOTIFICATION_METER_NAME)) {
    this.deliveries = meter.createCounter(METRICS.notificationDeliveries.name, {
      description:
        'Delivery attempts by channel, provider and outcome. "Delivery success by provider" is ' +
        'this counter filtered to outcome=sent.',
    });
    this.triggers = meter.createCounter(METRICS.notificationTriggers.name, {
      description: 'Triggers accepted, by template and by how many channel jobs they produced.',
    });
    this.latency = meter.createHistogram(METRICS.notificationProviderDuration.name, {
      description: 'Time one provider call took.',
      unit: METRICS.notificationProviderDuration.unit,
    });
  }

  /** One delivery attempt reached a terminal outcome. */
  recordDelivery(attributes: DeliveryAttributes): void {
    this.deliveries.add(1, { ...attributes });
  }

  /** A trigger was accepted and fanned out. */
  recordTrigger(template: string, enqueued: number): void {
    this.triggers.add(1, { template, enqueued: String(enqueued) });
  }

  /** How long the provider call itself took, successful or not. */
  recordProviderDuration(
    milliseconds: number,
    attributes: Pick<DeliveryAttributes, 'channel' | 'provider' | 'outcome'>,
  ): void {
    this.latency.record(milliseconds, { ...attributes });
  }
}
