/**
 * The `openid-client` adapter's exchange half (`AUTH-1`).
 *
 * The provider is replaced at the one seam `openid-client` goes through for
 * every request — the global `fetch` — so the token endpoint, the discovery
 * document and Facebook's Graph `me` call answer from a table here, and what is
 * under test is ours: which failures become `exchange_failed` and which become
 * `provider_disabled`, how each provider's identity is read (Facebook's address
 * is verified by being returned at all), that a nonce is expected only where an
 * ID token is issued, that a discovered Configuration is reused for ten minutes
 * and no longer, and that Apple's is never reused because its secret is a
 * five-minute JWT minted per exchange.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { OauthProvider } from '@jeiger/contracts';
import { decodeJwt, exportPKCS8, generateKeyPair } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  AppleCredentials,
  OauthProviderRegistry,
} from '../../../src/modules/identity/oauth/oauth-provider.registry.js';
import {
  DISCOVERY_CACHE_MS,
  OpenIdClientAdapter,
} from '../../../src/modules/identity/oauth/openid-client.adapter.js';
import type { ResolvedOauthProvider } from '../../../src/modules/identity/oauth/oidc.types.js';

const REDIRECT = 'https://jeiger.com/auth/oauth/callback';
const ISSUER = 'https://provider.test';
const ENDPOINTS = {
  authorization: `${ISSUER}/dialog/oauth`,
  token: `${ISSUER}/oauth/access_token`,
  userinfo: `${ISSUER}/me?fields=id,name,email`,
};

type Route = (request: { url: string; body: string }) => Response;

let routes: Record<string, Route> = {};
let calls: { url: string; body: string }[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** One base64url JWT segment. */
function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** An ID token the code flow accepts: signatures are not checked over TLS. */
function idToken(claims: Record<string, unknown>, clientId: string): string {
  const now = Math.floor(Date.now() / 1_000);
  return [
    encode({ alg: 'RS256', typ: 'JWT' }),
    encode({ iss: ISSUER, aud: clientId, iat: now, exp: now + 300, ...claims }),
    Buffer.from('signature').toString('base64url'),
  ].join('.');
}

function settingsOf(
  provider: OauthProvider,
  patch: Partial<ResolvedOauthProvider> = {},
): ResolvedOauthProvider {
  return {
    provider,
    clientId: `${provider}-client`,
    clientSecret: 'secret',
    issuerUrl: undefined,
    endpoints: ENDPOINTS,
    scopes: ['openid', 'email'],
    redirectUri: REDIRECT,
    ...patch,
  } as ResolvedOauthProvider;
}

function adapterWith(
  settings: ResolvedOauthProvider | undefined,
  apple?: AppleCredentials,
): OpenIdClientAdapter {
  const registry = {
    resolve: async () => settings,
    appleCredentials: () => apple,
  } as unknown as OauthProviderRegistry;
  return new OpenIdClientAdapter(registry);
}

function exchangeInput(provider: OauthProvider) {
  return {
    provider,
    code: 'the-code',
    state: 'the-state',
    codeVerifier: 'v'.repeat(43),
    nonce: 'n1',
    redirectUri: REDIRECT,
  };
}

beforeAll(() => {
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : String(init?.body ?? '');
    calls.push({ url, body });
    const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    if (route === undefined) throw new Error(`no route for ${url}`);
    return route[1]({ url, body });
  });
});

afterEach(() => {
  routes = {};
  calls = [];
  vi.restoreAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('exchange with an ID-token provider', () => {
  it('reads the identity out of the ID token and binds the nonce', async () => {
    routes[ENDPOINTS.token] = () =>
      json({
        access_token: 'at',
        token_type: 'Bearer',
        id_token: idToken(
          { sub: 'g-1', email: 'a@example.com', email_verified: true, name: 'Ada', nonce: 'n1' },
          'google-client',
        ),
      });

    const identity = await adapterWith(settingsOf('google')).exchange(exchangeInput('google'));

    expect(identity).toEqual({
      provider: 'google',
      subject: 'g-1',
      email: 'a@example.com',
      emailVerified: true,
      displayName: 'Ada',
    });
    // The code travels to the token endpoint with the verifier, never the other way.
    const form = new URLSearchParams(calls[0]?.body);
    expect(form.get('code')).toBe('the-code');
    expect(form.get('code_verifier')).toBe('v'.repeat(43));
  });

  /*
   * TASK-306 · every Google sign-in on prod failed here. Google's discovery
   * document sets `authorization_response_iss_parameter_supported`, so the
   * library requires the redirect's `iss` (RFC 9207); the adapter dropped it.
   */
  describe('with a provider that names itself in the redirect, as Google does', () => {
    const GOOGLE = 'https://accounts.google.test';
    const google = () => settingsOf('google', { endpoints: undefined, issuerUrl: GOOGLE });

    beforeEach(() => {
      routes[`${GOOGLE}/.well-known/openid-configuration`] = () =>
        json({
          issuer: GOOGLE,
          authorization_endpoint: `${GOOGLE}/authorize`,
          token_endpoint: `${GOOGLE}/token`,
          jwks_uri: `${GOOGLE}/jwks`,
          response_types_supported: ['code'],
          authorization_response_iss_parameter_supported: true,
        });
      routes[`${GOOGLE}/token`] = () =>
        json({
          access_token: 'at',
          token_type: 'Bearer',
          id_token: idToken({ iss: GOOGLE, sub: 'g-1', nonce: 'n1' }, 'google-client'),
        });
    });

    const redeemed = (): boolean => calls.some(({ url }) => url === `${GOOGLE}/token`);

    it('redeems the code when the issuer is passed on', async () => {
      const identity = await adapterWith(google()).exchange({
        ...exchangeInput('google'),
        issuer: GOOGLE,
      });
      expect(identity.subject).toBe('g-1');
      expect(redeemed()).toBe(true);
    });

    it.each([
      ['missing', undefined],
      ['somebody else', 'https://evil.test'],
    ])('refuses before redeeming the code when the issuer is %s', async (_name, issuer) => {
      await expect(
        adapterWith(google()).exchange({ ...exchangeInput('google'), issuer }),
      ).rejects.toMatchObject({ reason: 'exchange_failed' });
      expect(redeemed()).toBe(false);
    });
  });

  it('refuses an ID token minted for a different request', async () => {
    routes[ENDPOINTS.token] = () =>
      json({
        access_token: 'at',
        token_type: 'Bearer',
        id_token: idToken({ sub: 'g-1', nonce: 'someone-elses' }, 'google-client'),
      });

    await expect(
      adapterWith(settingsOf('google')).exchange(exchangeInput('google')),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });
  });

  it('turns a refused code into exchange_failed without echoing the provider', async () => {
    routes[ENDPOINTS.token] = () => json({ error: 'invalid_grant' }, 400);

    const failure = adapterWith(settingsOf('google')).exchange(exchangeInput('google'));
    await expect(failure).rejects.toMatchObject({ reason: 'exchange_failed' });
    await expect(failure).rejects.not.toThrow(/invalid_grant|the-code/u);
  });

  it('turns a transport failure into exchange_failed too', async () => {
    routes[ENDPOINTS.token] = () => {
      // oxlint-disable-next-line no-throw-literal
      throw 'socket hang up';
    };

    await expect(
      adapterWith(settingsOf('google')).exchange(exchangeInput('google')),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });
  });

  it('refuses a provider that resolved off', async () => {
    await expect(adapterWith(undefined).exchange(exchangeInput('google'))).rejects.toMatchObject({
      reason: 'provider_disabled',
    });
  });

  it('sends an empty secret rather than the string "undefined" when none is deployed', async () => {
    routes[ENDPOINTS.token] = () =>
      json({
        access_token: 'at',
        token_type: 'Bearer',
        id_token: idToken({ sub: 'g-2', nonce: 'n1' }, 'google-client'),
      });

    const identity = await adapterWith(settingsOf('google', { clientSecret: undefined })).exchange(
      exchangeInput('google'),
    );

    expect(identity).toMatchObject({ subject: 'g-2', email: null, emailVerified: false });
    expect(calls[0]?.body).not.toContain('undefined');
  });
});

describe('exchange with Facebook', () => {
  function facebookToken(): void {
    routes[ENDPOINTS.token] = () => json({ access_token: 'fb-at', token_type: 'bearer' });
  }

  it('reads the identity from Graph, and treats a returned address as verified', async () => {
    facebookToken();
    routes[`${ISSUER}/me`] = () => json({ id: 'fb-1', email: 'f@example.com', name: 'Fay' });

    const identity = await adapterWith(settingsOf('facebook')).exchange(exchangeInput('facebook'));

    expect(identity).toEqual({
      provider: 'facebook',
      subject: 'fb-1',
      email: 'f@example.com',
      emailVerified: true,
      displayName: 'Fay',
    });
    // No ID token, so no nonce was expected; the Graph call carried the token.
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(['/oauth/access_token', '/me']);
  });

  it('reports no address as unverified and a missing name as null', async () => {
    facebookToken();
    routes[`${ISSUER}/me`] = () => json({ id: 'fb-2', email: 42, name: ['x'] });

    const identity = await adapterWith(settingsOf('facebook')).exchange(exchangeInput('facebook'));

    expect(identity).toMatchObject({ email: null, emailVerified: false, displayName: null });
  });

  it('refuses a Graph answer with no string id', async () => {
    facebookToken();
    routes[`${ISSUER}/me`] = () => json({ id: 12_345, email: 'f@example.com' });

    await expect(
      adapterWith(settingsOf('facebook')).exchange(exchangeInput('facebook')),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });
  });

  it('refuses when Graph refuses the token', async () => {
    facebookToken();
    routes[`${ISSUER}/me`] = () => json({ error: { message: 'expired' } }, 401);

    await expect(
      adapterWith(settingsOf('facebook')).exchange(exchangeInput('facebook')),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });
  });

  it('calls a row with no userinfo endpoint misconfigured, not a failed sign-in', async () => {
    facebookToken();

    await expect(
      adapterWith(
        settingsOf('facebook', {
          endpoints: { authorization: ENDPOINTS.authorization, token: ENDPOINTS.token },
        }),
      ).exchange(exchangeInput('facebook')),
    ).rejects.toMatchObject({ reason: 'provider_disabled' });
  });
});

describe('discovered providers', () => {
  const discovered = settingsOf('google', { endpoints: undefined, issuerUrl: ISSUER });

  function discoveryAndToken(): void {
    routes[`${ISSUER}/.well-known/openid-configuration`] = () =>
      json({
        issuer: ISSUER,
        authorization_endpoint: ENDPOINTS.authorization,
        token_endpoint: ENDPOINTS.token,
      });
    routes[ENDPOINTS.token] = () =>
      json({
        access_token: 'at',
        token_type: 'Bearer',
        id_token: idToken({ sub: 'g-3', nonce: 'n1' }, 'google-client'),
      });
  }

  const discoveries = () => calls.filter((call) => call.url.includes('.well-known')).length;

  it('reuses a discovered Configuration for an exchange within the cache window', async () => {
    discoveryAndToken();
    const subject = adapterWith(discovered);

    await subject.exchange(exchangeInput('google'));
    await subject.exchange(exchangeInput('google'));

    expect(discoveries()).toBe(1);
  });

  it('fetches the document again once the cache window has passed', async () => {
    discoveryAndToken();
    const subject = adapterWith(discovered);
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);

    await subject.exchange(exchangeInput('google'));
    clock.mockReturnValue(start + DISCOVERY_CACHE_MS + 1);
    await subject.exchange(exchangeInput('google')).catch(() => undefined);

    expect(discoveries()).toBe(2);
  });

  it('never serves an authorize-only Configuration to an exchange', async () => {
    discoveryAndToken();
    const subject = adapterWith(discovered);

    await subject.authorize({ provider: 'google', redirectUri: REDIRECT });
    await subject.exchange(exchangeInput('google'));

    expect(discoveries()).toBe(2);
  });

  it('calls a row with neither endpoints nor an issuer misconfigured', async () => {
    const subject = adapterWith(settingsOf('google', { endpoints: undefined }));

    await expect(
      subject.authorize({ provider: 'google', redirectUri: REDIRECT }),
    ).rejects.toMatchObject({ reason: 'provider_disabled' });
    expect(calls).toEqual([]);
  });

  it('builds an authorization URL with an empty secret when none is deployed', async () => {
    discoveryAndToken();
    const request = await adapterWith({ ...discovered, clientSecret: undefined }).authorize({
      provider: 'google',
      redirectUri: REDIRECT,
    });

    expect(request.authorizationUrl.startsWith(ENDPOINTS.authorization)).toBe(true);
  });
});

describe('Apple', () => {
  let directory: string;
  let credentials: AppleCredentials;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'jeiger-apple-'));
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const privateKeyPath = join(directory, 'apple.p8');
    writeFileSync(privateKeyPath, await exportPKCS8(privateKey));
    credentials = { teamId: 'TEAM123', keyId: 'KEY123', privateKeyPath };
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function appleToken(): void {
    routes[ENDPOINTS.token] = () =>
      json({
        access_token: 'at',
        token_type: 'Bearer',
        id_token: idToken(
          { sub: 'ap-1', email: 'x@privaterelay.appleid.com', email_verified: 'true', nonce: 'n1' },
          'apple-client',
        ),
      });
  }

  it('mints a fresh client secret for every exchange and reads the string "true"', async () => {
    appleToken();
    const subject = adapterWith(settingsOf('apple'), credentials);

    const identity = await subject.exchange(exchangeInput('apple'));
    await subject.exchange(exchangeInput('apple'));

    expect(identity).toMatchObject({ subject: 'ap-1', emailVerified: true });
    const secrets = calls.map((call) => new URLSearchParams(call.body).get('client_secret'));
    expect(secrets).toHaveLength(2);
    for (const secret of secrets) {
      expect(decodeJwt(secret ?? '')).toMatchObject({
        iss: 'TEAM123',
        sub: 'apple-client',
        aud: 'https://appleid.apple.com',
      });
    }
  });

  it('refuses the exchange when the signing material is not deployed', async () => {
    appleToken();

    await expect(
      adapterWith(settingsOf('apple')).exchange(exchangeInput('apple')),
    ).rejects.toMatchObject({ reason: 'provider_disabled' });
    expect(calls).toEqual([]);
  });

  it('needs no signing material to build the authorization URL', async () => {
    const request = await adapterWith(settingsOf('apple', { clientSecret: undefined })).authorize({
      provider: 'apple',
      redirectUri: REDIRECT,
    });

    expect(new URL(request.authorizationUrl).searchParams.get('response_mode')).toBe('form_post');
  });
});
