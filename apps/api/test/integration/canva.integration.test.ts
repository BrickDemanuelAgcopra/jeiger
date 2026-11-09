/**
 * Design with Canva against PostgreSQL and a fake Canva (TASK-177 · `EVT-18`;
 * PRD §12 q1269, q1286).
 *
 * Real: the migration, `CanvaService` and `CanvaHttp` over the real tables,
 * the real `PiiCipher` behind `CREDENTIAL_VAULT`, real `fetch` to a loopback
 * HTTP server speaking Canva's documented shapes. Fakes: flags, config, the
 * media owner registry and `MediaService.ingest` (which records what it was
 * handed), Redis. What it proves:
 *
 *  1. connecting sends PKCE S256, the three design scopes and `profile:read`;
 *     the callback reads and keeps the account's display name, exchanges the code with the verifier whose challenge was sent, with
 *     HTTP Basic, and stores only ciphertext;
 *  2. a state is the starter's alone — that account, that session — is spent
 *     by any attempt, and two callbacks racing with one state exchange once;
 *  3. **refresh rotation**: two requests needing a refresh at once make ONE
 *     refresh call — each refresh token is used once — and both get the new
 *     access token; a refused refresh marks the connection `reconnect`, and
 *     one Canva does not answer (a 503) leaves it connected;
 *  4. one design per (person, event), reopened through `GET /v1/designs`;
 *     only an editor may open or import;
 *  5. an import waits for the export, downloads it from an allowed host and
 *     hands the file to the upload pipeline as an image of the event (the
 *     web then sets it as the cover); a host not listed,
 *     or an export over the cap, is refused and nothing is ingested;
 *  6. Canva is unavailable when the redirect URI is not in the allow-list;
 *  7. erasure revokes at Canva and deletes both tables' rows.
 */

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EnvService } from '../../src/env/env.service.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateCanvaConnections1789012570000 } from '../../src/migrations/1789012570000-CreateCanvaConnections.js';
import { CanvaConnectionDisplayName1789012890000 } from '../../src/migrations/1789012890000-CanvaConnectionDisplayName.js';
import {
  CanvaConnectionRow,
  CanvaDesignRow,
} from '../../src/modules/content/canva/canva.entities.js';
import { CanvaHttp } from '../../src/modules/content/canva/canva-http.js';
import { CanvaRejectedError, CanvaService } from '../../src/modules/content/canva/canva.service.js';
import type { Principal } from '../../src/modules/identity/identity.types.js';
import { CredentialVaultService } from '../../src/modules/identity/crypto/credential-vault.service.js';
import { KeyMaterial } from '../../src/modules/identity/crypto/key-material.js';
import { PiiCipher } from '../../src/modules/identity/crypto/pii-cipher.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 6,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const CLIENT_ID = 'OC-integration';
const CLIENT_SECRET = 'made-up-canva-secret';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** The fake Canva: Canva's documented paths and shapes, and a log of what it was sent. */
interface FakeCanva {
  readonly base: string;
  readonly calls: {
    method: string;
    path: string;
    headers: IncomingMessage['headers'];
    body: string;
  }[];
  refreshDelayMs: number;
  refuseRefresh: boolean;
  failRefresh: boolean;
  exportPolls: number;
  exportUrl: (base: string) => string;
  exportBytes: Buffer;
  issued: number;
}

function startFakeCanva(): Promise<{ server: Server; fake: FakeCanva }> {
  const fake: FakeCanva = {
    base: '',
    calls: [],
    refreshDelayMs: 0,
    refuseRefresh: false,
    failRefresh: false,
    exportPolls: 1,
    exportUrl: (base) => `${base}/download/poster.png`,
    exportBytes: PNG,
    issued: 0,
  };
  let polls = 0;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      const path = (request.url ?? '').replace(/^\/rest/u, '');
      fake.calls.push({ method: request.method ?? '', path, headers: request.headers, body });
      const send = (status: number, payload: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      const form = new URLSearchParams(body);
      if (path === '/v1/oauth/token') {
        if (form.get('grant_type') === 'refresh_token' && fake.refuseRefresh) {
          send(400, { error: 'invalid_grant' });
          return;
        }
        if (form.get('grant_type') === 'refresh_token' && fake.failRefresh) {
          send(503, {});
          return;
        }
        fake.issued += 1;
        const answer = {
          access_token: `at-${fake.issued}`,
          refresh_token: `rt-${fake.issued}`,
          expires_in: 14_400,
          token_type: 'Bearer',
          scope: 'design:content:write design:meta:read design:content:read',
        };
        setTimeout(() => send(200, answer), fake.refreshDelayMs);
        return;
      }
      if (path === '/v1/oauth/revoke') return send(200, {});
      if (path === '/v1/users/me/profile')
        return send(200, { profile: { display_name: 'Ada Canva' } });
      if (path === '/v1/designs' && request.method === 'POST') {
        return send(200, {
          design: { id: `DAF${fake.calls.length}`, urls: { edit_url: `${fake.base}/edit/new` } },
        });
      }
      const design = /^\/v1\/designs\/([A-Za-z0-9_-]+)$/u.exec(path);
      if (design !== null) {
        return send(200, {
          design: { id: design[1], urls: { edit_url: `${fake.base}/edit/again` } },
        });
      }
      if (path === '/v1/exports' && request.method === 'POST') {
        polls = 0;
        return send(200, { job: { id: 'job-1', status: 'in_progress' } });
      }
      if (path === '/v1/exports/job-1') {
        polls += 1;
        return polls < fake.exportPolls
          ? send(200, { job: { id: 'job-1', status: 'in_progress' } })
          : send(200, {
              job: { id: 'job-1', status: 'success', urls: [fake.exportUrl(fake.base)] },
            });
      }
      if (path === '/download/poster.png') {
        response.writeHead(200, { 'content-type': 'image/png' });
        response.end(fake.exportBytes);
        return;
      }
      send(404, {});
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      (fake as { base: string }).base = `http://127.0.0.1:${port}`;
      resolve({ server, fake });
    });
  });
}

function memoryRedis() {
  const values = new Map<string, string>();
  return {
    values,
    set: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
      return 'OK';
    }),
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    del: vi.fn(async (key: string) => (values.delete(key) ? 1 : 0)),
  };
}

async function refusal(promise: Promise<unknown>): Promise<CanvaRejectedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CanvaRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

/** The signed-in caller: an account and the session it authenticated with. */
function as(id: string, sessionId = 'session-a'): Principal {
  return { id, sessionId } as Principal;
}

function stateOf(started: { authorizationUrl: string }): string {
  return new URL(started.authorizationUrl).searchParams.get('state') ?? '';
}

/** Connect `userId` through the whole flow: start, then the callback with its state. */
async function connected(service: CanvaService, userId: string, eventId: string | null = null) {
  const started = await service.connect(as(userId), eventId);
  return { started, result: await service.complete(as(userId), 'auth-code', stateOf(started)) };
}

describe('Design with Canva (EVT-18)', () => {
  let dataSource: DataSource;
  let server: Server;
  let fake: FakeCanva;
  let vault: CredentialVaultService;

  beforeAll(async () => {
    ({ server, fake } = await startFakeCanva());
    dataSource = new DataSource({
      ...dataSourceOptionsFrom(env),
      entities: [CanvaConnectionRow, CanvaDesignRow],
    });
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateCanvaConnections1789012570000().up(runner);
      await new CanvaConnectionDisplayName1789012890000().up(runner);
    } finally {
      await runner.release();
    }
    const keys = new KeyMaterial({
      get: (key: string) => process.env[key],
      optional: (key: string) => process.env[key],
      isProduction: false,
    } as unknown as EnvService);
    await keys.onModuleInit();
    vault = new CredentialVaultService(new PiiCipher(keys));
  }, 120_000);

  afterAll(async () => {
    server.close();
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE canva_connections, canva_designs');
    fake.calls.length = 0;
    fake.refreshDelayMs = 0;
    fake.refuseRefresh = false;
    fake.failRefresh = false;
    fake.exportPolls = 1;
    fake.exportUrl = (base) => `${base}/download/poster.png`;
    fake.exportBytes = PNG;
    fake.issued = 0;
  });

  function world(
    options: {
      redirectUris?: string[];
      exportHosts?: string[];
      maxBytes?: number;
      /** The flag's cohort: on only for these ids. Absent, on for everybody. */
      cohort?: string[];
    } = {},
  ) {
    const config: Record<string, unknown> = {
      'canva.client_id': CLIENT_ID,
      'canva.redirect_uris': options.redirectUris ?? ['https://jeiger.test/api/canva/callback'],
      'canva.authorize_url': `${fake.base}/authorize`,
      'canva.api_base_url': `${fake.base}/rest`,
      'canva.export_hosts': options.exportHosts ?? ['export-download.canva.com'],
      'canva.export_max_bytes': options.maxBytes ?? 1_000_000,
      'canva.export_wait_seconds': 10,
      'notification.web_base_url': 'https://jeiger.test',
    };
    const editors = new Set<string>();
    const ingested: { request: unknown; bytes: Buffer }[] = [];
    const media = {
      ingest: vi.fn(async (_principal: unknown, request: unknown, file: { path: string }) => {
        ingested.push({ request, bytes: readFileSync(file.path) });
        return { id: randomUUID() };
      }),
    };
    const redis = memoryRedis();
    const service = new CanvaService(
      dataSource,
      new CanvaHttp(globalThis.fetch.bind(globalThis)),
      { get: async (key: string) => config[key] } as never,
      {
        optional: (key: string) => (key === 'CANVA_CLIENT_SECRET' ? CLIENT_SECRET : undefined),
        isProduction: false,
      } as never,
      {
        isOn: async (key: string, context: { userId?: string } = {}) =>
          key === 'canva' &&
          (options.cohort === undefined ||
            (context.userId !== undefined && options.cohort.includes(context.userId))),
      } as never,
      {
        canManage: async (_type: string, eventId: string, principal: { id: string }) =>
          editors.has(`${principal.id}:${eventId}`),
      } as never,
      media as never,
      vault,
      redis as never,
    );
    return { service, editors, ingested, media, redis };
  }

  it('connects with PKCE S256 and the four scopes, keeps the account name, and stores only ciphertext', async () => {
    const { service } = world();
    const user = randomUUID();
    const event = randomUUID();
    const { started, result } = await connected(service, user, event);
    expect(result).toEqual({ eventId: event });

    const url = new URL(started.authorizationUrl);
    expect(url.origin + url.pathname).toBe(`${fake.base}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: 'https://jeiger.test/api/canva/callback',
      scope: 'design:content:write design:meta:read design:content:read profile:read',
      code_challenge_method: 'S256',
    });

    const exchange = fake.calls.find((call) => call.path === '/v1/oauth/token');
    const form = new URLSearchParams(exchange?.body);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('auth-code');
    expect(form.get('redirect_uri')).toBe('https://jeiger.test/api/canva/callback');
    expect(
      createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url'),
    ).toBe(url.searchParams.get('code_challenge'));
    expect(exchange?.headers.authorization).toBe(
      `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
    );
    expect(form.has('client_secret')).toBe(false);

    const [row] = (await dataSource.query(
      `SELECT access_token_encrypted, refresh_token_encrypted, status FROM canva_connections WHERE user_id = $1`,
      [user],
    )) as { access_token_encrypted: Buffer; refresh_token_encrypted: Buffer; status: string }[];
    expect(row?.status).toBe('connected');
    expect(row?.access_token_encrypted.includes(Buffer.from('at-'))).toBe(false);
    expect(row?.refresh_token_encrypted.includes(Buffer.from('rt-'))).toBe(false);
    expect(await service.status(user)).toEqual({
      available: true,
      connected: true,
      status: 'connected',
      displayName: 'Ada Canva',
    });
    const profile = fake.calls.find((call) => call.path === '/v1/users/me/profile');
    expect(profile?.headers.authorization).toMatch(/^Bearer at-/u);
  });

  it('spends a state on any attempt, and refuses somebody else’s', async () => {
    const { service } = world();
    const owner = randomUUID();
    const state = stateOf(await service.connect(as(owner), null));

    expect((await refusal(service.complete(as(randomUUID()), 'auth-code', state))).reason).toBe(
      'invalid_state',
    );
    // The intruder's attempt spent it: the owner must start again.
    expect((await refusal(service.complete(as(owner), 'auth-code', state))).reason).toBe(
      'invalid_state',
    );
    expect(fake.calls.filter((call) => call.path === '/v1/oauth/token')).toHaveLength(0);
  });

  it('refuses the same account’s state from another session', async () => {
    const { service } = world();
    const owner = randomUUID();
    const state = stateOf(await service.connect(as(owner, 'session-a'), null));
    expect(
      (await refusal(service.complete(as(owner, 'session-b'), 'auth-code', state))).reason,
    ).toBe('invalid_state');
    expect(fake.calls.filter((call) => call.path === '/v1/oauth/token')).toHaveLength(0);
  });

  it('lets one of two racing callbacks with one state through, and only one', async () => {
    const { service } = world();
    const owner = randomUUID();
    const state = stateOf(await service.connect(as(owner), null));
    const outcomes = await Promise.allSettled([
      service.complete(as(owner), 'auth-code', state),
      service.complete(as(owner), 'auth-code', state),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(CanvaRejectedError);
    expect(fake.calls.filter((call) => call.path === '/v1/oauth/token')).toHaveLength(1);
  });

  it('refreshes once for two requests at once, and uses each refresh token once', async () => {
    const { service } = world();
    const user = randomUUID();
    await connected(service, user);
    await dataSource.query(
      `UPDATE canva_connections SET access_expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [user],
    );
    fake.calls.length = 0;
    fake.refreshDelayMs = 300;
    const resolved = await service.resolve(user);
    if (resolved === undefined) throw new Error('unavailable');

    const tokens = await Promise.all([
      service.accessToken(user, resolved),
      service.accessToken(user, resolved),
      service.accessToken(user, resolved),
    ]);
    const refreshes = fake.calls.filter((call) => call.path === '/v1/oauth/token');
    expect(refreshes).toHaveLength(1);
    expect(new URLSearchParams(refreshes[0]?.body).get('refresh_token')).toBe('rt-1');
    expect(new Set(tokens)).toEqual(new Set(['at-2']));

    const row = await dataSource.manager.findOneOrFail(CanvaConnectionRow, {
      where: { userId: user },
    });
    expect(vault.open('canva_connections.refresh_token', row.refreshTokenEncrypted)).toBe('rt-2');
    expect(row.accessExpiresAt.getTime()).toBeGreaterThan(Date.now() + 3_600_000);
  });

  it('marks the connection reconnect when Canva refuses the refresh', async () => {
    const { service } = world();
    const user = randomUUID();
    await connected(service, user);
    await dataSource.query(
      `UPDATE canva_connections SET access_expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [user],
    );
    fake.refuseRefresh = true;
    const resolved = await service.resolve(user);
    if (resolved === undefined) throw new Error('unavailable');
    expect((await refusal(service.accessToken(user, resolved))).reason).toBe('reconnect');
    expect((await service.status(user)).status).toBe('reconnect');
    // And it is not retried: a reconnect needs the person.
    fake.calls.length = 0;
    expect((await refusal(service.accessToken(user, resolved))).reason).toBe('reconnect');
    expect(fake.calls).toHaveLength(0);
  });

  it('leaves the connection connected when Canva does not answer a refresh', async () => {
    const { service, editors } = world();
    const user = randomUUID();
    const event = randomUUID();
    editors.add(`${user}:${event}`);
    await connected(service, user);
    await dataSource.query(
      `UPDATE canva_connections SET access_expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [user],
    );
    fake.failRefresh = true;
    expect((await refusal(service.openDesign(as(user), event))).reason).toBe('upstream');
    expect((await service.status(user)).status).toBe('connected');
    // Nothing was spent: the refresh token kept is still the one Canva issued.
    const row = await dataSource.manager.findOneOrFail(CanvaConnectionRow, {
      where: { userId: user },
    });
    expect(vault.open('canva_connections.refresh_token', row.refreshTokenEncrypted)).toBe('rt-1');
  });

  it('opens one design per person and event, reopens it, and lets only an editor in', async () => {
    const { service, editors } = world();
    const user = randomUUID();
    const event = randomUUID();
    await connected(service, user);
    const principal = as(user);

    expect((await refusal(service.openDesign(principal, event))).reason).toBe('forbidden');
    editors.add(`${user}:${event}`);

    const first = await service.openDesign(principal, event);
    expect(first.editUrl).toBe(`${fake.base}/edit/new`);
    const create = fake.calls.find((call) => call.path === '/v1/designs');
    expect(JSON.parse(create?.body ?? '{}')).toMatchObject({
      design_type: { type: 'custom', width: 1080, height: 1080 },
    });
    expect(create?.headers.authorization).toBe('Bearer at-1');

    const again = await service.openDesign(principal, event);
    expect(again.editUrl).toBe(`${fake.base}/edit/again`);
    expect(fake.calls.filter((call) => call.path === '/v1/designs')).toHaveLength(1);
    const rows = await dataSource.manager.find(CanvaDesignRow, { where: { userId: user } });
    expect(rows).toHaveLength(1);
  });

  it('imports through the upload pipeline, from an allowed host only, under the cap', async () => {
    const user = randomUUID();
    const event = randomUUID();
    const principal = as(user);

    // The fake's download is on 127.0.0.1, allowed here because this is not production.
    const ok = world();
    ok.editors.add(`${user}:${event}`);
    await connected(ok.service, user);
    expect((await refusal(ok.service.importDesign(principal, event))).reason).toBe('no_design');
    await ok.service.openDesign(principal, event);
    fake.exportPolls = 3;
    await ok.service.importDesign(principal, event);
    expect(ok.ingested).toHaveLength(1);
    expect(ok.ingested[0]?.request).toEqual({ ownerType: 'event', ownerId: event });
    expect(ok.ingested[0]?.bytes.equals(PNG)).toBe(true);
    expect(
      fake.calls.filter((call) => call.path === '/v1/exports/job-1').length,
    ).toBeGreaterThanOrEqual(3);
    const [design] = await dataSource.manager.find(CanvaDesignRow, { where: { userId: user } });
    expect(design?.importedAt).not.toBeNull();

    // An export URL on a host that is not listed is never fetched.
    fake.exportUrl = () => 'https://elsewhere.example/poster.png';
    const elsewhere = world();
    elsewhere.editors.add(`${user}:${event}`);
    expect((await refusal(elsewhere.service.importDesign(principal, event))).reason).toBe(
      'export_failed',
    );
    expect(elsewhere.media.ingest).not.toHaveBeenCalled();

    // Over the cap: refused, nothing ingested, nothing left on disk.
    fake.exportUrl = (base) => `${base}/download/poster.png`;
    fake.exportBytes = Buffer.alloc(4_096, 1);
    const capped = world({ maxBytes: 1_024 });
    capped.editors.add(`${user}:${event}`);
    const refused = await refusal(capped.service.importDesign(principal, event));
    expect(refused.reason).toBe('export_failed');
    expect(refused.message).toBe('That design is too large to bring back.');
    expect(capped.media.ingest).not.toHaveBeenCalled();
  });

  it('is unavailable when the redirect URI is not in the allow-list', async () => {
    const { service } = world({ redirectUris: ['https://elsewhere.test/api/canva/callback'] });
    expect((await service.status(randomUUID())).available).toBe(false);
    expect((await refusal(service.connect(as(randomUUID()), null))).reason).toBe('unavailable');
  });

  it('reads the flag for the caller, so a beta cohort reaches only its members (q1269)', async () => {
    const owner = randomUUID();
    const { service } = world({ cohort: [owner] });
    expect((await service.status(owner)).available).toBe(true);
    const stranger = randomUUID();
    expect((await service.status(stranger)).available).toBe(false);
    expect((await refusal(service.connect(as(stranger), null))).reason).toBe('unavailable');
    expect((await service.connect(as(owner), null)).authorizationUrl).toContain('client_id=');
  });

  it('erases an account’s connection and designs, revoking the refresh token first', async () => {
    const { service, editors } = world();
    const user = randomUUID();
    const event = randomUUID();
    editors.add(`${user}:${event}`);
    await connected(service, user);
    await service.openDesign(as(user), event);
    fake.calls.length = 0;

    expect(await service.erase(user)).toEqual({ connections: 1, designs: 1 });
    const revoke = fake.calls.find((call) => call.path === '/v1/oauth/revoke');
    expect(new URLSearchParams(revoke?.body).get('token')).toBe('rt-1');
    expect(await dataSource.manager.count(CanvaConnectionRow, { where: { userId: user } })).toBe(0);
    expect(await dataSource.manager.count(CanvaDesignRow, { where: { userId: user } })).toBe(0);
  });
});
