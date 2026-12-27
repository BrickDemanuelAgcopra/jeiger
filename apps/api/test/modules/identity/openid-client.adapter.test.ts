/**
 * The `openid-client` adapter's authorization half (`AUTH-1`).
 *
 * `exchange()` is a round trip to a provider's token endpoint and belongs to a
 * staging smoke test, not a unit suite. `authorize()` is not: it builds the URL
 * a browser is sent to, and three decisions in it are ours rather than the
 * library's — PKCE and `state` on every flow whatever the server advertises, a
 * `nonce` for the providers that issue an ID token, and Apple's `form_post`
 * response mode, without which the first-login name and email never arrive.
 *
 * A provider configured by **explicit endpoints** is what makes this a unit
 * test: `client.Configuration` is constructed locally, so nothing fetches a
 * discovery document. `oauth.providers` allows either shape precisely because
 * Facebook needs the second one.
 */

import { describe, expect, it } from 'vitest';
import { configKey, type OauthProvider } from '@jeiger/contracts';

import { OauthProviderRegistry } from '../../../src/modules/identity/oauth/oauth-provider.registry.js';
import { OpenIdClientAdapter } from '../../../src/modules/identity/oauth/openid-client.adapter.js';
import { FakeConfig } from './support/fakes.js';

const REDIRECT = 'https://jeiger.com/auth/oauth/google/callback';

const ENDPOINTS = {
  authorization: 'https://provider.test/dialog/oauth',
  token: 'https://provider.test/oauth/access_token',
  userinfo: 'https://provider.test/me?fields=id,name,email',
};

/**
 * Every provider switched on and described by endpoint, so no test here can
 * reach the network.
 */
function endpointConfig(): Record<string, unknown> {
  const defaults = structuredClone(configKey('oauth.providers')?.default) as Record<
    string,
    Record<string, unknown>
  >;

  for (const provider of ['google', 'apple', 'facebook'] as const) {
    defaults[provider] = {
      enabled: true,
      clientId: `${provider}-client`,
      endpoints: ENDPOINTS,
      scopes: ['openid', 'email'],
      redirectUri: REDIRECT,
    };
  }
  return defaults;
}

const adapter = () =>
  new OpenIdClientAdapter(
    new OauthProviderRegistry(
      new FakeConfig({ 'oauth.providers': endpointConfig() } as never) as never,
      {
        optional: (key: string) =>
          ({
            GOOGLE_OAUTH_CLIENT_SECRET: 'g',
            FACEBOOK_OAUTH_CLIENT_SECRET: 'f',
            APPLE_OAUTH_TEAM_ID: 'TEAM',
            APPLE_OAUTH_KEY_ID: 'KEY',
            APPLE_OAUTH_PRIVATE_KEY_PATH: '/keys/apple.p8',
          })[key],
        get: () => '',
        isProduction: false,
      } as never,
    ),
  );

const paramsOf = (url: string): URLSearchParams => new URL(url).searchParams;

describe('authorize', () => {
  it('sends PKCE and state on every flow, and keeps the verifier server-side', async () => {
    const request = await adapter().authorize({ provider: 'google', redirectUri: REDIRECT });
    const params = paramsOf(request.authorizationUrl);

    // PKCE regardless of what the server advertises: it is backwards compatible,
    // and `state` is what ties the callback to the Redis record.
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(params.get('state')).toBe(request.state);
    expect(request.codeVerifier.length).toBeGreaterThan(40);
    // The challenge is a hash of the verifier, so the URL never carries it.
    expect(request.authorizationUrl).not.toContain(request.codeVerifier);
  });

  it('carries the client id, the redirect and the configured scopes', async () => {
    const request = await adapter().authorize({ provider: 'google', redirectUri: REDIRECT });
    const params = paramsOf(request.authorizationUrl);

    expect(params.get('client_id')).toBe('google-client');
    expect(params.get('redirect_uri')).toBe(REDIRECT);
    expect(params.get('scope')).toBe('openid email');
    expect(request.authorizationUrl.startsWith(ENDPOINTS.authorization)).toBe(true);
  });

  it('binds a nonce, so an ID token minted for another request cannot be replayed', async () => {
    const request = await adapter().authorize({ provider: 'google', redirectUri: REDIRECT });
    expect(paramsOf(request.authorizationUrl).get('nonce')).toBe(request.nonce);
  });

  it('puts a prefix it is given before the random state', async () => {
    const request = await adapter().authorize({
      provider: 'google',
      redirectUri: REDIRECT,
      statePrefix: 'app.',
    });
    expect(request.state).toMatch(/^app\..{20,}$/u);
    expect(new URL(request.authorizationUrl).searchParams.get('state')).toBe(request.state);
  });

  it('asks Apple for a form post, without which the first-login profile is lost', async () => {
    const apple = await adapter().authorize({ provider: 'apple', redirectUri: REDIRECT });
    expect(paramsOf(apple.authorizationUrl).get('response_mode')).toBe('form_post');

    const google = await adapter().authorize({ provider: 'google', redirectUri: REDIRECT });
    expect(paramsOf(google.authorizationUrl).get('response_mode')).toBeNull();
  });

  it('mints a fresh state, verifier and nonce every time', async () => {
    const subject = adapter();
    const first = await subject.authorize({ provider: 'google', redirectUri: REDIRECT });
    const second = await subject.authorize({ provider: 'google', redirectUri: REDIRECT });

    expect(second.state).not.toBe(first.state);
    expect(second.codeVerifier).not.toBe(first.codeVerifier);
    expect(second.nonce).not.toBe(first.nonce);
  });

  it('refuses a provider that is off, before touching the protocol', async () => {
    const off = new OpenIdClientAdapter(
      new OauthProviderRegistry(new FakeConfig() as never, { optional: () => undefined } as never),
    );

    for (const provider of ['google', 'apple', 'facebook'] as OauthProvider[]) {
      // oxlint-disable-next-line no-await-in-loop
      await expect(
        off.authorize({ provider, redirectUri: REDIRECT }),
        provider,
      ).rejects.toMatchObject({ reason: 'provider_disabled' });
    }
  });
});
