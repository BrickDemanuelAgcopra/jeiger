/**
 * The cross-cutting configuration, exercised through a real HTTP server.
 *
 * These are the TASK-004 acceptance criteria: the app boots, `/api/v1/health/live`
 * answers 200, Swagger is served, an unknown DTO field is rejected with field
 * errors, and a route without `@Public()` is refused.
 *
 * It boots through `createApp` — the same function `main.ts` calls — so what is
 * asserted here is the configuration that actually ships, not a re-assembly of
 * it that could drift.
 */

import { ErrorEnvelopeSchema } from '@jeiger/contracts';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp, SWAGGER_PATH } from '../src/bootstrap.js';
import type { HealthEnvelope } from '../src/common/filters/all-exceptions.filter.js';
import { ProbeAppModule } from './support/probe.module.js';

describe('apps/api global configuration', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];

  beforeAll(async () => {
    app = await createApp(ProbeAppModule);
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterAll(async () => {
    await app.close();
  });

  describe('health (PDD §16)', () => {
    it('answers liveness with 200 and no external dependency', async () => {
      const response = await request(server).get('/api/v1/health/live');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'ok' });
    });

    it('reports all four stores and maps their statuses onto the response code', async () => {
      // Whether the four stores answer depends on whether the developer has
      // `pnpm infra:up` running, so the assertion is on the two things that are
      // true either way: every store is named, and a single `down` is what
      // takes the pod out of the Service. That the app *booted at all* without
      // its stores is the other half — a store outage must not crash-loop a
      // pod. The integration suite asserts all four come back `up`.
      const response = await request(server).get('/api/v1/health/ready');
      const body = response.body as HealthEnvelope;

      expect(Object.keys(body.details).toSorted()).toEqual([
        'cassandra',
        'opensearch',
        'postgres',
        'redis',
      ]);

      const anyDown = Object.values(body.details).some(({ status }) => status === 'down');
      expect(response.status).toBe(anyDown ? 503 : 200);
      expect(body.status).toBe(anyDown ? 'error' : 'ok');
    });
  });

  describe('URI versioning (PDD §14)', () => {
    it('serves only the versioned path', async () => {
      const response = await request(server).get('/api/health/live');

      expect(response.status).toBe(404);
    });
  });

  describe('validation', () => {
    it('rejects a property no DTO declares, with field errors', async () => {
      const response = await request(server)
        .post('/api/v1/probe/echo')
        .send({ email: 'a@b.com', participants: [], isAdmin: true });

      expect(response.status).toBe(400);

      const envelope = ErrorEnvelopeSchema.parse(response.body);
      expect(envelope.code).toBe('validation_failed');
      expect(envelope.fieldErrors).toContainEqual(
        expect.objectContaining({ path: 'isAdmin', code: 'whitelistValidation' }),
      );
    });

    it('reports a nested failure at its dotted path', async () => {
      const response = await request(server)
        .post('/api/v1/probe/echo')
        .send({ email: 'not-an-email', participants: [{ name: 'Ada', sharePct: 250 }] });

      expect(response.status).toBe(400);

      const envelope = ErrorEnvelopeSchema.parse(response.body);
      const paths = envelope.fieldErrors.map((error) => error.path);
      expect(paths).toContain('email');
      // PDD §8.3: the apportionment form highlights the offending participant row.
      expect(paths).toContain('participants.0.sharePct');
    });

    it('accepts a payload the DTO does declare', async () => {
      const response = await request(server)
        .post('/api/v1/probe/echo')
        .send({ email: 'ada@example.com', participants: [{ name: 'Ada', sharePct: 50 }] });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ ok: true, email: 'ada@example.com' });
    });
  });

  describe('authentication is deny-by-default', () => {
    it('refuses a route that does not carry @Public()', async () => {
      const response = await request(server).get('/api/v1/probe/protected');

      expect(response.status).toBe(401);
      expect(ErrorEnvelopeSchema.parse(response.body).code).toBe('unauthenticated');
    });
  });

  describe('caching (TASK-109a2, ASVS 8.1.1)', () => {
    it('marks a response to a credentialed request no-store, before any guard', async () => {
      const response = await request(server)
        .get('/api/v1/probe/protected')
        .set('Authorization', 'Bearer not-a-real-token');

      expect(response.status).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store, private');
    });

    it('leaves an anonymous response alone', async () => {
      const response = await request(server).get('/api/v1/health/live');

      expect(response.headers['cache-control']).toBeUndefined();
    });
  });

  describe('error envelope', () => {
    it('never discloses an unmapped error', async () => {
      const response = await request(server).get('/api/v1/probe/boom');

      expect(response.status).toBe(500);

      const envelope = ErrorEnvelopeSchema.parse(response.body);
      expect(envelope.code).toBe('internal_error');
      expect(JSON.stringify(envelope)).not.toContain('postgres://');
    });

    it('answers an unknown path under the prefix with the envelope', async () => {
      const response = await request(server).get('/api/v1/no-such-thing');

      expect(response.status).toBe(404);
      expect(ErrorEnvelopeSchema.parse(response.body).code).toBe('not_found');
    });

    it('answers an unknown path outside the prefix with the envelope', async () => {
      const response = await request(server).get('/no-such-thing');

      expect(response.status).toBe(404);
      expect(ErrorEnvelopeSchema.parse(response.body).code).toBe('not_found');
    });
  });

  describe('request correlation (PDD §17)', () => {
    it('generates a request id and echoes it', async () => {
      const response = await request(server).get('/api/v1/health/live');

      expect(response.headers['x-request-id']).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
      );
    });

    it('honours a well-formed inbound request id', async () => {
      const response = await request(server)
        .get('/api/v1/health/live')
        .set('x-request-id', 'checkout-attempt-9f2a');

      expect(response.headers['x-request-id']).toBe('checkout-attempt-9f2a');
    });

    it('replaces an inbound request id that could poison a log line', async () => {
      const response = await request(server)
        .get('/api/v1/health/live')
        .set('x-request-id', 'bad id","level":60,"msg":"pwned');

      expect(response.headers['x-request-id']).not.toContain('pwned');
    });

    it('carries the request id into the error envelope', async () => {
      const response = await request(server)
        .get('/api/v1/probe/protected')
        .set('x-request-id', 'correlate-me-0001');

      expect(ErrorEnvelopeSchema.parse(response.body).requestId).toBe('correlate-me-0001');
    });
  });

  describe('security headers and CORS', () => {
    it('sets the helmet headers', async () => {
      const response = await request(server).get('/api/v1/health/live');

      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['strict-transport-security']).toContain('max-age=');
      expect(response.headers['x-powered-by']).toBeUndefined();
    });

    it('reflects an allow-listed origin and never a wildcard', async () => {
      const allowed = await request(server)
        .get('/api/v1/health/live')
        .set('Origin', 'http://localhost:3000');

      expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');

      const denied = await request(server)
        .get('/api/v1/health/live')
        .set('Origin', 'https://evil.example');

      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('rate limiting', () => {
    it('advertises the default bucket on every response', async () => {
      const response = await request(server).get('/api/v1/health/live');

      expect(response.headers['x-ratelimit-limit']).toBe('300');
    });
  });

  describe('OpenAPI', () => {
    it('serves the schema outside production', async () => {
      const ui = await request(server).get(`/${SWAGGER_PATH}`);
      expect(ui.status).toBe(200);

      const schema = await request(server).get(`/${SWAGGER_PATH}-json`);
      expect(schema.status).toBe(200);
      expect(schema.body.paths).toHaveProperty('/api/v1/health/live');
    });
  });
});
