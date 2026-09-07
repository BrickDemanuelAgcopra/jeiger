/**
 * `/admin/flags` and `/flags/evaluate` through a real HTTP server and a real
 * OpenAPI document.
 *
 * Boots the same `createApp` that `main.ts` calls rather than a re-assembly of
 * it, because the three things established here cannot be seen from a unit test:
 *
 *  - the routes exist at the versioned prefix, and Swagger documents them;
 *  - the admin routes are **closed** — the global `JwtAuthGuard` refuses first
 *    and `AdminGuard` refuses after it, so no admin route added between here and
 *    P13 is reachable;
 *  - `/flags/evaluate` is reachable **without** a token, which it has to be:
 *    the masonry home feed is gated by `masonry_home_v2` and is the landing page
 *    for signed-out visitors.
 *
 * The evaluate request reaches the controller and then the database, which is
 * not running here — so the assertion is that it gets *past the guards*, not
 * that it returns flags. The full path with a real PostgreSQL is
 * `test/integration/flags.integration.test.ts`.
 */

import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../../src/bootstrap.js';

describe('flag routes', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let document: OpenAPIObject;

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer() as Parameters<typeof request>[0];
    document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  });

  afterAll(async () => {
    await app.close();
  });

  describe('OpenAPI', () => {
    it('documents all four admin operations at the versioned path', () => {
      expect(Object.keys(document.paths)).toEqual(
        expect.arrayContaining(['/api/v1/admin/flags', '/api/v1/admin/flags/{key}']),
      );

      expect(Object.keys(document.paths['/api/v1/admin/flags'] ?? {})).toEqual(['get']);
      expect(Object.keys(document.paths['/api/v1/admin/flags/{key}'] ?? {}).toSorted()).toEqual([
        'delete',
        'get',
        'put',
      ]);
    });

    it('documents the two ways an admin caller is refused', () => {
      // `@AdminOnly()` attaches these, so a route that forgot the decorator is
      // visible in the schema as one missing its 401/403.
      const put = document.paths['/api/v1/admin/flags/{key}']?.put;
      expect(Object.keys(put?.responses ?? {})).toEqual(expect.arrayContaining(['401', '403']));
    });

    it('describes the write body as a state plus an optional rollout and rule', () => {
      const schema = document.components?.schemas?.['SetFlagDto'] as
        { properties: Record<string, unknown>; required?: string[] } | undefined;

      expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
        'rolloutPct',
        'state',
        'targeting',
      ]);
      expect(schema?.required).toEqual(['state']);
    });

    it('documents /flags/evaluate', () => {
      expect(Object.keys(document.paths['/api/v1/flags/evaluate'] ?? {})).toEqual(['get']);
    });

    it('describes the evaluate response as booleans only (acceptance)', () => {
      // The published contract, not just the runtime body: a client generated
      // from this document cannot even name a targeting field.
      const schema = document.components?.schemas?.['FlagEvaluationResponse'] as
        { properties: Record<string, { additionalProperties?: { type?: string } }> } | undefined;

      expect(Object.keys(schema?.properties ?? {})).toEqual(['flags']);
      expect(schema?.properties?.['flags']?.additionalProperties).toEqual({ type: 'boolean' });
    });

    it('offers the caller only a platform and a device', () => {
      // Everything else a flag targets comes from the request context. A
      // `country` parameter here would be a way to ask for a gated feature.
      const parameters = (document.paths['/api/v1/flags/evaluate']?.get?.parameters ?? []) as {
        name: string;
      }[];
      expect(parameters.map((parameter) => parameter.name).toSorted()).toEqual([
        'device',
        'platform',
      ]);
    });

    it('exposes no schema that carries a targeting rule to a public caller', () => {
      // `AdminFlagResponse` legitimately carries `targeting`; the public
      // response class must not, and must not reference one.
      const evaluation = JSON.stringify(
        document.components?.schemas?.['FlagEvaluationResponse'] ?? {},
      );
      expect(evaluation).not.toContain('targeting');
      expect(evaluation).not.toContain('cohort');
    });
  });

  describe('access', () => {
    it('refuses an unauthenticated admin read', async () => {
      const response = await request(server).get('/api/v1/admin/flags');

      // `JwtAuthGuard` answers first: an unauthenticated flood costs a 401, not
      // a role lookup.
      expect(response.status).toBe(401);
      expect((response.body as { code: string }).code).toBe('unauthenticated');
    });

    it('refuses an unauthenticated admin write', async () => {
      const response = await request(server)
        .put('/api/v1/admin/flags/masonry_home_v2')
        .send({ state: 'enabled' });

      expect(response.status).toBe(401);
    });

    it('refuses an unauthenticated admin delete', async () => {
      const response = await request(server).delete('/api/v1/admin/flags/masonry_home_v2');

      expect(response.status).toBe(401);
    });

    it('lets an anonymous caller reach /flags/evaluate', async () => {
      const response = await request(server).get('/api/v1/flags/evaluate');

      // Past both guards. There is no database here, so the controller cannot
      // answer 200 — what matters is that it is not a 401.
      expect(response.status).not.toBe(401);
      expect(response.status).not.toBe(403);
    });

    it('rejects a platform it does not know before touching anything', async () => {
      const response = await request(server)
        .get('/api/v1/flags/evaluate')
        .query({ platform: 'windows' });

      expect(response.status).toBe(400);
    });

    it('rejects an unknown query parameter', async () => {
      // `forbidNonWhitelisted`: an attempt to supply targeting through the query
      // string fails loudly rather than being silently ignored.
      const response = await request(server).get('/api/v1/flags/evaluate').query({ country: 'US' });

      expect(response.status).toBe(400);
    });
  });
});
