/**
 * `/api/v1/health/ready` against all four stores — the P05 acceptance criterion.
 *
 * The unit suite asserts the four indicators are wired and that a `down`
 * removes the pod from the Service. This asserts the other half: with real
 * PostgreSQL, Cassandra, Redis and OpenSearch running, every one of them comes
 * back `up` and the probe answers 200.
 *
 * It boots through `createApp` — the same function `main.ts` calls — so the
 * connection settings under test are the ones that ship.
 *
 * It deliberately applies **no schema**: the probes must answer without any
 * middleware reading a table (TASK-108 — `BrandContextMiddleware` reads
 * `feature_flags`, and its probe exclusion never matched the versioned path,
 * so a database outage failed liveness and every pod would have restarted).
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/bootstrap.js';
import type { HealthEnvelope } from '../../src/common/filters/all-exceptions.filter.js';

describe('readiness against real stores', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterAll(async () => {
    await app.close();
  });

  it('reports every store up', async () => {
    const response = await request(server).get('/api/v1/health/ready');
    const body = response.body as HealthEnvelope;

    // Exactly these four keys, each up. A successful probe also carries
    // Terminus's `responseTime` per indicator, so the statuses are compared
    // rather than the whole object — the acceptance criterion is which stores
    // are reported, not what else Terminus chooses to include.
    expect(Object.keys(body.details).toSorted()).toEqual([
      'cassandra',
      'opensearch',
      'postgres',
      'redis',
    ]);
    for (const [name, indicator] of Object.entries(body.details)) {
      expect(indicator.status, `${name} should be up`).toBe('up');
    }
    expect(response.status).toBe(200);
    expect(body.status).toBe('ok');
  });

  it('still answers liveness without touching a store', async () => {
    const response = await request(server).get('/api/v1/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });
});
