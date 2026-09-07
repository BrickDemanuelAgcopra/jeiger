/**
 * The notification routes through a real HTTP server and a real OpenAPI
 * document.
 *
 * Boots the same `createApp` that `main.ts` calls rather than a re-assembly of
 * it, because three things established here cannot be seen from a unit test:
 *
 *  - the routes exist at the versioned prefix, and Swagger documents them;
 *  - `/me/*` and `/admin/*` are **closed** — the global `JwtAuthGuard` refuses
 *    first, so no route added between here and P10 is reachable without a token;
 *  - `/notifications/unsubscribe` is reachable **without** one, which it has to
 *    be: it is clicked from a mail client on a device that has never logged in,
 *    and very often by the mail provider's own fetcher rather than a person.
 *
 * The unsubscribe request reaches the controller and then, for a valid token,
 * the database — which is not running here — so the assertion is that it gets
 * *past the guards* and that a forged token is refused before anything is
 * written. The full path with a real PostgreSQL is
 * `test/integration/notification.integration.test.ts`.
 */

import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../../src/bootstrap.js';

describe('notification routes', () => {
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
    it('documents every route at the versioned path', () => {
      expect(Object.keys(document.paths)).toEqual(
        expect.arrayContaining([
          '/api/v1/me/notifications',
          '/api/v1/me/notifications/{id}/read',
          '/api/v1/me/notifications/read-all',
          '/api/v1/me/notification-preferences',
          '/api/v1/admin/notifications/templates',
          '/api/v1/admin/notifications/templates/{key}',
          '/api/v1/admin/notifications/templates/{key}/{channel}/{locale}',
          '/api/v1/notifications/unsubscribe',
        ]),
      );
    });

    it('gives the admin template routes the full CRUD shape', () => {
      expect(
        Object.keys(
          document.paths['/api/v1/admin/notifications/templates/{key}/{channel}/{locale}'] ?? {},
        ).toSorted(),
      ).toEqual(['delete', 'put']);
    });

    it('documents the two ways an admin caller is refused', () => {
      // `@AdminOnly()` attaches these, so a route that forgot the decorator is
      // visible in the schema as one missing its 401/403.
      const put =
        document.paths['/api/v1/admin/notifications/templates/{key}/{channel}/{locale}']?.put;
      expect(Object.keys(put?.responses ?? {})).toEqual(expect.arrayContaining(['401', '403']));
    });

    it('describes the inbox item without a field that is not the caller’s to see', () => {
      const schema = document.components?.schemas?.['InboxItemResponse'] as
        { properties: Record<string, unknown> } | undefined;

      expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
        'body',
        'category',
        'createdAt',
        'id',
        'linkApp',
        'linkWeb',
        'readAt',
        'templateKey',
        'title',
      ]);
      // No `notificationId` and no `userId`: an inbox item is the caller's own,
      // and the delivery correlation belongs to the support console.
      expect(Object.keys(schema?.properties ?? {})).not.toContain('notificationId');
      expect(Object.keys(schema?.properties ?? {})).not.toContain('userId');
    });

    it('describes the unsubscribe body with the RFC 8058 field', () => {
      const schema = document.components?.schemas?.['UnsubscribeBodyDto'] as
        { properties: Record<string, unknown> } | undefined;
      expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
        'List-Unsubscribe',
        'token',
      ]);
    });

    it('offers both surfaces of a deep link on an inbox item', () => {
      const schema = document.components?.schemas?.['InboxItemResponse'] as
        { properties: Record<string, { example?: unknown }> } | undefined;
      expect(schema?.properties?.['linkWeb']?.example).toBe('https://jeiger.app/profile/edit');
      expect(schema?.properties?.['linkApp']?.example).toBe('jeiger://profile/edit');
    });
  });

  describe('guards', () => {
    it.each([
      ['GET', '/api/v1/me/notifications'],
      ['POST', '/api/v1/me/notifications/read-all'],
      ['GET', '/api/v1/me/notification-preferences'],
      ['GET', '/api/v1/admin/notifications/templates'],
    ])('%s %s is closed without a token', async (method, path) => {
      const response = await (method === 'GET'
        ? request(server).get(path)
        : request(server).post(path));
      expect(response.status).toBe(401);
    });

    it('marks an unauthenticated write closed before it reaches a validator', async () => {
      // 401, not 400: the guard runs before the pipe, so an anonymous caller
      // cannot probe the DTO's shape.
      const response = await request(server)
        .put('/api/v1/admin/notifications/templates/account.otp/sms/en')
        .send({ body: 'x', enabled: true });
      expect(response.status).toBe(401);
    });
  });

  describe('unsubscribe', () => {
    it('is public — it is clicked from a mail client with no session', async () => {
      const response = await request(server).get(
        '/api/v1/notifications/unsubscribe?token=forged.token',
      );
      // Past the guards, refused by the token check — and the message is the
      // same one every malformed token gets, so the endpoint is not an oracle.
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        message: 'This unsubscribe link is not valid.',
      });
    });

    it('refuses a request with no token at all', async () => {
      const response = await request(server).get('/api/v1/notifications/unsubscribe');
      expect(response.status).toBe(400);
    });

    it('accepts the RFC 8058 one-click form body without a 400 from the validator', async () => {
      // The failure this guards against: `forbidNonWhitelisted` answering 400 to
      // every Gmail and Yahoo unsubscribe. The token is forged, so the *token*
      // check is what refuses — which proves the body got through.
      const response = await request(server)
        .post('/api/v1/notifications/unsubscribe?token=forged.token')
        .type('form')
        .send('List-Unsubscribe=One-Click');

      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body)).not.toContain('List-Unsubscribe');
    });

    it('rejects a body field no DTO declares', async () => {
      const response = await request(server)
        .post('/api/v1/notifications/unsubscribe?token=forged.token')
        .send({ isAdmin: true });
      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body)).toContain('isAdmin');
    });
  });
});
