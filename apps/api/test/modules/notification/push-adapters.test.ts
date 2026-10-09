/**
 * The push channel's transport, which P09 left as a seam and P34 completed.
 *
 * Nothing here touches a network or a credential: both vendors are reached
 * through `PushHttp`, which is one `post` method, and the signing keys are
 * generated in-process. That is the point of the port — "nobody can make
 * SendGrid fail on demand" applies to Apple returning `410 Gone` for a
 * specific token even more strongly.
 *
 * The assertions worth reading are the pruning ones. A token marked dead when
 * it was not silently unsubscribes a phone; a token left alive when it is dead
 * makes every future trigger fail. Both failures are invisible from the
 * outside, which is why each one has a test naming the vendor's exact answer.
 */

import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import type { DeviceDisabledReason, PushPlatform } from '@jeiger/contracts';
import {
  ApnsPushAdapter,
  apnsReason,
  payload,
} from '../../../src/modules/notification/providers/apns-push.adapter.js';
import {
  FcmPushAdapter,
  describeFcmError,
} from '../../../src/modules/notification/providers/fcm-push.adapter.js';
import { NoProviderConfiguredError } from '../../../src/modules/notification/providers/provider.types.js';
import {
  PushAdapter,
  PushTargetsUnusableError,
} from '../../../src/modules/notification/providers/push.adapter.js';
import type {
  PushContent,
  PushHttp,
  PushHttpRequest,
  PushHttpResponse,
  PushTransport,
} from '../../../src/modules/notification/providers/push.types.js';

/* -------------------------------------------------------------------------- */
/* Harness                                                                    */
/* -------------------------------------------------------------------------- */

function fakeEnv(values: Record<string, string | undefined>): EnvService {
  return {
    get: (key: string) => {
      const value = values[key];
      if (value === undefined) throw new Error(`${key} is not set`);
      return value;
    },
    optional: (key: string) => values[key],
    isProduction: false,
  } as unknown as EnvService;
}

/** Records every request and answers from a queue of scripted responses. */
class ScriptedHttp implements PushHttp {
  readonly requests: PushHttpRequest[] = [];
  private readonly responses: (PushHttpResponse | Error)[];

  constructor(responses: (PushHttpResponse | Error)[]) {
    this.responses = [...responses];
  }

  async post(request: PushHttpRequest): Promise<PushHttpResponse> {
    this.requests.push(request);
    const next = this.responses.shift();
    if (next === undefined) throw new Error('ScriptedHttp ran out of responses');
    if (next instanceof Error) throw next;
    return next;
  }
}

function target(token: string, platform: PushPlatform) {
  return { token, platform } as const;
}

const MESSAGE: PushContent = {
  title: 'Your turn',
  body: 'Round 2 is open',
  data: { deepLink: 'jeiger://play/1' },
};

/* -------------------------------------------------------------------------- */
/* Credentials, generated rather than fixtured                                */
/* -------------------------------------------------------------------------- */

let serviceAccountPath: string;
let apnsKeyPath: string;

beforeAll(() => {
  const directory = mkdtempSync(join(tmpdir(), 'jeiger-push-'));

  // A real RSA key, so `importPKCS8` and the RS256 signature are genuinely
  // exercised. A fixture PEM in the repo would be a private key in git.
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2_048 });
  serviceAccountPath = join(directory, 'service-account.json');
  writeFileSync(
    serviceAccountPath,
    JSON.stringify({
      type: 'service_account',
      project_id: 'jeiger-test',
      client_email: 'pusher@jeiger-test.iam.gserviceaccount.com',
      private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    }),
  );

  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  apnsKeyPath = join(directory, 'AuthKey_ABC123.p8');
  writeFileSync(apnsKeyPath, ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
});

function fcmEnv(): EnvService {
  return fakeEnv({
    FCM_PROJECT_ID: 'jeiger-test',
    FCM_SERVICE_ACCOUNT_PATH: serviceAccountPath,
  });
}

function apnsEnv(environment?: string): EnvService {
  return fakeEnv({
    APNS_TEAM_ID: 'TEAM123456',
    APNS_KEY_ID: 'ABC123',
    APNS_PRIVATE_KEY_PATH: apnsKeyPath,
    APNS_BUNDLE_ID: 'com.jeiger.consumer',
    ...(environment === undefined ? {} : { APNS_ENVIRONMENT: environment }),
  });
}

const TOKEN_OK: PushHttpResponse = {
  status: 200,
  body: JSON.stringify({ access_token: 'ya29.fake', expires_in: 3_600 }),
};

/* -------------------------------------------------------------------------- */
/* FCM                                                                        */
/* -------------------------------------------------------------------------- */

describe('FcmPushAdapter — configuration', () => {
  it('needs the project id and the service account together', () => {
    expect(new FcmPushAdapter(fakeEnv({})).isConfigured()).toBe(false);
    expect(new FcmPushAdapter(fakeEnv({ FCM_PROJECT_ID: 'p' })).isConfigured()).toBe(false);
    expect(new FcmPushAdapter(fakeEnv({ FCM_SERVICE_ACCOUNT_PATH: '/x' })).isConfigured()).toBe(
      false,
    );
    expect(new FcmPushAdapter(fcmEnv()).isConfigured()).toBe(true);
  });
});

describe('FcmPushAdapter — sending', () => {
  it('exchanges a signed assertion for an access token, then posts to v1', async () => {
    const http = new ScriptedHttp([
      TOKEN_OK,
      { status: 200, body: JSON.stringify({ name: 'projects/jeiger-test/messages/1:2' }) },
    ]);
    const adapter = new FcmPushAdapter(fcmEnv(), http);

    const [delivery] = await adapter.send(MESSAGE, [target('android-1', 'android')]);

    expect(delivery).toMatchObject({
      token: 'android-1',
      ok: true,
      unregistered: false,
      messageId: 'projects/jeiger-test/messages/1:2',
    });

    const [exchange, send] = http.requests;
    expect(exchange?.origin).toBe('https://oauth2.googleapis.com');
    const grant = new URLSearchParams(exchange?.body ?? '');
    expect(grant.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    // Three dot-separated segments: the assertion really was signed.
    expect((grant.get('assertion') ?? '').split('.')).toHaveLength(3);

    expect(send?.origin).toBe('https://fcm.googleapis.com');
    expect(send?.path).toBe('/v1/projects/jeiger-test/messages:send');
    expect(send?.headers['authorization']).toBe('Bearer ya29.fake');
    expect(JSON.parse(send?.body ?? '{}')).toMatchObject({
      message: {
        token: 'android-1',
        notification: { title: 'Your turn', body: 'Round 2 is open' },
        data: { deepLink: 'jeiger://play/1' },
        // Doze can hold a `normal` push for minutes, which for a cycle
        // deadline is a forfeit.
        android: { priority: 'high' },
      },
    });
  });

  it('caches the access token across sends and re-signs when it expires', async () => {
    const message = { status: 200, body: '{}' };
    const http = new ScriptedHttp([
      { status: 200, body: JSON.stringify({ access_token: 'first', expires_in: 3_600 }) },
      message,
      message,
      { status: 200, body: JSON.stringify({ access_token: 'second', expires_in: 3_600 }) },
      message,
    ]);
    const adapter = new FcmPushAdapter(fcmEnv(), http);

    await adapter.send(MESSAGE, [target('a', 'android')]);
    await adapter.send(MESSAGE, [target('b', 'android')]);

    // Two sends, one exchange.
    expect(http.requests.filter((request) => request.path.includes('token'))).toHaveLength(1);

    // Past the skew window, so the next send re-signs.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 3_600_000);
      await adapter.send(MESSAGE, [target('c', 'android')]);
    } finally {
      vi.useRealTimers();
    }

    const exchanges = http.requests.filter((request) => request.path.includes('token'));
    expect(exchanges).toHaveLength(2);
    expect(http.requests.at(-1)?.headers['authorization']).toBe('Bearer second');
  });

  it('de-duplicates the exchange when a burst starts several sends at once', async () => {
    let exchanges = 0;
    const http: PushHttp = {
      post: async (request) => {
        if (request.path.includes('token')) {
          exchanges += 1;
          // Resolve on a later turn, so the concurrent callers really overlap.
          await new Promise((resolve) => setImmediate(resolve));
          return TOKEN_OK;
        }
        return { status: 200, body: '{}' };
      },
    };
    const adapter = new FcmPushAdapter(fcmEnv(), http);

    await Promise.all([
      adapter.send(MESSAGE, [target('a', 'android')]),
      adapter.send(MESSAGE, [target('b', 'android')]),
      adapter.send(MESSAGE, [target('c', 'android')]),
    ]);

    expect(exchanges).toBe(1);
  });

  it('marks a token unregistered, and only for a permanent error', async () => {
    const gone = {
      status: 404,
      body: JSON.stringify({
        error: {
          status: 'NOT_FOUND',
          message: 'Requested entity was not found.',
          details: [{ errorCode: 'UNREGISTERED' }],
        },
      }),
    };
    const busy = {
      status: 503,
      body: JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'try later' } }),
    };
    const http = new ScriptedHttp([TOKEN_OK, gone, busy]);
    const adapter = new FcmPushAdapter(fcmEnv(), http);

    const deliveries = await adapter.send(MESSAGE, [
      target('dead', 'android'),
      target('busy', 'android'),
    ]);

    expect(deliveries[0]).toMatchObject({ ok: false, unregistered: true });
    // A 503 is Google asking for a retry, not a dead handset.
    expect(deliveries[1]).toMatchObject({ ok: false, unregistered: false });
  });

  it('reports a transport failure without implicating the token', async () => {
    const http = new ScriptedHttp([TOKEN_OK, new Error('socket hang up')]);
    const adapter = new FcmPushAdapter(fcmEnv(), http);

    const [delivery] = await adapter.send(MESSAGE, [target('a', 'android')]);
    expect(delivery).toMatchObject({ ok: false, unregistered: false });
    expect(delivery?.error).toContain('socket hang up');
  });

  it('refuses a service-account file that is not one, by name', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'jeiger-push-bad-'));
    const path = join(directory, 'not-a-key.json');
    writeFileSync(path, JSON.stringify({ hello: 'world' }));

    const adapter = new FcmPushAdapter(
      fakeEnv({ FCM_PROJECT_ID: 'p', FCM_SERVICE_ACCOUNT_PATH: path }),
      new ScriptedHttp([]),
    );

    await expect(adapter.send(MESSAGE, [target('a', 'android')])).rejects.toThrow(
      /not a Google service-account JSON/u,
    );
  });

  it('never echoes the assertion when the exchange is refused', async () => {
    const http = new ScriptedHttp([{ status: 400, body: '{"error":"invalid_grant"}' }]);
    const adapter = new FcmPushAdapter(fcmEnv(), http);

    // The body can contain parts of the assertion, and this string reaches a
    // dead-letter record and a log line.
    await expect(adapter.send(MESSAGE, [target('a', 'android')])).rejects.toThrow(
      /token exchange failed with 400/u,
    );
    await expect(adapter.send(MESSAGE, [target('a', 'android')])).rejects.not.toThrow(
      /invalid_grant/u,
    );
  });
});

describe('describeFcmError', () => {
  it('prefers the specific errorCode over the generic status', () => {
    expect(
      describeFcmError(
        JSON.stringify({
          error: { status: 'NOT_FOUND', message: 'gone', details: [{ errorCode: 'UNREGISTERED' }] },
        }),
      ),
    ).toEqual({ status: 'UNREGISTERED', detail: 'gone' });
  });

  it('falls back to the status when there are no details', () => {
    expect(describeFcmError(JSON.stringify({ error: { status: 'UNAVAILABLE' } }))).toEqual({
      status: 'UNAVAILABLE',
      detail: '(no message)',
    });
  });

  it('survives a body that is not JSON at all', () => {
    expect(describeFcmError('<html>502</html>')).toEqual({
      status: '',
      detail: '<html>502</html>',
    });
  });
});

/* -------------------------------------------------------------------------- */
/* APNs                                                                       */
/* -------------------------------------------------------------------------- */

describe('ApnsPushAdapter — configuration', () => {
  it('needs all four values', () => {
    expect(new ApnsPushAdapter(fakeEnv({})).isConfigured()).toBe(false);
    expect(
      new ApnsPushAdapter(
        fakeEnv({ APNS_TEAM_ID: 't', APNS_KEY_ID: 'k', APNS_PRIVATE_KEY_PATH: '/x' }),
      ).isConfigured(),
    ).toBe(false);
    expect(new ApnsPushAdapter(apnsEnv()).isConfigured()).toBe(true);
  });

  it('defaults to the production host, because the sandbox prunes real tokens', async () => {
    const http = new ScriptedHttp([
      { status: 200, body: '' },
      { status: 200, body: '' },
    ]);

    await new ApnsPushAdapter(apnsEnv(), http).send(MESSAGE, [target('a', 'ios')]);
    expect(http.requests[0]?.origin).toBe('https://api.push.apple.com');

    await new ApnsPushAdapter(apnsEnv('sandbox'), http).send(MESSAGE, [target('a', 'ios')]);
    expect(http.requests[1]?.origin).toBe('https://api.sandbox.push.apple.com');
  });
});

describe('ApnsPushAdapter — sending', () => {
  it('sends the four headers Apple requires and the token in the path', async () => {
    const http = new ScriptedHttp([{ status: 200, body: '' }]);
    const adapter = new ApnsPushAdapter(apnsEnv(), http);

    const [delivery] = await adapter.send(MESSAGE, [target('ios-1', 'ios')]);
    expect(delivery).toMatchObject({ token: 'ios-1', ok: true, unregistered: false });

    const request = http.requests[0];
    expect(request?.path).toBe('/3/device/ios-1');
    // Omitting apns-topic is a 400 MissingTopic that reads like a code bug.
    expect(request?.headers['apns-topic']).toBe('com.jeiger.consumer');
    expect(request?.headers['apns-push-type']).toBe('alert');
    expect(request?.headers['apns-priority']).toBe('10');
    expect(request?.headers['authorization']).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/u);
  });

  it('reuses one provider token across sends', async () => {
    const http = new ScriptedHttp([
      { status: 200, body: '' },
      { status: 200, body: '' },
    ]);
    const adapter = new ApnsPushAdapter(apnsEnv(), http);

    await adapter.send(MESSAGE, [target('a', 'ios')]);
    await adapter.send(MESSAGE, [target('b', 'ios')]);

    // Apple's own guidance: reuse a provider token for its lifetime rather than
    // minting one per notification.
    expect(http.requests[0]?.headers['authorization']).toBe(
      http.requests[1]?.headers['authorization'],
    );
  });

  it('prunes on 410 and on BadDeviceToken, and not on 429', async () => {
    const http = new ScriptedHttp([
      { status: 410, body: JSON.stringify({ reason: 'Unregistered' }) },
      { status: 400, body: JSON.stringify({ reason: 'BadDeviceToken' }) },
      { status: 429, body: JSON.stringify({ reason: 'TooManyRequests' }) },
    ]);
    const adapter = new ApnsPushAdapter(apnsEnv(), http);

    const deliveries = await adapter.send(MESSAGE, [
      target('gone', 'ios'),
      target('bad', 'ios'),
      target('busy', 'ios'),
    ]);

    expect(deliveries.map((delivery) => delivery.unregistered)).toEqual([true, true, false]);
  });
});

describe('the APNs payload', () => {
  it('keeps custom keys out of Apple’s reserved aps namespace', () => {
    const parsed = JSON.parse(payload(MESSAGE)) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      aps: {
        alert: { title: 'Your turn', body: 'Round 2 is open' },
        sound: 'default',
        'mutable-content': 1,
      },
      // Beside `aps`, not inside it: an unknown key in `aps` is a 400.
      deepLink: 'jeiger://play/1',
    });
    expect((parsed['aps'] as Record<string, unknown>)['deepLink']).toBeUndefined();
  });

  it('reads Apple’s reason, and tolerates a body that is not JSON', () => {
    expect(apnsReason('{"reason":"BadDeviceToken"}')).toBe('BadDeviceToken');
    expect(apnsReason('')).toBe('');
    expect(apnsReason('gateway timeout')).toBe('');
  });
});

/* -------------------------------------------------------------------------- */
/* The fan-out                                                                */
/* -------------------------------------------------------------------------- */

/** A transport whose answers are scripted per token. */
function stubTransport(
  name: string,
  platform: PushPlatform,
  configured: boolean,
  answer: (token: string) => { ok: boolean; unregistered: boolean } | Error = () => ({
    ok: true,
    unregistered: false,
  }),
): PushTransport & { readonly seen: string[] } {
  const seen: string[] = [];
  return {
    name,
    platform,
    seen,
    isConfigured: () => configured,
    send: async (_message, targets) => {
      for (const one of targets) seen.push(one.token);
      return targets.map((one) => {
        const outcome = answer(one.token);
        if (outcome instanceof Error) throw outcome;
        return { token: one.token, ...outcome, messageId: outcome.ok ? `${name}-1` : undefined };
      });
    },
  };
}

function fakeDirectory() {
  const disabled: { token: string; reason: DeviceDisabledReason }[] = [];
  return {
    disabled,
    port: {
      targetsFor: async () => [],
      disable: async (token: string, reason: DeviceDisabledReason) => {
        disabled.push({ token, reason });
      },
    },
  };
}

function fanOut(
  fcm: PushTransport,
  apns: PushTransport,
  registry = fakeDirectory(),
): { adapter: PushAdapter; registry: ReturnType<typeof fakeDirectory> } {
  return {
    adapter: new PushAdapter(fcm as never, apns as never, registry.port),
    registry,
  };
}

describe('PushAdapter — the fan-out', () => {
  it('routes each token to the vendor that can reach it', async () => {
    const fcm = stubTransport('fcm', 'android', true);
    const apns = stubTransport('apns', 'ios', true);
    const { adapter } = fanOut(fcm, apns);

    await adapter.send({
      ...MESSAGE,
      tokens: [target('a1', 'android'), target('i1', 'ios'), target('a2', 'android')],
    });

    // An APNs token handed to FCM is not a failover; it is a bug.
    expect(fcm.seen).toEqual(['a1', 'a2']);
    expect(apns.seen).toEqual(['i1']);
  });

  it('is configured when either vendor is, so Android can ship first', () => {
    const { adapter: neither } = fanOut(
      stubTransport('fcm', 'android', false),
      stubTransport('apns', 'ios', false),
    );
    const { adapter: androidOnly } = fanOut(
      stubTransport('fcm', 'android', true),
      stubTransport('apns', 'ios', false),
    );

    expect(neither.isConfigured()).toBe(false);
    expect(androidOnly.isConfigured()).toBe(true);
  });

  it('succeeds when any device received it, rather than re-delivering on a retry', async () => {
    const fcm = stubTransport('fcm', 'android', true, () => ({ ok: true, unregistered: false }));
    const apns = stubTransport('apns', 'ios', true, () => ({ ok: false, unregistered: false }));
    const { adapter } = fanOut(fcm, apns);

    const result = await adapter.send({
      ...MESSAGE,
      tokens: [target('a1', 'android'), target('i1', 'ios')],
    });

    expect(result.messageId).toBe('fcm-1');
  });

  it('disables every token a vendor reported permanently gone', async () => {
    const fcm = stubTransport('fcm', 'android', true, (token) => ({
      ok: token !== 'dead',
      unregistered: token === 'dead',
    }));
    const { adapter, registry } = fanOut(fcm, stubTransport('apns', 'ios', true));

    await adapter.send({
      ...MESSAGE,
      tokens: [target('alive', 'android'), target('dead', 'android')],
    });

    expect(registry.disabled).toEqual([{ token: 'dead', reason: 'unregistered' }]);
  });

  it('dead-letters rather than retrying when every device is gone', async () => {
    const fcm = stubTransport('fcm', 'android', true, () => ({ ok: false, unregistered: true }));
    const { adapter, registry } = fanOut(fcm, stubTransport('apns', 'ios', true));

    await expect(adapter.send({ ...MESSAGE, tokens: [target('dead', 'android')] })).rejects.toThrow(
      PushTargetsUnusableError,
    );

    // The prune happens even on the path that throws, so the *next* trigger
    // logs `no_address` instead of dead-lettering again.
    expect(registry.disabled).toEqual([{ token: 'dead', reason: 'unregistered' }]);
  });

  it('retries a transient failure', async () => {
    const fcm = stubTransport('fcm', 'android', true, () => ({ ok: false, unregistered: false }));
    const { adapter } = fanOut(fcm, stubTransport('apns', 'ios', true));

    await expect(adapter.send({ ...MESSAGE, tokens: [target('a', 'android')] })).rejects.toThrow(
      /Every push delivery failed/u,
    );
  });

  it('answers NoProviderConfiguredError when no vendor is deployed at all', async () => {
    const { adapter } = fanOut(
      stubTransport('fcm', 'android', false),
      stubTransport('apns', 'ios', false),
    );

    // `ChannelProcessor` turns this into an `UnrecoverableError`: no number of
    // retries configures a provider.
    await expect(adapter.send({ ...MESSAGE, tokens: [target('a', 'android')] })).rejects.toThrow(
      NoProviderConfiguredError,
    );
  });

  it('keeps a token whose vendor is merely undeployed', async () => {
    const { adapter, registry } = fanOut(
      stubTransport('fcm', 'android', true),
      stubTransport('apns', 'ios', false),
    );

    await adapter.send({
      ...MESSAGE,
      tokens: [target('a1', 'android'), target('i1', 'ios')],
    });

    // The iOS token is fine and the deployment is not; deleting the row would
    // lose a real device the day the credentials arrive.
    expect(registry.disabled).toEqual([]);
  });

  it('does not lose one vendor’s successes when the other throws', async () => {
    const fcm = stubTransport('fcm', 'android', true);
    const apns = stubTransport('apns', 'ios', true, () => new Error('signing key vanished'));
    const { adapter } = fanOut(fcm, apns);

    const result = await adapter.send({
      ...MESSAGE,
      tokens: [target('a1', 'android'), target('i1', 'ios')],
    });

    expect(result.messageId).toBe('fcm-1');
  });

  it('refuses an empty fan-out rather than reporting a push nobody received', async () => {
    const { adapter } = fanOut(
      stubTransport('fcm', 'android', true),
      stubTransport('apns', 'ios', true),
    );

    await expect(adapter.send({ ...MESSAGE, tokens: [] })).rejects.toThrow(/no device tokens/u);
  });
});
