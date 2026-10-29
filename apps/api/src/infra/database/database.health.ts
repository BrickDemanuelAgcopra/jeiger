/**
 * Readiness for PostgreSQL (PDD §5.1).
 *
 * `SELECT 1` rather than TypeORM's own ping, and via `ensureInitialized()` so
 * the probe is what re-establishes the pool after an outage — a pod that came
 * up before the database did needs *something* to retry, and the thing already
 * running every few seconds is the right thing.
 *
 * The probe takes its connection from the pool itself (a query runner) rather
 * than through `dataSource.query`, so the two halves are timed apart
 * (TASK-169e). A failed probe logs how long getting a connection took — the
 * pool, and when it had none idle, DNS, TCP, TLS and authentication — and how
 * long `SELECT 1` took on it. On 2026-10-29 prod logged ten Postgres readiness
 * timeouts in five hours while the server logged no statement over a second;
 * this line says which half was slow. Durations and the indicator name only:
 * no DSN, host or credentials.
 */

import { Injectable, Logger } from '@nestjs/common';
import { HealthIndicatorService, type HealthCheckAttempt } from '@nestjs/terminus';

import { STORE_HEALTH_CACHE_MS, STORE_HEALTH_TIMEOUT_MS } from '../health-timeouts.js';
import { DatabaseService } from './database.service.js';

/** What a failed probe logs. A phase that had not finished is `null`. */
export interface PostgresProbeTimings {
  readonly indicator: 'postgres';
  /** `ensureInitialized()` plus taking a connection from the pool, in ms. */
  readonly connectMs: number | null;
  /** `SELECT 1` on that connection, in ms. */
  readonly queryMs: number | null;
  /** From the start of the probe to the log line, in ms. */
  readonly elapsedMs: number;
}

/** Whole milliseconds since `from`, a `performance.now()` reading. */
function since(from: number): number {
  return Math.round(performance.now() - from);
}

@Injectable()
export class DatabaseHealthIndicator {
  private readonly logger = new Logger(DatabaseHealthIndicator.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly health: HealthIndicatorService,
  ) {}

  check(): HealthCheckAttempt<'postgres'> {
    return this.health
      .check('postgres')
      .attempt(async ({ signal }) => {
        const start = performance.now();
        let connectMs: number | null = null;
        let queryMs: number | null = null;
        const report = () => {
          const timings: PostgresProbeTimings = {
            indicator: 'postgres',
            connectMs,
            queryMs,
            elapsedMs: since(start),
          };
          this.logger.warn(timings, 'PostgreSQL readiness probe failed');
        };
        // Terminus aborts the signal at the timeout and abandons this attempt,
        // so the timings must be logged then, with whichever phase was still
        // running left `null`. It also aborts it after every attempt that
        // settles, which is why the listener goes before this function returns.
        signal.addEventListener('abort', report, { once: true });

        try {
          const dataSource = await this.database.ensureInitialized();
          const runner = dataSource.createQueryRunner();
          try {
            await runner.connect();
            connectMs = since(start);
            const queryStart = performance.now();
            await runner.query('SELECT 1');
            queryMs = since(queryStart);
          } finally {
            await runner.release();
          }
        } catch (error) {
          // Failed before the timeout. After it, `report` has run already.
          if (!signal.aborted) report();
          throw error;
        } finally {
          signal.removeEventListener('abort', report);
        }
      })
      .withTimeout(STORE_HEALTH_TIMEOUT_MS)
      .cacheFor(STORE_HEALTH_CACHE_MS);
  }
}
