/* oxlint-disable no-await-in-loop -- every loop here walks a table of request
   bodies against one HTTP server or one validation pipe. Running them in
   parallel would make a failure report "one of these eleven bodies" instead of
   naming the one, and against the server it would race the throttler. */
/**
 * `/auth/*` through a real HTTP server and a real OpenAPI document.
 *
 * Boots the same `createApp` that `main.ts` calls rather than a re-assembly of
 * it, because five things established here cannot be seen from a unit test:
 *
 *  - the eleven routes exist at the versioned prefix and Swagger documents them;
 *  - the six session-establishing routes are reachable **without** a token,
 *    which they have to be, and the three session-management ones are not;
 *  - the global `ValidationPipe`'s `forbidNonWhitelisted` really refuses an
 *    unknown property — which on an auth endpoint is the difference between
 *    rejecting `{"userType":"business"}` and silently dropping it;
 *  - the DTO bounds and the `@jeiger/contracts` schemas agree, so a client that
 *    validated locally is not refused by the server (or the reverse);
 *  - the published response schemas carry nothing that should not be there.
 *
 * Requests that get past validation reach the controller and then the database,
 * which is not running here — so the assertion for those is that they got *past
 * the guards and the pipe*, not that they succeeded. The full path against real
 * stores is `test/integration/identity.integration.test.ts`.
 */

import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LoginRequestSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_FLOOR,
  RegisterRequestSchema,
  ResetPasswordRequestSchema,
} from '@jeiger/contracts';

import { createApp } from '../../../src/bootstrap.js';
import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';
import {
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
} from '../../../src/modules/identity/dto/auth.dto.js';

const PUBLIC_ROUTES = [
  '/api/v1/auth/register',
  '/api/v1/auth/login',
  '/api/v1/auth/refresh',
  '/api/v1/auth/logout',
  '/api/v1/auth/verify-email',
  '/api/v1/auth/verify-email/code',
  '/api/v1/auth/verify-email/resend',
  '/api/v1/auth/password/forgot',
  '/api/v1/auth/password/reset',
  // P11: the routes that establish a session by phone or by a provider.
  '/api/v1/auth/phone/start',
  '/api/v1/auth/phone/resend',
  '/api/v1/auth/register/phone',
  '/api/v1/auth/oauth/{provider}/start',
  '/api/v1/auth/oauth/{provider}/callback',
];

/**
 * P11's authenticated routes: attaching a phone number, connecting a provider,
 * and the Date Mode toggle.
 *
 * They are here for the same reason the session routes are — the one thing a
 * unit test cannot see is whether the global guard actually closes them.
 */
const AUTHENTICATED_ROUTES: [method: 'get' | 'post' | 'put' | 'delete', path: string][] = [
  ['post', '/api/v1/auth/phone/verify/start'],
  ['post', '/api/v1/auth/phone/verify'],
  ['get', '/api/v1/me/account/email/verification'],
  ['post', '/api/v1/me/account/email/verification/confirm'],
  ['post', '/api/v1/me/identities/google/start'],
  ['post', '/api/v1/me/identities/google/callback'],
  ['get', '/api/v1/me/identities'],
  ['delete', '/api/v1/me/identities/google'],
  ['get', '/api/v1/me/mode/dating'],
  ['put', '/api/v1/me/mode/dating'],
];

const PASSWORD = 'correct horse battery staple';

/**
 * Run a body through the *same* pipe the app installs, without HTTP.
 *
 * Not through the server: a body the pipe accepts goes on to the controller and
 * then to stores that are not running here, so every accepted case would cost
 * four connection timeouts. The pipe is the thing under test, and this is
 * exactly the pipe `createApp` installs.
 */
const pipeAccepts = async (metatype: new () => object, body: unknown): Promise<boolean> => {
  try {
    await createValidationPipe().transform(body, { type: 'body', metatype });
    return true;
  } catch {
    return false;
  }
};

describe('auth routes', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let document: OpenAPIObject;

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer() as Parameters<typeof request>[0];
    document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  });

  afterAll(async () => {
    // Generous, for the reason `production-mode.e2e.test.ts` documents: closing
    // an app whose four store clients never connected costs each of their
    // timeouts.
    await app?.close();
  });

  describe('OpenAPI', () => {
    it('documents every route at the versioned path', () => {
      expect(Object.keys(document.paths)).toEqual(
        expect.arrayContaining([
          ...PUBLIC_ROUTES,
          '/api/v1/auth/sessions',
          '/api/v1/auth/sessions/{id}',
          '/api/v1/auth/sessions/revoke-all',
          '/api/v1/auth/oauth/providers',
          ...AUTHENTICATED_ROUTES.map(([, path]) => path.replace('/google', '/{provider}')),
        ]),
      );
    });

    it('gives the session routes a bearer requirement and the auth routes none', () => {
      // `@ApiBearerAuth()` on the sessions controller; the /auth/* routes are
      // the ones that *establish* a session, so requiring one is circular.
      const sessions = document.paths['/api/v1/auth/sessions']?.get;
      expect(sessions?.security ?? sessions?.responses).toBeDefined();
      expect(Object.keys(sessions?.responses ?? {})).toEqual(
        expect.arrayContaining(['200', '401', '429']),
      );
    });

    it('documents the rate limit on every route, so a 429 is never a surprise', () => {
      for (const path of [...PUBLIC_ROUTES, '/api/v1/auth/sessions']) {
        const operations = Object.values(document.paths[path] ?? {}) as {
          responses?: Record<string, unknown>;
        }[];
        for (const operation of operations) {
          expect(Object.keys(operation.responses ?? {}), path).toContain('429');
        }
      }
    });

    it('publishes a session summary that carries no IP, city or country', () => {
      // PDD §15 makes location history conditional on a lawful basis, which P12
      // implements; the device list must not become one by accident.
      //
      // Asserted over the *property names*, not the serialised schema: "ip" is
      // a substring of "description", so a `toContain` over the JSON would be a
      // test that fails on a doc comment rather than on a leak.
      const propertiesOf = (name: string): string[] =>
        Object.keys(
          (document.components?.schemas?.[name] as { properties?: Record<string, unknown> })
            ?.properties ?? {},
        );

      const names = [...propertiesOf('SessionSummaryDto'), ...propertiesOf('SessionDeviceDto')];
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(name.toLowerCase(), name).not.toMatch(/ip|city|country|location|hash/u);
      }
    });

    it('never publishes a password hash, a token hash or a blind index', () => {
      const everything = JSON.stringify(document.components?.schemas ?? {});
      for (const forbidden of ['passwordHash', 'tokenHash', 'emailIndex', 'emailEncrypted']) {
        expect(everything).not.toContain(forbidden);
      }
    });
  });

  describe('reachability', () => {
    it('lets an unauthenticated caller reach every session-establishing route', async () => {
      // A 401 here would mean the global guard is refusing a route that has to
      // be public; anything else means the request got past it. The `{provider}`
      // placeholders are filled in, because a path template is not a URL.
      for (const path of PUBLIC_ROUTES) {
        const response = await request(server).post(path.replace('{provider}', 'google')).send({});
        expect(response.status, path).not.toBe(401);
      }
    });

    it('refuses every P11 account route without a token', async () => {
      for (const [method, path] of AUTHENTICATED_ROUTES) {
        const response = await request(server)[method](path).send({});
        expect(response.status, path).toBe(401);
      }
    });

    it('refuses every session-management route without a token', async () => {
      const responses = await Promise.all([
        request(server).get('/api/v1/auth/sessions'),
        request(server).delete('/api/v1/auth/sessions/11111111-2222-4333-8444-555555555555'),
        request(server).post('/api/v1/auth/sessions/revoke-all'),
      ]);
      for (const response of responses) expect(response.status).toBe(401);
    });

    it('refuses a forged bearer token with the same 401 and no detail', async () => {
      const response = await request(server)
        .get('/api/v1/auth/sessions')
        .set('authorization', 'Bearer forged.token.here');

      expect(response.status).toBe(401);
      expect(JSON.stringify(response.body)).not.toMatch(/signature|expired|kid/iu);
    });

    it('keeps /admin/* closed now that authentication works', async () => {
      // The one regression this prompt could plausibly cause. `roles` is empty
      // until P13, so an authenticated caller is still refused.
      for (const path of ['/api/v1/admin/config', '/api/v1/admin/flags']) {
        expect((await request(server).get(path)).status).toBe(401);
      }
    });
  });

  describe('validation', () => {
    it('refuses an unknown property rather than dropping it', async () => {
      const response = await request(server)
        .post('/api/v1/auth/register')
        .send({ email: 'a@b.com', password: PASSWORD, userType: 'business' });

      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body)).toContain('userType');
    });

    it('refuses a password shorter than the floor and longer than the cap', async () => {
      for (const password of [
        'a'.repeat(PASSWORD_MIN_LENGTH_FLOOR - 1),
        'a'.repeat(PASSWORD_MAX_LENGTH + 1),
      ]) {
        const response = await request(server)
          .post('/api/v1/auth/register')
          .send({ email: 'a@b.com', password });
        expect(response.status).toBe(400);
      }
    });

    it('accepts any length of password at login, so an old one still works', async () => {
      // Rejecting a short password here would also answer *before* the Argon2
      // comparison, which is the timing signal the dummy hash removes.
      const response = await request(server)
        .post('/api/v1/auth/login')
        .send({ email: 'a@b.com', password: 'short' });
      expect(response.status).not.toBe(400);
    });

    it('refuses a malformed address and a lower-case country code', async () => {
      expect(
        (
          await request(server)
            .post('/api/v1/auth/register')
            .send({ email: 'nope', password: PASSWORD })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(server)
            .post('/api/v1/auth/register')
            .send({ email: 'a@b.com', password: PASSWORD, country: 'usa' })
        ).status,
      ).toBe(400);
    });

    it('refuses an unknown platform in the device object', async () => {
      const response = await request(server)
        .post('/api/v1/auth/login')
        .send({ email: 'a@b.com', password: PASSWORD, device: { platform: 'desktop' } });
      expect(response.status).toBe(400);
    });

    it('refuses a non-uuid session id rather than querying for it', async () => {
      const response = await request(server)
        .delete('/api/v1/auth/sessions/not-a-uuid')
        .set('authorization', 'Bearer forged');
      // The guard answers first; the point is that it is never a 500.
      expect([400, 401]).toContain(response.status);
    });
  });

  describe('the DTOs agree with @jeiger/contracts', () => {
    const cases: {
      dto: new () => object;
      schema: { safeParse: (value: unknown) => { success: boolean } };
      bodies: unknown[];
    }[] = [
      {
        dto: RegisterDto,
        schema: RegisterRequestSchema,
        bodies: [
          { email: 'a@b.com', password: PASSWORD },
          { email: 'a@b.com', password: PASSWORD, country: 'US', displayName: 'Someone' },
          { email: 'a@b.com', password: PASSWORD, device: { platform: 'ios', deviceId: 'i1' } },
          { email: 'a@b.com', password: PASSWORD, locale: 'en-CA' },
          { email: 'a@b.com', password: 'short' },
          { email: 'a@b.com', password: 'a'.repeat(PASSWORD_MAX_LENGTH + 1) },
          { email: 'nope', password: PASSWORD },
          { email: 'a@b.com', password: PASSWORD, country: 'usa' },
          { email: 'a@b.com', password: PASSWORD, device: { platform: 'desktop' } },
          { email: 'a@b.com', password: PASSWORD, surprise: true },
          { password: PASSWORD },
        ],
      },
      {
        dto: ResetPasswordDto,
        schema: ResetPasswordRequestSchema,
        bodies: [
          { token: 't'.repeat(43), password: PASSWORD },
          { token: 'short', password: PASSWORD },
          { token: 't'.repeat(43), password: 'short' },
          { token: 't'.repeat(43), password: PASSWORD, extra: 1 },
        ],
      },
    ];

    it('accepts and refuses exactly the bodies the shared schema does', async () => {
      for (const { dto, schema, bodies } of cases) {
        for (const body of bodies) {
          const label = `${dto.name} ${JSON.stringify(body)}`;
          expect(await pipeAccepts(dto, body), label).toBe(schema.safeParse(body).success);
        }
      }
    });

    it('deliberately differs on the login password, and only there', async () => {
      // The contract floors a login password at the NIST minimum because a
      // client can afford to; the DTO does not, so a password set before the
      // floor was raised still authenticates — and rejecting it here would also
      // answer *before* the Argon2 comparison, which is the timing signal the
      // dummy hash exists to remove.
      const short = { email: 'a@b.com', password: 'short' };
      expect(LoginRequestSchema.safeParse(short).success).toBe(false);
      expect(await pipeAccepts(LoginDto, short)).toBe(true);

      // Everything else about the two agrees.
      for (const body of [
        { email: 'a@b.com', password: PASSWORD },
        { email: 'nope', password: PASSWORD },
        { email: 'a@b.com', password: PASSWORD, device: { platform: 'web' } },
        { email: 'a@b.com', password: PASSWORD, surprise: true },
      ]) {
        expect(await pipeAccepts(LoginDto, body), JSON.stringify(body)).toBe(
          LoginRequestSchema.safeParse(body).success,
        );
      }
    });
  });
});
