/**
 * Which social providers are actually usable (`AUTH-1`, feature map §1).
 *
 * This is where the split CLAUDE.md forces gets joined: the editable half is a
 * config row an administrator owns, the secret half is the environment, and a
 * provider is available only when both are present. The rule that matters is
 * that a half-configured provider is **absent**, not broken — a button that
 * fails when pressed is worse than one that is not rendered.
 */

import { describe, expect, it } from 'vitest';
import { configKey, type OauthProvider } from '@jeiger/contracts';

import { OauthProviderRegistry } from '../../../src/modules/identity/oauth/oauth-provider.registry.js';
import { FakeConfig } from './support/fakes.js';

/** The three secrets, and Apple's four-part credential. */
const env = (values: Record<string, string> = {}) =>
  ({
    optional: (key: string) => values[key],
    get: (key: string) => values[key] ?? '',
    isProduction: false,
  }) as never;

const APPLE_ENV = {
  APPLE_OAUTH_TEAM_ID: 'TEAM123',
  APPLE_OAUTH_KEY_ID: 'KEY456',
  APPLE_OAUTH_PRIVATE_KEY_PATH: '/keys/apple.p8',
};

/**
 * The catalogue default with one provider switched on.
 *
 * Read out of `CONFIG_KEYS` rather than restated, so a change to the shipped
 * issuers, endpoints or scopes is a change these tests see.
 */
function providersWith(
  provider: OauthProvider,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const defaults = structuredClone(configKey('oauth.providers')?.default) as Record<
    string,
    Record<string, unknown>
  >;

  defaults[provider] = {
    ...defaults[provider],
    enabled: true,
    clientId: 'client-id',
    ...overrides,
  };
  return defaults;
}

const registry = (config: Record<string, unknown>, values: Record<string, string> = {}) =>
  new OauthProviderRegistry(new FakeConfig(config as never) as never, env(values));

describe('resolving a provider', () => {
  it('ships every provider off', async () => {
    const subject = registry({});
    for (const provider of ['google', 'apple', 'facebook'] as const) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await subject.resolve(provider), provider).toBeUndefined();
    }
    expect(await subject.enabled()).toEqual([]);
  });

  it('needs the secret as well as the row', async () => {
    const rows = providersWith('google');
    expect(await registry({ 'oauth.providers': rows }).resolve('google')).toBeUndefined();

    const resolved = await registry(
      { 'oauth.providers': rows },
      { GOOGLE_OAUTH_CLIENT_SECRET: 'sekrit' },
    ).resolve('google');
    expect(resolved).toMatchObject({ clientId: 'client-id', clientSecret: 'sekrit' });
  });

  it('needs a client id as well as the switch', async () => {
    const rows = providersWith('google', { clientId: '' });
    expect(
      await registry({ 'oauth.providers': rows }, { GOOGLE_OAUTH_CLIENT_SECRET: 's' }).resolve(
        'google',
      ),
    ).toBeUndefined();
  });

  it('treats Apple’s four values as one credential', async () => {
    const rows = providersWith('apple');

    // Three of four is not a credential: the JWT cannot be minted without all.
    const { APPLE_OAUTH_KEY_ID: _dropped, ...incomplete } = APPLE_ENV;
    expect(
      await registry({ 'oauth.providers': rows }, incomplete).resolve('apple'),
    ).toBeUndefined();

    const complete = registry({ 'oauth.providers': rows }, APPLE_ENV);
    expect(await complete.resolve('apple')).toMatchObject({ clientId: 'client-id' });
    expect(complete.appleCredentials()).toEqual({
      teamId: 'TEAM123',
      keyId: 'KEY456',
      privateKeyPath: '/keys/apple.p8',
    });
  });

  it('carries Facebook’s explicit endpoints, because its discovery document has none', async () => {
    const resolved = await registry(
      { 'oauth.providers': providersWith('facebook') },
      { FACEBOOK_OAUTH_CLIENT_SECRET: 's' },
    ).resolve('facebook');

    expect(resolved?.issuerUrl).toBeUndefined();
    expect(resolved?.endpoints?.token).toContain('graph.facebook.com');
    expect(resolved?.endpoints?.userinfo).toContain('fields=');
  });

  it('derives the redirect URI from the web origin when the row states none', async () => {
    const resolved = await registry(
      { 'oauth.providers': providersWith('google') },
      { GOOGLE_OAUTH_CLIENT_SECRET: 's' },
    ).resolve('google');

    expect(resolved?.redirectUri).toBe('https://jeiger.com/auth/oauth/google/callback');
  });

  it('lets the row override it, because the provider’s console is the authority', async () => {
    const resolved = await registry(
      {
        'oauth.providers': providersWith('google', {
          redirectUri: 'https://staging.jeiger.test/callback',
        }),
      },
      { GOOGLE_OAUTH_CLIENT_SECRET: 's' },
    ).resolve('google');

    expect(resolved?.redirectUri).toBe('https://staging.jeiger.test/callback');
  });

  it('lists only what a client should render', async () => {
    const rows = providersWith('google');
    rows['facebook'] = { ...(rows['facebook'] as object), enabled: true, clientId: 'fb' };

    // Google's secret is deployed; Facebook's is not, so only one is offered.
    const subject = registry({ 'oauth.providers': rows }, { GOOGLE_OAUTH_CLIENT_SECRET: 's' });
    expect(await subject.enabled()).toEqual(['google']);
  });
});
