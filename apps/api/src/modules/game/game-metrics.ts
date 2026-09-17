/**
 * The authoritative half of PDD §17's Game row (P60 · `RPS-3`, `RPS-4`).
 *
 * `apps/game` measures what a room sees. This measures what the **game module
 * decided** — cycles, match endings, fallbacks, how late the deadline job ran,
 * and what became of every countdown reminder — which is true whether or not a
 * room was ever open. The Grafana Game dashboard reads both.
 *
 * Recorded through the OpenTelemetry API with the names in
 * `telemetry/metrics.constants.ts`, the `NotificationMetrics` arrangement: a
 * no-op until `telemetry/otel.ts` registers a provider, and a fake meter in a
 * unit test. Every attribute is a closed set; a game id never is one.
 */

import { Injectable, Optional } from '@nestjs/common';
import { metrics, type Counter, type Histogram, type Meter } from '@opentelemetry/api';
import type { RpsCycleResolution, RpsFallbackReason } from '@jeiger/contracts';

import { METER_NAMES, METRICS } from '../../telemetry/metrics.constants.js';

export type MatchEnding = 'decided' | 'forfeit' | 'cancelled' | 'fallback';

export type ReminderOutcome =
  'scheduled' | 'cancelled' | 'sent' | 'skipped_committed' | 'skipped_stale';

@Injectable()
export class GameMetrics {
  private readonly cycles: Counter;
  private readonly endings: Counter;
  private readonly fallbacks: Counter;
  private readonly lag: Histogram;
  private readonly reminders: Counter;

  constructor(@Optional() meter: Meter = metrics.getMeter(METER_NAMES.game)) {
    this.cycles = meter.createCounter(METRICS.gameCyclesResolved.name, {
      description: 'RPS cycles resolved by the game module, by resolution kind.',
    });
    this.endings = meter.createCounter(METRICS.gameMatchesEnded.name, {
      description: 'RPS matches that reached a terminal state, by how.',
    });
    this.fallbacks = meter.createCounter(METRICS.gameFallbacks.name, {
      description: 'Games that fell back to FIFTY_FIFTY (PDD §9.2), by reason.',
    });
    this.lag = meter.createHistogram(METRICS.gameDeadlineLag.name, {
      description: 'Seconds between a cycle closes_at and the deadline job deciding it.',
      unit: METRICS.gameDeadlineLag.unit,
    });
    this.reminders = meter.createCounter(METRICS.gameReminders.name, {
      description: 'RPS countdown reminder jobs, by what became of them.',
    });
  }

  cycleResolved(kind: RpsCycleResolution['kind']): void {
    this.cycles.add(1, { kind });
  }

  matchEnded(outcome: MatchEnding): void {
    this.endings.add(1, { outcome });
  }

  fellBack(reason: RpsFallbackReason): void {
    this.fallbacks.add(1, { reason });
    this.endings.add(1, { outcome: 'fallback' });
  }

  /** Never negative: a job that ran early decides nothing and is not recorded. */
  deadlineLag(seconds: number, outcome: 'decided' | 'fell_back'): void {
    this.lag.record(Math.max(0, seconds), { outcome });
  }

  reminder(outcome: ReminderOutcome, count = 1): void {
    if (count > 0) this.reminders.add(count, { outcome });
  }
}
