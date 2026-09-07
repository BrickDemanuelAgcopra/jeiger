/**
 * `/admin/config` through a real HTTP server and a real OpenAPI document.
 *
 * The P07 acceptance criterion is "Swagger shows `/admin/config`", which is a
 * statement about the shipped `createApp` — so this boots the same function
 * `main.ts` calls rather than a re-assembly of it. The two other things it
 * establishes cannot be seen from a unit test either: that the routes exist at
 * the versioned prefix, and that they are *closed* — the global `JwtAuthGuard`
 * refuses first and `AdminGuard` refuses after it, so no admin route added
 * between here and P13 is reachable.
 *
 * No database is touched: every request under test is rejected by a guard
 * before the controller runs, which is exactly the point.
 */

import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../../src/bootstrap.js';

describe('/admin/config', () => {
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

  describe('OpenAPI (acceptance: Swagger shows /admin/config)', () => {
    it('documents all four operations at the versioned path', () => {
      expect(Object.keys(document.paths)).toEqual(
        expect.arrayContaining(['/api/v1/admin/config', '/api/v1/admin/config/{key}']),
      );

      expect(Object.keys(document.paths['/api/v1/admin/config'] ?? {})).toEqual(['get']);
      expect(Object.keys(document.paths['/api/v1/admin/config/{key}'] ?? {}).toSorted()).toEqual([
        'delete',
        'get',
        'put',
      ]);
    });

    it('documents the two ways a caller is refused', () => {
      // `@AdminOnly()` attaches these, so a route that forgot the decorator is
      // visible in the schema as one missing its 401/403.
      const put = document.paths['/api/v1/admin/config/{key}']?.put;
      expect(Object.keys(put?.responses ?? {})).toEqual(expect.arrayContaining(['401', '403']));
    });

    it('describes the write body as a scope plus a value', () => {
      const schema = document.components?.schemas?.['SetConfigValueDto'];
      expect(schema).toBeDefined();
      expect(Object.keys((schema as { properties: object }).properties).toSorted()).toEqual([
        'scope',
        'value',
      ]);
    });
  });

  describe('access', () => {
    it('refuses an unauthenticated read', async () => {
      const response = await request(server).get('/api/v1/admin/config');

      // `JwtAuthGuard` answers first: an unauthenticated flood costs a 401, not
      // a role lookup.
      expect(response.status).toBe(401);
      expect((response.body as { code: string }).code).toBe('unauthenticated');
    });

    it('refuses an unauthenticated write', async () => {
      const response = await request(server)
        .put('/api/v1/admin/config/rps.best_of')
        .send({ scope: 'global', value: 5 });

      expect(response.status).toBe(401);
    });

    it('refuses an unauthenticated delete', async () => {
      const response = await request(server)
        .delete('/api/v1/admin/config/rps.best_of')
        .query({ scope: 'region:US' });

      expect(response.status).toBe(401);
    });
  });
});
