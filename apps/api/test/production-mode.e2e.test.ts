/**
 * What changes when `NODE_ENV=production`.
 *
 * Both differences are security decisions rather than conveniences, so both are
 * asserted rather than assumed:
 *
 *  - the OpenAPI schema is not served. It is a map of every endpoint and every
 *    field name, which is reconnaissance for anyone who does not already have it.
 *  - `script-src` is helmet's default, `'self'` alone. The `'unsafe-inline'`
 *    that lets swagger-ui bootstrap itself exists only where the UI does, and
 *    this is what stops it leaking into the deployed policy. (helmet's default
 *    `style-src` allows inline styles regardless; scripts are the directive
 *    that matters here.)
 *
 * Runs in its own file so it gets its own process, and imports `bootstrap.js`
 * *dynamically*: `ConfigModule.forRoot()` is evaluated when `env.module.ts` is
 * loaded, not when the app is created, so a static import here would snapshot
 * `NODE_ENV=test` before `beforeAll` could change it and the suite would
 * silently assert nothing.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('production mode', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let swaggerPath: string;

  beforeAll(async () => {
    process.env['NODE_ENV'] = 'production';
    const bootstrap = await import('../src/bootstrap.js');
    swaggerPath = bootstrap.SWAGGER_PATH;
    app = await bootstrap.createApp();
    server = app.getHttpServer() as Parameters<typeof request>[0];
    // Vitest's 10s hook default is not a budget this hook can meet: `createApp`
    // attempts four store connections and none of them is running here, so the
    // boot costs each client's connect timeout before `/health/live` can answer.
    // Alone it lands around eight seconds; under the parallelism of the full
    // suite it does not. The assertions are about what production mode *serves*,
    // not about how fast it starts.
  }, 60_000);

  afterAll(async () => {
    // Optional-chained so a hook that timed out reports *that* rather than a
    // `Cannot read properties of undefined` on top of it.
    await app?.close();
    process.env['NODE_ENV'] = 'test';
  });

  it('still serves the health probes', async () => {
    const response = await request(server).get('/api/v1/health/live');

    expect(response.status).toBe(200);
  });

  it('does not serve the OpenAPI UI', async () => {
    const response = await request(server).get(`/${swaggerPath}`);

    expect(response.status).toBe(404);
  });

  it('does not serve the OpenAPI schema', async () => {
    const response = await request(server).get(`/${swaggerPath}-json`);

    expect(response.status).toBe(404);
  });

  it('sends a Content-Security-Policy whose script-src has no inline escape hatch', async () => {
    const response = await request(server).get('/api/v1/health/live');
    const policy = response.headers['content-security-policy'] as string;

    expect(policy).toContain("default-src 'self'");

    const scriptSrc = policy.split(';').find((directive) => directive.startsWith('script-src '));
    expect(scriptSrc).toBe("script-src 'self'");
  });
});
