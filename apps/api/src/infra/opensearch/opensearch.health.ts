/**
 * Readiness for OpenSearch (PDD §5.1).
 *
 * `cluster.health` rather than `ping`, because a cluster that answers TCP while
 * every shard is unassigned is not a cluster search works against. `red` is
 * reported as down; `yellow` — unreplicated but serving, which is the normal
 * steady state of a single-node local and CI cluster — is not.
 */

import { Injectable } from '@nestjs/common';
import { HealthIndicatorService, type HealthCheckAttempt } from '@nestjs/terminus';

import { STORE_HEALTH_CACHE_MS, STORE_HEALTH_TIMEOUT_MS } from '../health-timeouts.js';
import { OpenSearchService } from './opensearch.service.js';

@Injectable()
export class OpenSearchHealthIndicator {
  constructor(
    private readonly opensearch: OpenSearchService,
    private readonly health: HealthIndicatorService,
  ) {}

  check(): HealthCheckAttempt<'opensearch'> {
    return this.health
      .check('opensearch')
      .attempt(async () => {
        const response = await this.opensearch.client.cluster.health();
        const status = response.body.status;
        if (status === 'red') {
          throw new Error('Cluster health is red: shards are unassigned.');
        }
        return { clusterStatus: status };
      })
      .withTimeout(STORE_HEALTH_TIMEOUT_MS)
      .cacheFor(STORE_HEALTH_CACHE_MS);
  }
}
