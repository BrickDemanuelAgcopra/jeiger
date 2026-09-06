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
 *    store indicators (Postgres, Cassandra, Redis, OpenSearch) attach in
 *    TASK-005; a failure here removes the pod from the Service and nothing
 *    more.
 *
 * Both are `@Public()`: kubelet does not carry a bearer token.
 */

import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService, type HealthCheckResult } from '@nestjs/terminus';

import { Public } from '../common/decorators/public.decorator.js';

@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly health: HealthCheckService) {}

  @Public()
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  @HealthCheck()
  ready(): Promise<HealthCheckResult> {
    // Empty until TASK-005 adds the four store indicators. Terminus still
    // returns the `{ status, info, error, details }` envelope, so the shape
    // the probe and the dashboards parse does not change when they land.
    return this.health.check([]);
  }
}
