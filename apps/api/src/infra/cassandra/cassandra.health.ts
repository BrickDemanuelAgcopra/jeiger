/**
 * Readiness for Cassandra (PDD §5.1).
 *
 * Queries `system.local` on the `core` client. One keyspace is enough: the four
 * clients address the same cluster with the same credentials, so a probe per
 * keyspace would multiply the cost of a check the kubelet runs every few
 * seconds without adding a fact.
 *
 * `system.local` rather than a domain table because the domain tables do not
 * exist until later prompts, and a readiness probe that starts failing when a
 * table is renamed is a probe nobody trusts.
 */

import { Injectable } from '@nestjs/common';
import { HealthIndicatorService, type HealthCheckAttempt } from '@nestjs/terminus';

import { STORE_HEALTH_CACHE_MS, STORE_HEALTH_TIMEOUT_MS } from '../health-timeouts.js';
import { CassandraService } from './cassandra.service.js';

@Injectable()
export class CassandraHealthIndicator {
  constructor(
    private readonly cassandra: CassandraService,
    private readonly health: HealthIndicatorService,
  ) {}

  check(): HealthCheckAttempt<'cassandra'> {
    return this.health
      .check('cassandra')
      .attempt(async () => {
        const client = this.cassandra.driverFor('core');
        // `connect()` is idempotent in the driver, so this both reconnects
        // after an outage and is a no-op when the pool is already up.
        await client.connect();
        await client.execute('SELECT release_version FROM system.local', [], { prepare: true });
      })
      .withTimeout(STORE_HEALTH_TIMEOUT_MS)
      .cacheFor(STORE_HEALTH_CACHE_MS);
  }
}
