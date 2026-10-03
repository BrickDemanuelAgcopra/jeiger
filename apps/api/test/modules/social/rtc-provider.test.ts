/**
 * Relay credentials — the three adapters behind `calls.rtc_provider`
 * (TASK-104a · `SOC-3`). Each vendor contract is the one recorded in
 * `rtc-provider.ts`'s header; the fetch is a fake, so these tests prove the
 * request JEIGER sends and what it keeps of the answer.
 */

import { describe, expect, it, vi } from 'vitest';
import { configKey, type ConfigKey } from '@jeiger/contracts';

import {
  CloudflareTurnAdapter,
  IceServerService,
  RtcUnavailableError,
  TurnRestAdapter,
  TwilioTurnAdapter,
  iceServersFrom,
  turnRestCredential,
  type RtcFetch,
} from '../../../src/modules/social/calls/rtc-provider.js';

const USER = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-10-03T12:00:00.000Z');

function env(values: Record<string, string | undefined>) {
  return { optional: (key: string) => values[key] } as never;
}

function fetchAnswering(status: number, body: unknown) {
  return vi.fn<RtcFetch>(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

describe('the TURN REST shared-secret scheme', () => {
  it('signs `<expiry>:<opaque name>` with HMAC-SHA1, base64 — the value coturn recomputes', () => {
    // The credential half cross-checked with `openssl dgst -sha1 -hmac` (2026-10-03).
    const { username, credential } = turnRestCredential(
      'north-tower-secret',
      USER,
      new Date('2026-10-03T13:00:00Z'),
    );
    expect(username).toBe('1791032400:4e2bdab454d79d79c89b0ce4');
    expect(credential).toBe('YUHwf9DI/dxJGUB+RfqgEDhHTeM=');
    // The TURN server's own log never carries the account id.
    expect(username).not.toContain(USER);
  });

  it('issues credentials for the deployment’s own addresses, expiring after the TTL', async () => {
    const adapter = new TurnRestAdapter(
      env({ TURN_SHARED_SECRET: 'north-tower-secret' }),
      () => NOW,
    );
    const servers = await adapter.issue({
      userId: USER,
      ttlSeconds: 3_600,
      turnUrls: ['turns:turn.example.org:443?transport=tcp', 'stun:turn.example.org:3478'],
    });
    expect(servers).toEqual([
      {
        urls: ['turns:turn.example.org:443?transport=tcp', 'stun:turn.example.org:3478'],
        username: '1791032400:4e2bdab454d79d79c89b0ce4',
        credential: 'YUHwf9DI/dxJGUB+RfqgEDhHTeM=',
      },
    ]);
  });

  it('is unconfigured without the secret or without an address', async () => {
    expect(new TurnRestAdapter(env({})).configured(['turn:a.example:3478'])).toBe(false);
    expect(new TurnRestAdapter(env({ TURN_SHARED_SECRET: 's' })).configured([])).toBe(false);
    await expect(
      new TurnRestAdapter(env({})).issue({
        userId: USER,
        ttlSeconds: 60,
        turnUrls: ['turn:a.example'],
      }),
    ).rejects.toBeInstanceOf(RtcUnavailableError);
  });
});

describe('Cloudflare Realtime TURN', () => {
  const keys = { CLOUDFLARE_TURN_KEY_ID: 'key id/1', CLOUDFLARE_TURN_API_TOKEN: 'cf-token' };

  it('POSTs { ttl } with the bearer token to generate-ice-servers, and keeps the usable addresses', async () => {
    const fetcher = fetchAnswering(201, {
      iceServers: [
        { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
        {
          urls: [
            'turn:turn.cloudflare.com:3478?transport=udp',
            'turn:turn.cloudflare.com:53?transport=udp',
            'turns:turn.cloudflare.com:443?transport=tcp',
            'https://not-an-ice-server.example',
          ],
          username: 'cf-user',
          credential: 'cf-pass',
        },
      ],
      extra: 'a vendor adds fields',
    });
    const servers = await new CloudflareTurnAdapter(env(keys), fetcher).issue({
      userId: USER,
      ttlSeconds: 900,
      turnUrls: [],
    });

    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe(
      'https://rtc.live.cloudflare.com/v1/turn/keys/key%20id%2F1/credentials/generate-ice-servers',
    );
    expect(init).toMatchObject({
      method: 'POST',
      headers: { authorization: 'Bearer cf-token', 'content-type': 'application/json' },
      body: '{"ttl":900}',
    });
    expect(servers).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: 'cf-user',
        credential: 'cf-pass',
      },
    ]);
  });

  it.each([
    ['a refusal', fetchAnswering(401, { error: 'bad token' })],
    [
      'an answer with no usable address',
      fetchAnswering(201, { iceServers: [{ urls: 'http://x' }] }),
    ],
    ['an unreadable answer', fetchAnswering(201, 'nonsense')],
    [
      'no answer at all',
      vi.fn<RtcFetch>(async () => {
        throw new Error('ECONNRESET');
      }),
    ],
  ])('resolves unavailable on %s', async (_label, fetcher) => {
    await expect(
      new CloudflareTurnAdapter(env(keys), fetcher).issue({
        userId: USER,
        ttlSeconds: 60,
        turnUrls: [],
      }),
    ).rejects.toBeInstanceOf(RtcUnavailableError);
  });

  it('is unconfigured unless both the key id and its token are deployed', () => {
    expect(new CloudflareTurnAdapter(env({ CLOUDFLARE_TURN_KEY_ID: 'k' })).configured()).toBe(
      false,
    );
    expect(new CloudflareTurnAdapter(env(keys)).configured()).toBe(true);
  });
});

describe('Twilio Network Traversal', () => {
  const account = { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'made-up-token' };

  it('POSTs Ttl as a form to Tokens.json with Basic auth, and reads ice_servers', async () => {
    const fetcher = fetchAnswering(201, {
      username: 'tw-user',
      password: 'tw-pass',
      ttl: '3600',
      ice_servers: [
        { url: 'stun:global.stun.twilio.com:3478', urls: 'stun:global.stun.twilio.com:3478' },
        {
          url: 'turn:global.turn.twilio.com:3478?transport=udp',
          urls: 'turn:global.turn.twilio.com:3478?transport=udp',
          username: 'tw-user',
          credential: 'tw-pass',
        },
      ],
    });
    const servers = await new TwilioTurnAdapter(env(account), fetcher).issue({
      userId: USER,
      ttlSeconds: 200_000,
      turnUrls: [],
    });

    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtest/Tokens.json');
    expect(init).toMatchObject({
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from('ACtest:made-up-token').toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      // Capped at Twilio's 24 hours.
      body: 'Ttl=86400',
    });
    expect(servers).toEqual([
      { urls: ['stun:global.stun.twilio.com:3478'] },
      {
        urls: ['turn:global.turn.twilio.com:3478?transport=udp'],
        username: 'tw-user',
        credential: 'tw-pass',
      },
    ]);
  });

  it('is unconfigured without the account pair', () => {
    expect(new TwilioTurnAdapter(env({ TWILIO_ACCOUNT_SID: 'ACtest' })).configured()).toBe(false);
  });
});

describe('iceServersFrom', () => {
  it('drops entries it cannot read and caps what it keeps', () => {
    expect(iceServersFrom('x')).toEqual([]);
    expect(iceServersFrom([null, 1, { urls: [] }, { url: 'turn:a.example:3478' }])).toEqual([
      { urls: ['turn:a.example:3478'] },
    ]);
    const many = Array.from({ length: 20 }, (_, index) => ({
      urls: `turn:h${String(index)}.example:3478`,
    }));
    expect(iceServersFrom(many)).toHaveLength(10);
  });
});

describe('IceServerService', () => {
  function build(
    provider: string,
    values: Record<string, string | undefined>,
    turnUrls: string[] = [],
  ) {
    const config = {
      get: vi.fn(async (key: ConfigKey) => {
        if (key === 'calls.rtc_provider') return provider;
        if (key === 'calls.turn') return { urls: turnUrls, ttlSeconds: 600 };
        return configKey(key)?.default;
      }),
    };
    const fetcher = fetchAnswering(201, { iceServers: [{ urls: ['turn:t.example:3478'] }] });
    const service = new IceServerService(
      config as never,
      new TurnRestAdapter(env(values), () => NOW),
      new CloudflareTurnAdapter(env(values), fetcher),
      new TwilioTurnAdapter(env(values), fetcher),
      () => NOW,
    );
    return { service, fetcher };
  }

  it('ships unavailable: `none` mints nothing and asks nobody', async () => {
    const { service, fetcher } = build('none', { TURN_SHARED_SECRET: 's' }, ['turn:t.example']);
    expect(await service.available()).toBe(false);
    expect(await service.status()).toEqual({
      name: 'none',
      configured: false,
      ttlSeconds: 600,
      turnUrls: ['turn:t.example'],
    });
    await expect(service.issue(USER)).rejects.toBeInstanceOf(RtcUnavailableError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses a chosen provider whose secret is not deployed, without calling it', async () => {
    const { service, fetcher } = build('cloudflare', {});
    await expect(service.issue(USER)).rejects.toBeInstanceOf(RtcUnavailableError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('issues through the chosen provider, expiring after calls.turn.ttlSeconds', async () => {
    const { service } = build('cloudflare', {
      CLOUDFLARE_TURN_KEY_ID: 'k',
      CLOUDFLARE_TURN_API_TOKEN: 't',
    });
    expect(await service.issue(USER)).toEqual({
      provider: 'cloudflare',
      iceServers: [{ urls: ['turn:t.example:3478'] }],
      expiresAt: new Date(NOW.getTime() + 600_000),
    });
  });
});
