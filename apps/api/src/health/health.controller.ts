/**
 * Kubernetes probes (PDD §16).
 *
 * The two answer different questions and must not be conflated:
 *
 *  - **`/health/live`** — is this process still the thing it was started as?
 *    It deliberately checks *nothing external*. A liveness probe that touches
 *    the database turns a database blip into a rolling restart of every pod,
 *    which is how a brief outage becomes a long one.
 *  - **`/health/ready`** — can it serve traffic right now? This is where the
 *    four store indicators attach; a failure here removes the pod from the
 *    Service and nothing more. It is also what re-establishes a connection
 *    after an outage: `DatabaseHealthIndicator` goes through
 *    `ensureInitialized()`, so the probe already running every few seconds is
 *    the thing that retries.
 *
 * Object storage is deliberately absent. S3 being unreachable degrades media
 * upload and delivery; it does not stop the feed, event or game endpoints, and
 * pulling every pod out of the Service over it would turn a media outage into
 * a total one.
 *
 * Both are `@Public()`: kubelet does not carry a bearer token.
 */

import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService, type HealthCheckResult } from '@nestjs/terminus';

import { Public } from '../common/decorators/public.decorator.js';
import { CassandraHealthIndicator } from '../infra/cassandra/cassandra.health.js';
import { DatabaseHealthIndicator } from '../infra/database/database.health.js';
import { OpenSearchHealthIndicator } from '../infra/opensearch/opensearch.health.js';
import { RedisHealthIndicator } from '../infra/redis/redis.health.js';

@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly postgres: DatabaseHealthIndicator,
    private readonly cassandra: CassandraHealthIndicator,
    private readonly redis: RedisHealthIndicator,
    private readonly opensearch: OpenSearchHealthIndicator,
  ) {}

  @Public()
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  @HealthCheck()
  ready(): Promise<HealthCheckResult> {
    // Terminus runs these concurrently, so the probe costs one round-trip's
    // latency rather than four.
    return this.health.check([
      () => this.postgres.check(),
      () => this.cassandra.check(),
      () => this.redis.check(),
      () => this.opensearch.check(),
    ]);
  }
}
