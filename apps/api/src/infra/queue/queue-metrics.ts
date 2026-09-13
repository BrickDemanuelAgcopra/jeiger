/**
 * The BullMQ exporter — PDD §17's Queues row ("BullMQ depth/age per queue") and
 * the alert "queue age > 5 min" (P40 · TASK-040).
 *
 * ## Why this is in the application and not a sidecar
 *
 * `infra/helm/jeiger/templates/scaledobject.yaml` records why KEDA reads Redis
 * directly rather than going through Prometheus: *"an exporter publishing BullMQ
 * depth … does not exist at all"*. There is no maintained one. A BullMQ queue is
 * not one Redis key — it is a list, three sorted sets, a hash per job and a key
 * prefix — and the only thing that knows how to read that correctly is the
 * BullMQ client this process already holds. A generic Redis exporter would have
 * to re-implement `getJobCounts`, and it would be wrong the next time the
 * library changes its key layout.
 *
 * ## Observable gauges, one batch callback
 *
 * A depth is a level, not an accumulation, so it is read when Prometheus asks
 * rather than pushed when something happens. All six instruments share a single
 * {@link Meter.addBatchObservableCallback}, which matters: without it the SDK
 * would invoke six callbacks per collection and each would have to query Redis
 * again — 21 queues × 6 = 126 round trips every 30 seconds. One callback issues
 * one `getJobCounts` per queue plus one range read, and those go down a pipeline.
 *
 * ## Who runs it
 *
 * `api-worker` only — see `queue-metrics.module.ts`. The numbers describe the
 * *queues*, not the process, so every replica reporting them would be the same
 * series many times over. With `api-worker` at two replicas in production there
 * are still two, distinguished by `service.instance.id`, so the dashboards
 * aggregate with `max by (queue)` rather than `sum`. That is written on the
 * panels, and the alternative is leader election for a gauge.
 *
 * ## What "age" means, precisely
 *
 * Not "now minus the oldest job's creation time". Two of these queues are
 * *supposed* to hold jobs that are not due yet — `billing` is delayed by
 * `billing.dunning_schedule_hours`, `product-stats` by its debounce — so an age
 * that counted intended waiting would page somebody every night for a dunning
 * retry scheduled for Thursday. It is the time since the job at the head of the
 * FIFO became **eligible**: `max(timestamp + delay, processedOn)`, floored at
 * zero. A retried job counts from its last attempt, not from the day it was
 * created.
 *
 * The head of the FIFO is the tail of the Redis list, not its head: BullMQ adds
 * with `LPUSH` and consumes with `RPOPLPUSH` (`addStandardJob-9.lua`,
 * `moveToActive-11.lua`), so index `-1` is the job a worker will pick up next.
 * That is also the right job to ask about — "how long has the next thing been
 * waiting" is the question a backlog alert is really asking.
 */

import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  metrics,
  type BatchObservableResult,
  type Meter,
  type Observable,
} from '@opentelemetry/api';

import { METER_NAMES, METRICS } from '../../telemetry/metrics.constants.js';
import { deadLetterQueueName, QUEUE_NAMES, type QueueName } from './queue.constants.js';
import { QueueService } from './queue.service.js';

/** The job states counted, in the order `getJobCounts` is asked for them. */
const COUNTED_STATES = ['waiting', 'active', 'delayed', 'failed'] as const;

/** One queue's numbers, as a single collection sees them. */
interface QueueSnapshot {
  readonly queue: string;
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  readonly deadLetter: number;
  /** Seconds the head-of-FIFO job has been eligible. `0` when nothing waits. */
  readonly oldestWaitingAgeSeconds: number;
}

@Injectable()
export class QueueMetrics implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueMetrics.name);
  private readonly meter: Meter;
  private readonly instruments: readonly Observable[];
  private readonly callback: (result: BatchObservableResult) => Promise<void>;

  /**
   * @param meter injected by the tests. `@Optional()` is what makes the default
   * reachable — a `Meter` is an interface with no injection token, so without it
   * Nest would refuse to build this provider rather than fall through to the
   * global API meter (which is itself a no-op until `telemetry/otel.ts` has
   * registered a provider). The same arrangement `NotificationMetrics` uses.
   */
  constructor(
    private readonly queues: QueueService,
    @Optional() meter: Meter = metrics.getMeter(METER_NAMES.queue),
  ) {
    this.meter = meter;

    const waiting = meter.createObservableGauge(METRICS.queueWaiting.name, {
      description: 'Jobs that have arrived and nobody has started.',
    });
    const active = meter.createObservableGauge(METRICS.queueActive.name, {
      description: 'Jobs a worker is running right now.',
    });
    const delayed = meter.createObservableGauge(METRICS.queueDelayed.name, {
      description:
        'Jobs scheduled for later. A large number here is normal on `billing` and ' +
        '`product-stats` and is never on its own a backlog.',
    });
    const failed = meter.createObservableGauge(METRICS.queueFailed.name, {
      description: 'Jobs in BullMQ’s failed set, which `removeOnFail` trims.',
    });
    const deadLetter = meter.createObservableGauge(METRICS.queueDeadLetter.name, {
      description:
        'Jobs that exhausted every attempt. Expected to be zero: a settlement or a ' +
        'notification that never happened is evidence somebody has to look at.',
    });
    const oldestAge = meter.createObservableGauge(METRICS.queueOldestWaitingAge.name, {
      unit: METRICS.queueOldestWaitingAge.unit,
      description:
        'Seconds since the head-of-FIFO job became eligible. Excludes an intended ' +
        'delay, so a scheduled job does not read as a backlog.',
    });

    this.instruments = [waiting, active, delayed, failed, deadLetter, oldestAge];
    this.callback = async (result: BatchObservableResult): Promise<void> => {
      for (const snapshot of await this.collect()) {
        const attributes = { queue: snapshot.queue };
        result.observe(waiting, snapshot.waiting, attributes);
        result.observe(active, snapshot.active, attributes);
        result.observe(delayed, snapshot.delayed, attributes);
        result.observe(failed, snapshot.failed, attributes);
        result.observe(deadLetter, snapshot.deadLetter, attributes);
        result.observe(oldestAge, snapshot.oldestWaitingAgeSeconds, attributes);
      }
    };
  }

  onModuleInit(): void {
    this.meter.addBatchObservableCallback(this.callback, [...this.instruments]);
  }

  /**
   * Removed on shutdown, so a `Test.createTestingModule` that closes does not
   * leave a callback holding a `QueueService` whose connection is gone — which
   * on the next collection is an unhandled rejection in an unrelated test.
   */
  onModuleDestroy(): void {
    this.meter.removeBatchObservableCallback(this.callback, [...this.instruments]);
  }

  /**
   * One collection's worth of numbers for every queue.
   *
   * `allSettled`, and a queue that throws is *omitted* rather than reported as
   * zero. Zero is a claim — "this queue is empty" — and an unreachable Redis is
   * not evidence of an empty queue; a gap in the series is, and Grafana draws a
   * gap. The `queue age > 5 min` alert is `for: 5m` over the same series, so a
   * gap cannot fire it either.
   */
  async collect(): Promise<readonly QueueSnapshot[]> {
    const now = Date.now();
    const results = await Promise.allSettled(
      QUEUE_NAMES.map(async (queue) => this.snapshot(queue, now)),
    );

    const snapshots: QueueSnapshot[] = [];
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        snapshots.push(result.value);
        continue;
      }
      this.logger.warn(
        `queue metrics unavailable for ${QUEUE_NAMES[index] ?? 'unknown'}: ${messageOf(result.reason)}`,
      );
    }
    return snapshots;
  }

  private async snapshot(queue: QueueName, now: number): Promise<QueueSnapshot> {
    const main = this.queues.queueFor(queue);
    const dead = this.queues.queueFor(deadLetterQueueName(queue));

    const [counts, deadCounts, head] = await Promise.all([
      main.getJobCounts(...COUNTED_STATES),
      dead.getJobCounts('waiting'),
      // `-1, -1` is the tail of the `wait` list, which is the next job out. See
      // the header for why that is not index 0.
      main.getJobs(['waiting'], -1, -1),
    ]);

    return {
      queue,
      waiting: counts['waiting'] ?? 0,
      active: counts['active'] ?? 0,
      delayed: counts['delayed'] ?? 0,
      failed: counts['failed'] ?? 0,
      deadLetter: deadCounts['waiting'] ?? 0,
      oldestWaitingAgeSeconds: ageSecondsOf(head[0], now),
    };
  }
}

/** The eligibility rule from the header, as one expression. */
function ageSecondsOf(
  job: { timestamp: number; delay: number; processedOn?: number | undefined } | undefined,
  now: number,
): number {
  if (job === undefined) return 0;
  const eligibleAt = Math.max(job.timestamp + (job.delay || 0), job.processedOn ?? 0);
  return Math.max(0, Math.round((now - eligibleAt) / 1000));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
