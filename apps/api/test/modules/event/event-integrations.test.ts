/**
 * Zoom and Google Calendar connections, and the Zoom meetings made through them
 * (`EVT-8`, `EVT-9`; feature map §11 "Zoom OAuth", "Google Calendar").
 *
 * - **The registry** resolves a provider only when the row is on, has a client id
 *   and its secret is deployed, and derives the redirect URI.
 * - **The flow**: `start` stores a single-use state bound to the account and the
 *   provider and returns an authorization URL with PKCE S256; `complete` refuses a
 *   state belonging to anybody else and spends it either way; Google without a
 *   refresh token is refused; tokens are stored only as vault envelopes.
 * - **Using a connection**: a fresh token is used as is; an expiring one is
 *   refreshed and the rotated pair stored; a refusal marks the connection for
 *   reconnection; a network failure does not.
 * - **The token endpoint**: Zoom gets HTTP Basic, Google gets the credentials in
 *   the body; a provider's error body never reaches the error.
 * - **Zoom meetings**: created with the wall-clock start in the event's zone,
 *   stored with its owner, never with the passcode in the audit; refused without
 *   a connection; moved and deleted by the listener without ever throwing.
 */

import { describe, expect, it, vi } from 'vitest';
import { INTEGRATION_OAUTH_DEFAULTS } from '@jeiger/contracts';

import {
  IntegrationConnections,
  IntegrationUnavailableError,
} from '../../../src/modules/event/integrations/integration-connections.service.js';
import {
  IntegrationHttp,
  IntegrationHttpError,
} from '../../../src/modules/event/integrations/integration-http.js';
import { IntegrationProviderRegistry } from '../../../src/modules/event/integrations/integration-provider.registry.js';
import { ZoomMeetingListener } from '../../../src/modules/event/online/zoom/zoom-meeting.listener.js';
import {
  zoomLocalStart,
  zoomMeetingBody,
  ZoomMeetings,
} from '../../../src/modules/event/online/zoom/zoom-meetings.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import {
  eventRow,
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  fakeEvents,
  FakeEventStore,
  ORGANIZER,
  OUTSIDER,
} from './support/event-fakes.js';

const NOW = new Date('2030-01-01T12:00:00.000Z');

const enabled = {
  zoom: { ...INTEGRATION_OAUTH_DEFAULTS.zoom, enabled: true, clientId: 'zoom-client' },
  google_calendar: {
    ...INTEGRATION_OAUTH_DEFAULTS.google_calendar,
    enabled: true,
    clientId: 'google-client',
  },
};

function registry(options: { oauth?: typeof enabled; secrets?: Record<string, string> } = {}) {
  const env = {
    optional: vi.fn(
      (key: string) =>
        (options.secrets ?? {
          ZOOM_OAUTH_CLIENT_SECRET: 'zs',
          GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: 'gs',
        })[key],
    ),
  };
  return new IntegrationProviderRegistry(
    fakeConfig({ 'integrations.oauth': options.oauth ?? enabled }),
    env as never,
  );
}

describe('IntegrationProviderRegistry', () => {
  it('resolves a provider with both halves and derives its redirect URI', async () => {
    expect(await registry().resolve('zoom')).toMatchObject({
      provider: 'zoom',
      clientId: 'zoom-client',
      clientSecret: 'zs',
      redirectUri: 'https://jeiger.com/settings/integrations/zoom/callback',
    });
  });

  it('is off when the row is off, the client id is blank, or the secret is not deployed', async () => {
    expect(
      await registry({ oauth: INTEGRATION_OAUTH_DEFAULTS as never }).resolve('zoom'),
    ).toBeUndefined();
    expect(
      await registry({ oauth: { ...enabled, zoom: { ...enabled.zoom, clientId: '' } } }).resolve(
        'zoom',
      ),
    ).toBeUndefined();
    expect(await registry({ secrets: {} }).resolve('google_calendar')).toBeUndefined();
  });
});

function fakeRedis() {
  const values = new Map<string, string>();
  return {
    values,
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
      return 'OK' as const;
    }),
    del: vi.fn(async (key: string) => (values.delete(key) ? 1 : 0)),
  };
}

const vault = {
  seal: vi.fn((field: string, value: string) => Buffer.from(`${field}|${value}`)),
  open: vi.fn((field: string, envelope: Buffer) => {
    const [sealedFor, value] = envelope.toString().split('|');
    if (sealedFor !== field) throw new Error('wrong column');
    return value ?? '';
  }),
};

function connections(
  options: { row?: Record<string, unknown>; http?: Partial<IntegrationHttp> } = {},
) {
  const redis = fakeRedis();
  const store = {
    row: options.row,
    listFor: vi.fn(async () => (options.row === undefined ? [] : [options.row])),
    find: vi.fn(async () => options.row),
    upsert: vi.fn(async () => undefined),
    storeRefreshed: vi.fn(async () => undefined),
    markError: vi.fn(async () => undefined),
    delete: vi.fn(async () => true),
  };
  const http = {
    exchangeCode: vi.fn(async () => ({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: new Date(NOW.getTime() + 3_600_000),
      scopes: ['meeting:write:meeting'],
    })),
    refresh: vi.fn(async () => ({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresAt: null,
      scopes: [],
    })),
    revoke: vi.fn(async () => true),
    ...options.http,
  };
  const service = new IntegrationConnections(
    registry(),
    store as never,
    http as never,
    vault as never,
    redis as never,
  );
  return { service, store, http, redis };
}

describe('IntegrationConnections — the flow', () => {
  it('starts with a single-use state bound to the account and PKCE S256', async () => {
    const { service, redis } = connections();
    const { authorizationUrl, expiresAt } = await service.start(ORGANIZER, 'google_calendar', NOW);
    const url = new URL(authorizationUrl);

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'google-client',
      redirect_uri: 'https://jeiger.com/settings/integrations/google_calendar/callback',
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
      scope: 'https://www.googleapis.com/auth/calendar.events',
    });
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(expiresAt.getTime() - NOW.getTime()).toBe(600_000);

    const [record] = [...redis.values.values()].map(
      (value) => JSON.parse(value) as Record<string, unknown>,
    );
    expect(record).toMatchObject({ userId: ORGANIZER, provider: 'google_calendar' });
    expect(JSON.stringify(record)).not.toContain(url.searchParams.get('code_challenge') ?? '-');
  });

  it('completes for the account that started it, sealing both tokens', async () => {
    const { service, store, http } = connections();
    const state = new URL(
      (await service.start(ORGANIZER, 'zoom', NOW)).authorizationUrl,
    ).searchParams.get('state')!;

    await service.complete(ORGANIZER, 'zoom', 'the-code', state, NOW);
    expect(http.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'zoom' }),
      'the-code',
      expect.any(String),
      NOW,
    );
    const [, , tokens] = store.upsert.mock.calls[0] as unknown as [
      string,
      string,
      Record<string, Buffer>,
    ];
    expect(tokens['accessTokenEncrypted']?.toString()).toBe(
      'event_integration_connections.access_token|access-1',
    );
    expect(tokens['refreshTokenEncrypted']?.toString()).toBe(
      'event_integration_connections.refresh_token|refresh-1',
    );
  });

  it('refuses somebody else’s state, or another provider’s, and spends the state either way', async () => {
    const { service, store, redis } = connections();
    const state = new URL(
      (await service.start(ORGANIZER, 'zoom', NOW)).authorizationUrl,
    ).searchParams.get('state')!;

    await expect(service.complete(OUTSIDER, 'zoom', 'code', state)).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(service.complete(ORGANIZER, 'zoom', 'code', state)).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(redis.values.size).toBe(0);

    const other = new URL(
      (await service.start(ORGANIZER, 'zoom', NOW)).authorizationUrl,
    ).searchParams.get('state')!;
    await expect(
      service.complete(ORGANIZER, 'google_calendar', 'code', other),
    ).rejects.toBeInstanceOf(EventRejectedError);
    expect(store.upsert).not.toHaveBeenCalled();
  });

  it('refuses a Google connection that granted no offline access', async () => {
    const { service, store } = connections({
      http: {
        exchangeCode: vi.fn(async () => ({
          accessToken: 'a',
          refreshToken: null,
          expiresAt: null,
          scopes: [],
        })),
      },
    });
    const state = new URL(
      (await service.start(ORGANIZER, 'google_calendar')).authorizationUrl,
    ).searchParams.get('state')!;
    await expect(
      service.complete(ORGANIZER, 'google_calendar', 'code', state),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(store.upsert).not.toHaveBeenCalled();
  });

  it('turns a refused code into a 400-shaped refusal', async () => {
    const { service } = connections({
      http: {
        exchangeCode: vi.fn(async () =>
          Promise.reject(new IntegrationHttpError(400, 'token exchange')),
        ),
      },
    });
    const state = new URL(
      (await service.start(ORGANIZER, 'zoom')).authorizationUrl,
    ).searchParams.get('state')!;
    await expect(service.complete(ORGANIZER, 'zoom', 'bad', state)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });
});

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  userId: ORGANIZER,
  provider: 'zoom',
  status: 'active',
  accessTokenEncrypted: Buffer.from('event_integration_connections.access_token|access-1'),
  refreshTokenEncrypted: Buffer.from('event_integration_connections.refresh_token|refresh-1'),
  accessExpiresAt: new Date(NOW.getTime() + 3_600_000),
  scopes: [],
  createdAt: NOW,
  ...overrides,
});

describe('IntegrationConnections — using a connection', () => {
  it('uses a fresh token as it is', async () => {
    const { service, http } = connections({ row: row() });
    expect((await service.accessToken(ORGANIZER, 'zoom', NOW)).token).toBe('access-1');
    expect(http.refresh).not.toHaveBeenCalled();
  });

  it('refreshes a token about to expire and stores the rotated pair', async () => {
    const { service, http, store } = connections({
      row: row({ accessExpiresAt: new Date(NOW.getTime() + 30_000) }),
    });
    expect((await service.accessToken(ORGANIZER, 'zoom', NOW)).token).toBe('access-2');
    expect(http.refresh).toHaveBeenCalledWith(expect.anything(), 'refresh-1', NOW);
    const [, tokens] = store.storeRefreshed.mock.calls[0] as unknown as [
      string,
      Record<string, Buffer>,
    ];
    expect(tokens['refreshTokenEncrypted']?.toString()).toContain('refresh-2');
  });

  it('marks the connection for reconnection when the provider refuses the refresh, not on a network failure', async () => {
    const refused = connections({
      row: row({ accessExpiresAt: NOW }),
      http: {
        refresh: vi.fn(async () => Promise.reject(new IntegrationHttpError(401, 'token refresh'))),
      },
    });
    await expect(refused.service.accessToken(ORGANIZER, 'zoom', NOW)).rejects.toMatchObject({
      why: 'reconnect',
    });
    expect(refused.store.markError).toHaveBeenCalledWith('c1', 'refresh-http-401');

    const offline = connections({
      row: row({ accessExpiresAt: NOW }),
      http: {
        refresh: vi.fn(async () => Promise.reject(new IntegrationHttpError(0, 'token refresh'))),
      },
    });
    await expect(offline.service.accessToken(ORGANIZER, 'zoom', NOW)).rejects.toBeInstanceOf(
      IntegrationHttpError,
    );
    expect(offline.store.markError).not.toHaveBeenCalled();
  });

  it('answers why there is no token', async () => {
    await expect(connections().service.accessToken(ORGANIZER, 'zoom')).rejects.toMatchObject({
      why: 'not_connected',
    });
    await expect(
      connections({ row: row({ status: 'error' }) }).service.accessToken(ORGANIZER, 'zoom'),
    ).rejects.toMatchObject({
      why: 'reconnect',
    });
  });

  it('lists availability and connection without a token, and revokes on disconnect', async () => {
    const { service, http, store } = connections({ row: row() });
    const list = await service.list(ORGANIZER);
    expect(list).toEqual([
      {
        provider: 'zoom',
        available: true,
        connected: true,
        status: 'active',
        connectedAt: NOW.toISOString(),
      },
      {
        provider: 'google_calendar',
        available: true,
        connected: false,
        status: null,
        connectedAt: null,
      },
    ]);
    expect(JSON.stringify(list)).not.toContain('access-1');

    expect(await service.disconnect(ORGANIZER, 'zoom')).toBe(true);
    expect(http.revoke).toHaveBeenCalledWith(expect.anything(), 'refresh-1');
    expect(store.delete).toHaveBeenCalledWith(ORGANIZER, 'zoom');
  });
});

describe('IntegrationHttp', () => {
  const resolved = (provider: 'zoom' | 'google_calendar') => ({
    ...enabled[provider],
    provider,
    clientSecret: 'secret',
    redirectUri: 'https://jeiger.com/cb',
  });

  it('authenticates Zoom with HTTP Basic and Google in the body, and reads the token response', async () => {
    const fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'x y' }),
    }));
    const http = new IntegrationHttp(fetch as never);

    const tokens = await http.exchangeCode(resolved('zoom') as never, 'code', 'verifier', NOW);
    expect(tokens).toEqual({
      accessToken: 'a',
      refreshToken: 'r',
      expiresAt: new Date(NOW.getTime() + 3_600_000),
      scopes: ['x', 'y'],
    });
    const [zoomUrl, zoomInit] = fetch.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: URLSearchParams },
    ];
    expect(zoomUrl).toBe('https://zoom.us/oauth/token');
    expect(zoomInit.headers['authorization']).toBe(
      `Basic ${Buffer.from('zoom-client:secret').toString('base64')}`,
    );
    expect(zoomInit.body.get('client_secret')).toBeNull();
    expect(Object.fromEntries(zoomInit.body)).toMatchObject({
      grant_type: 'authorization_code',
      code_verifier: 'verifier',
    });

    await http.refresh(resolved('google_calendar') as never, 'r');
    const [googleUrl, googleInit] = fetch.mock.calls[1] as unknown as [
      string,
      { headers: Record<string, string>; body: URLSearchParams },
    ];
    expect(googleUrl).toBe('https://oauth2.googleapis.com/token');
    expect(googleInit.headers['authorization']).toBeUndefined();
    expect(Object.fromEntries(googleInit.body)).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'r',
      client_id: 'google-client',
      client_secret: 'secret',
    });
  });

  it('never puts a provider’s error body into the error', async () => {
    const http = new IntegrationHttp(
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: 'invalid_grant', code: 'the-code' }),
      })) as never,
    );
    const error = await http
      .exchangeCode(resolved('zoom') as never, 'the-code', 'v')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(IntegrationHttpError);
    expect((error as Error).message).toBe('token exchange failed with HTTP 400');
  });

  it('calls the API with a bearer token and treats 204 as no body', async () => {
    const fetch = vi.fn(async () => ({ ok: true, status: 204, json: async () => ({}) }));
    const http = new IntegrationHttp(fetch as never);
    expect(
      await http.api(resolved('zoom') as never, 'tok', 'DELETE', '/meetings/1', 'zoom delete'),
    ).toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      'https://api.zoom.us/v2/meetings/1',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({ authorization: 'Bearer tok' }),
      }),
    );
  });
});

describe('Zoom meetings (EVT-8)', () => {
  it('writes the wall-clock start in the event’s zone, across a DST change', () => {
    expect(zoomLocalStart(new Date('2026-10-24T17:00:00Z'), 'Europe/Berlin')).toBe(
      '2026-10-24T19:00:00',
    );
    expect(zoomLocalStart(new Date('2026-10-31T18:00:00Z'), 'Europe/Berlin')).toBe(
      '2026-10-31T19:00:00',
    );
    expect(
      zoomMeetingBody(
        eventRow({
          title: 'x'.repeat(250),
          startsAt: new Date('2026-10-31T18:00:00Z'),
          durationMin: 45,
        }),
      ),
    ).toEqual({
      topic: 'x'.repeat(200),
      type: 2,
      start_time: '2026-10-31T19:00:00',
      timezone: 'Europe/Berlin',
      duration: 45,
    });
  });
});

function meetings(options: { tokenError?: Error; api?: ReturnType<typeof vi.fn> } = {}) {
  const store = new FakeEventStore();
  const event = store.seed(
    eventRow({
      status: 'published',
      format: 'online',
      startsAt: new Date('2030-02-01T18:00:00Z'),
      durationMin: 60,
    }),
  );
  const access = { loadEditable: vi.fn(async () => store.eventRows.get(event.id)) };
  const capabilities = { assertAttributes: vi.fn(async () => undefined) };
  const connectionsFake = {
    accessToken: vi.fn(async () => {
      if (options.tokenError !== undefined) throw options.tokenError;
      return { token: 'tok', provider: { provider: 'zoom' } };
    }),
    markRefused: vi.fn(async () => undefined),
  };
  const http = {
    api:
      options.api ??
      vi.fn(async () => ({
        id: 81234567890,
        join_url: 'https://us02web.zoom.us/j/81234567890?pwd=x',
        password: 'z1',
      })),
  };
  const audit = fakeAudit();
  const events = fakeEvents();
  const rules = {
    check: vi.fn(async () => ({ onlineProvider: 'zoom' })),
  };
  const service = new ZoomMeetings(
    fakeDataSource(),
    access as never,
    store as never,
    capabilities as never,
    connectionsFake as never,
    http as never,
    rules as never,
    { forLocation: vi.fn(async () => ({})) } as never,
    audit as never,
    events as never,
  );
  return { service, store, event, http, audit, events, connectionsFake, capabilities };
}

describe('Zoom meetings — creating and keeping them in step', () => {
  const actor = {
    userId: ORGANIZER,
    entitlement: { userId: ORGANIZER, audience: 'organizer' as const },
  };

  it('creates the meeting in the organizer’s account and links it, keeping the passcode out of the audit', async () => {
    const { service, event, http, audit, events, capabilities } = meetings();
    const saved = await service.create(actor, event.id);

    expect(http.api).toHaveBeenCalledWith(
      { provider: 'zoom' },
      'tok',
      'POST',
      '/users/me/meetings',
      'zoom create meeting',
      expect.objectContaining({
        type: 2,
        start_time: '2030-02-01T19:00:00',
        timezone: 'Europe/Berlin',
        duration: 60,
      }),
    );
    expect(saved).toMatchObject({
      onlineUrl: 'https://us02web.zoom.us/j/81234567890?pwd=x',
      onlinePassword: 'z1',
      onlineProvider: 'zoom',
      onlineMeetingId: '81234567890',
      onlineMeetingOwnerId: ORGANIZER,
    });
    expect(capabilities.assertAttributes).toHaveBeenCalledWith(actor.entitlement, {
      format: 'online',
      isPaid: false,
    });
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('z1');
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('pwd=');
    expect(events.updated).toHaveBeenCalledWith(expect.objectContaining({ change: 'details' }));
  });

  it('asks for a connection first, and refuses a second meeting and an in-person event', async () => {
    const unconnected = meetings({
      tokenError: new IntegrationUnavailableError('zoom', 'not_connected'),
    });
    await expect(unconnected.service.create(actor, unconnected.event.id)).rejects.toMatchObject({
      reason: 'integration_required',
    });

    const twice = meetings();
    await twice.service.create(actor, twice.event.id);
    await expect(twice.service.create(actor, twice.event.id)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });

    const inPerson = meetings();
    await inPerson.store.update(inPerson.event.id, { format: 'in_person' });
    await expect(inPerson.service.create(actor, inPerson.event.id)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('marks the connection refused on a 401 and reports a provider failure otherwise', async () => {
    const refused = meetings({
      api: vi.fn(async () => Promise.reject(new IntegrationHttpError(401, 'zoom create meeting'))),
    });
    await expect(refused.service.create(actor, refused.event.id)).rejects.toMatchObject({
      reason: 'integration_required',
    });
    expect(refused.connectionsFake.markRefused).toHaveBeenCalledWith(ORGANIZER, 'zoom', 401);

    const broken = meetings({
      api: vi.fn(async () => Promise.reject(new IntegrationHttpError(500, 'zoom create meeting'))),
    });
    await expect(broken.service.create(actor, broken.event.id)).rejects.toMatchObject({
      reason: 'provider_failed',
    });
  });

  it('moves the meeting with the event and deletes it on cancellation, through the listener, never throwing', async () => {
    const world = meetings();
    await world.service.create(actor, world.event.id);
    const listener = new ZoomMeetingListener(world.service);
    const envelope = (name: string, change?: string) =>
      ({
        id: 'e',
        name,
        subject: { type: 'event', id: world.event.id },
        payload: { change },
      }) as never;

    world.http.api.mockClear();
    await listener.onUpdated(envelope('event.updated', 'hosts'));
    expect(world.http.api).not.toHaveBeenCalled();
    await listener.onUpdated(envelope('event.updated', 'schedule'));
    expect(world.http.api).toHaveBeenCalledWith(
      expect.anything(),
      'tok',
      'PATCH',
      '/meetings/81234567890',
      'zoom update meeting',
      expect.any(Object),
    );

    world.http.api.mockRejectedValueOnce(new IntegrationHttpError(404, 'zoom delete meeting'));
    await world.store.update(world.event.id, { status: 'cancelled' });
    await listener.onCancelled(envelope('event.cancelled'));
    expect(world.store.eventRows.get(world.event.id)).toMatchObject({
      onlineMeetingId: null,
      onlineMeetingOwnerId: null,
    });

    const failing = meetings();
    await failing.service.create(actor, failing.event.id);
    failing.http.api.mockRejectedValue(new Error('network'));
    await expect(
      new ZoomMeetingListener(failing.service).onUpdated({
        id: 'e',
        name: 'event.updated',
        subject: { type: 'event', id: failing.event.id },
        payload: { change: 'details' },
      } as never),
    ).resolves.toBeUndefined();
  });
});
