/**
 * A `Meter` that remembers what it was told.
 *
 * P09 wrote this for the notification counters and kept it in
 * `test/modules/notification/support/fakes.ts`. P40 added four more instrumented
 * places — HTTP, the `can()` pipeline, the BullMQ exporter and the commerce
 * webhooks — so it moved here and grew observable gauges; the notification
 * fakes re-export it, so every existing import still resolves.
 *
 * The observable half is the part that needed writing. An observable gauge
 * records nothing when it is created: the SDK calls back at collection time, and
 * `QueueMetrics` registers **one batch callback** for six instruments. So a fake
 * that only captured `createObservableGauge` would observe an empty list for
 * ever. {@link collect} is what a test uses instead — it invokes the registered
 * batch callbacks exactly as a `PeriodicExportingMetricReader` would, and
 * returns what they observed.
 */

import type {
  BatchObservableCallback,
  BatchObservableResult,
  Counter,
  Histogram,
  Meter,
  MetricAttributes,
  Observable,
} from '@opentelemetry/api';

/** One `add`, `record` or `observe`, as the fake saw it. */
export interface RecordedMeasurement {
  readonly name: string;
  readonly value: number;
  readonly attributes: Record<string, unknown>;
}

export class FakeMeter implements Pick<Meter, 'createCounter' | 'createHistogram'> {
  /** Counter `add` calls, in order. */
  readonly added: RecordedMeasurement[] = [];
  /** Histogram `record` calls, in order. */
  readonly recorded: RecordedMeasurement[] = [];
  /** Instrument names created as observable gauges, in order. */
  readonly observables: string[] = [];

  /** Batch callbacks registered with {@link addBatchObservableCallback}. */
  private readonly batchCallbacks = new Set<BatchObservableCallback>();
  /** Observable instrument → the name it was created with. */
  private readonly observableNames = new Map<Observable, string>();

  createCounter(name: string): Counter {
    return {
      add: (value: number, attributes?: Record<string, unknown>) => {
        this.added.push({ name, value, attributes: attributes ?? {} });
      },
    } as unknown as Counter;
  }

  createHistogram(name: string): Histogram {
    return {
      record: (value: number, attributes?: Record<string, unknown>) => {
        this.recorded.push({ name, value, attributes: attributes ?? {} });
      },
    } as unknown as Histogram;
  }

  createObservableGauge(name: string): Observable {
    this.observables.push(name);
    const instrument = {
      addCallback: () => undefined,
      removeCallback: () => undefined,
    } as unknown as Observable;
    this.observableNames.set(instrument, name);
    return instrument;
  }

  addBatchObservableCallback(callback: BatchObservableCallback): void {
    this.batchCallbacks.add(callback);
  }

  removeBatchObservableCallback(callback: BatchObservableCallback): void {
    this.batchCallbacks.delete(callback);
  }

  /**
   * Do what the metric reader does: ask every registered batch callback for the
   * current values, and return what each one observed.
   *
   * Names come from {@link createObservableGauge}, so an assertion reads
   * `jeiger.queue.waiting` rather than referring to an opaque instrument handle.
   */
  async collect(): Promise<readonly RecordedMeasurement[]> {
    const observed: RecordedMeasurement[] = [];
    const result: BatchObservableResult = {
      observe: (instrument: Observable, value: number, attributes?: MetricAttributes) => {
        observed.push({
          name: this.observableNames.get(instrument) ?? 'unregistered-instrument',
          value,
          attributes: attributes ?? {},
        });
      },
    } as BatchObservableResult;

    for (const callback of this.batchCallbacks) {
      // Sequential: a callback may hit a fake store, and the point of the helper
      // is to reproduce the reader's behaviour, which awaits each in turn.
      // oxlint-disable-next-line no-await-in-loop
      await callback(result);
    }
    return observed;
  }

  /** How many batch callbacks are registered. Asserted by the shutdown test. */
  get batchCallbackCount(): number {
    return this.batchCallbacks.size;
  }

  /* The rest of `Meter`, for the shapes nothing in this codebase creates. */
  createUpDownCounter = this.createCounter.bind(this);
  createGauge = this.createHistogram.bind(this);
  createObservableCounter = (): never => {
    throw new Error('not used');
  };
  createObservableUpDownCounter = (): never => {
    throw new Error('not used');
  };
}
