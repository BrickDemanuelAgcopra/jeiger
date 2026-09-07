/**
 * Readiness for PostgreSQL (PDD §5.1).
 *
 * `SELECT 1` rather than TypeORM's own ping, and via `ensureInitialized()` so
 * the probe is what re-establishes the pool after an outage — a pod that came
 * up before the database did needs *something* to retry, and the thing already
 * running every few seconds is the right thing.
 */

import { Injectable } from '@nestjs/common';
import { HealthIndicatorService, type HealthCheckAttempt } from '@nestjs/terminus';

import { STORE_HEALTH_CACHE_MS, STORE_HEALTH_TIMEOUT_MS } from '../health-timeouts.js';
import { DatabaseService } from './database.service.js';

@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly database: DatabaseService,
    private readonly health: HealthIndicatorService,
  ) {}

  check(): HealthCheckAttempt<'postgres'> {
    return this.health
      .check('postgres')
      .attempt(async () => {
        const dataSource = await this.database.ensureInitialized();
        await dataSource.query('SELECT 1');
      })
      .withTimeout(STORE_HEALTH_TIMEOUT_MS)
      .cacheFor(STORE_HEALTH_CACHE_MS);
  }
}
