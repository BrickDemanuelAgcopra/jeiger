/**
 * Social login (`AUTH-1`) — the linking rules, against mocked providers.
 *
 * The rules are an account-takeover boundary, so they are tested where they
 * live: `OidcClient` is a two-method port, and the fake here returns whatever a
 * provider might assert — a verified address, an unverified one, none at all.
 * No discovery document, no network, no signing key.
 *
 * The three vendor-specific facts that are *not* rules — Apple's string
 * `"true"`, its first-login form post, Facebook's absent `email_verified` — are
 * covered against `identityFromClaims` and `mintAppleClientSecret`, which are
 * the two functions that hold them.
 */

import { createHash } from 'node:crypto';

import { generateKeyPairSync } from 'node:crypto';

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { importPKCS8, decodeJwt, decodeProtectedHeader } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import type { OauthProvider } from '@jeiger/contracts';

import {
  APPLE_AUDIENCE,
  APPLE_CLIENT_SECRET_TTL_SECONDS,
  mintAppleClientSecret,
} from '../../../src/modules/identity/oauth/apple-client-secret.js';
import { IdentityLinkStore } from '../../../src/modules/identity/oauth/identity-link.store.js';
import { OauthController } from '../../../src/modules/identity/oauth/oauth.controller.js';
import {
  OauthService,
  type OauthCallbackInput,
} from '../../../src/modules/identity/oauth/oauth.service.js';
import { OauthStateStore } from '../../../src/modules/identity/oauth/oauth-state.store.js';
import { identityFromClaims } from '../../../src/modules/identity/oauth/openid-client.adapter.js';
import type { OidcIdentity } from '../../../src/modules/identity/oauth/oidc.types.js';
import { OauthRejectedError } from '../../../src/modules/identity/identity.types.js';
import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import { FakeOtpRedis, realKeyMaterial } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER_USER = '22222222-2222-4333-8444-555555555555';
const EMAIL = 'ada@example.com';

const identity = (overrides: Partial<OidcIdentity> = {}): OidcIdentity => ({
  provider: 'google',
  subject: 'google-sub-1',
  email: EMAIL,
  emailVerified: true,
  displayName: null,
  ...overrides,
});

/** The `user_identities` rows, over an array. */
class FakeIdentities {
  rows: {
    id: string;
    userId: string;
    provider: OauthProvider;
    subject: string;
    emailIndex: string | null;
    linkedAt: Date;
    lastUsedAt: Date | null;
  }[] = [];

  private next = 1;

  create(row: Record<string, unknown>) {
    return { id: `id-${this.next++}`, linkedAt: new Date(), lastUsedAt: null, ...row };
  }

  async save(row: (typeof this.rows)[number]) {
    if (
      this.rows.some(
        (existing) => existing.provider === row.provider && existing.subject === row.subject,
      )
    ) {
      // Mirrors `user_identities_provider_subject_key`.
      const error = new Error('duplicate key') as Error & { driverError?: unknown };
      error.name = 'QueryFailedError';
      throw error;
    }
    this.rows.push(row);
    return row;
  }

  async findOne({ where }: { where: { provider: OauthProvider; subject: string } }) {
    return (
      this.rows.find((row) => row.provider === where.provider && row.subject === where.subject) ??
      null
    );
  }

  async find({ where }: { where: { userId: string } }) {
    return this.rows.filter((row) => row.userId === where.userId);
  }

  async update(where: { id: string }, values: { lastUsedAt: Date }) {
    const found = this.rows.find((row) => row.id === where.id);
    if (found !== undefined) found.lastUsedAt = values.lastUsedAt;
  }

  async delete(where: { userId: string; provider: OauthProvider }) {
    const before = this.rows.length;
    this.rows = this.rows.filter(
      (row) => !(row.userId === where.userId && row.provider === where.provider),
    );
    return { affected: before - this.rows.length };
  }
}

/** The slice of `UserStore` the OAuth service uses. */
class FakeUsers {
  rows = new Map<string, { id: string; email: string | null; displayName: string | null }>();
  readonly created: { email?: string; emailVerified?: boolean; displayName: string | null }[] = [];

  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }

  async findByEmail(email: string) {
    return [...this.rows.values()].find((row) => row.email === email) ?? null;
  }

  emailOf(row: { email: string | null }) {
    return row.email;
  }

  async create(input: { email?: string; emailVerified?: boolean; displayName: string | null }) {
    this.created.push(input);
    const row = {
      id: `new-${this.created.length}`,
      email: input.email ?? null,
      displayName: input.displayName,
    };
    this.rows.set(row.id, row);
    return row;
  }

  async setDisplayNameIfEmpty(id: string, displayName: string) {
    const row = this.rows.get(id);
    if (row !== undefined && row.displayName === null) row.displayName = displayName;
  }
}

async function build(
  options: {
    hasPassword?: boolean;
    providerEnabled?: boolean;
    exchange?: () => Promise<OidcIdentity>;
  } = {},
) {
  const { keys, ready } = realKeyMaterial();
  await ready;

  const identities = new FakeIdentities();
  const users = new FakeUsers();
  const redis = new FakeOtpRedis();
  const links = new IdentityLinkStore(identities as never, new BlindIndex(keys));
  const states = new OauthStateStore(redis as never);

  const authorize = vi.fn(async (input: { provider: OauthProvider; redirectUri: string }) => ({
    authorizationUrl: `https://provider.test/authorize?client_id=x&redirect_uri=${input.redirectUri}`,
    state: 'state-1',
    codeVerifier: 'verifier-1',
    nonce: 'nonce-1',
  }));
  const exchange = vi.fn(options.exchange ?? (async () => identity()));

  const providers = {
    resolve: async (provider: OauthProvider) =>
      options.providerEnabled === false
        ? undefined
        : {
            provider,
            clientId: 'client',
            clientSecret: 'secret',
            issuerUrl: 'https://provider.test',
            endpoints: undefined,
            scopes: ['openid', 'email'],
            redirectUri: 'https://jeiger.com/auth/oauth/google/callback',
          },
    enabled: async () => (options.providerEnabled === false ? [] : (['google'] as OauthProvider[])),
  };

  const openSession = vi.fn(async () => ({
    sessionId: 's1',
    refreshToken: 'r',
    refreshTokenExpiresAt: new Date(),
    newDevice: false,
  }));

  const service = new OauthService(
    {
      // Only two things reach the data source: the transaction that creates an
      // account with its link, and the "does this account have a password"
      // query. The manager it hands the callback answers `getRepository` with
      // the same array-backed fake, which is what makes the two-row write one
      // unit here as it is in PostgreSQL.
      transaction: async (work: (manager: unknown) => unknown) =>
        work({ getRepository: () => identities }),
      query: async () => (options.hasPassword === true ? [1] : []),
    } as never,
    providers as never,
    { authorize, exchange } as never,
    states,
    links,
    users as never,
    { open: openSession } as never,
    { build: async (user: { id: string }) => ({ user, tokens: { sessionId: 's1' } }) } as never,
    { registered: async () => undefined } as never,
  );

  return { service, identities, users, links, states, exchange, authorize, openSession, keys };
}

const context = {
  ip: undefined,
  userAgent: undefined,
  deviceId: undefined,
  platform: undefined,
  country: undefined,
  locale: undefined,
};

/** Start a flow and immediately complete it, which is what every test does. */
async function signIn(service: OauthService, appleUser?: { firstName?: string; email?: string }) {
  const started = await service.start('google');
  return service.completeSignIn(
    {
      provider: 'google',
      code: 'code-1',
      state: started.state,
      ...(appleUser === undefined ? {} : { appleUser }),
    },
    context,
  );
}

describe('starting a flow', () => {
  it('refuses a provider that is off or half-configured', async () => {
    const { service } = await build({ providerEnabled: false });
    await expect(service.start('google')).rejects.toMatchObject({ reason: 'provider_disabled' });
    expect(await service.available()).toEqual([]);
  });

  it('keeps the PKCE verifier server-side and hands back only a handle', async () => {
    const { service } = await build();
    const started = await service.start('google');

    expect(started.authorizationUrl).toContain('https://provider.test/authorize');
    expect(JSON.stringify(started)).not.toContain('verifier-1');
    expect(started.state).toBe('state-1');
  });

  it('makes the state single-use, so a replayed callback finds nothing', async () => {
    const { service } = await build();
    await signIn(service);

    await expect(
      service.completeSignIn({ provider: 'google', code: 'code-1', state: 'state-1' }, context),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });
  });

  it('refuses a callback whose state belongs to a different provider', async () => {
    const { service } = await build();
    const started = await service.start('google');

    await expect(
      service.completeSignIn({ provider: 'apple', code: 'code-1', state: started.state }, context),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });
  });
});

describe('a flow the phone app started (TASK-306)', () => {
  const verifier = 'a1'.repeat(32);
  const challenge = createHash('sha256').update(verifier).digest('hex');

  const finish = async (appVerifier?: string) => {
    const { service, authorize, exchange, openSession } = await build();
    const { state } = await service.start('google', undefined, challenge);
    const done = service.completeSignIn(
      {
        provider: 'google',
        code: 'c',
        state,
        ...(appVerifier === undefined ? {} : { appVerifier }),
      },
      context,
    );
    return { done, authorize, exchange, openSession };
  };

  it('marks its state for the website, and completes with the app’s secret', async () => {
    const { done, authorize, openSession } = await finish(verifier);
    await expect(done).resolves.toBeDefined();
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ statePrefix: 'app.' }));
    expect(openSession).toHaveBeenCalledOnce();
  });

  it.each([
    ['no secret', undefined],
    ['another secret', 'b2'.repeat(32)],
    ['the hash itself', challenge],
  ])('is refused with %s, before the code is redeemed', async (_name, secret) => {
    const { done, exchange, openSession } = await finish(secret);
    await expect(done).rejects.toMatchObject({ reason: 'exchange_failed' });
    expect(exchange).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
  });
});

describe('the linking rules', () => {
  it('signs in as the linked account when the provider account is known', async () => {
    const { service, identities, users } = await build();
    users.rows.set(USER, { id: USER, email: EMAIL, displayName: 'Ada' });
    identities.rows.push({
      id: 'existing',
      userId: USER,
      provider: 'google',
      subject: 'google-sub-1',
      emailIndex: null,
      linkedAt: new Date(),
      lastUsedAt: null,
    });

    const session = await signIn(service);
    expect(session.user.id).toBe(USER);
    expect(users.created).toEqual([]);
    // The link records that it was used, which is what the settings screen shows.
    expect(identities.rows[0]?.lastUsedAt).not.toBeNull();
  });

  it('links a verified address to the account that already holds it', async () => {
    const { service, identities, users } = await build();
    users.rows.set(USER, { id: USER, email: EMAIL, displayName: 'Ada' });

    const session = await signIn(service);
    expect(session.user.id).toBe(USER);
    expect(users.created).toEqual([]);
    expect(identities.rows).toHaveLength(1);
    expect(identities.rows[0]).toMatchObject({ userId: USER, subject: 'google-sub-1' });
  });

  it('creates an account when the verified address is unknown, with no password', async () => {
    const { service, identities, users } = await build();

    const session = await signIn(service);
    expect(users.created).toEqual([
      {
        email: EMAIL,
        emailVerified: true,
        displayName: null,
        country: null,
        locale: null,
        userType: 'consumer',
        homeBrandId: null,
      },
    ]);
    expect(identities.rows).toHaveLength(1);
    expect(identities.rows[0]?.userId).toBe(session.user.id);
  });

  it('REFUSES to adopt an existing account on an unverified address', async () => {
    // The takeover case. A provider that lets a user claim an address without
    // proving it would otherwise hand over any account whose address is known.
    const { service, identities, users } = await build({
      exchange: async () => identity({ emailVerified: false }),
    });
    users.rows.set(USER, { id: USER, email: EMAIL, displayName: 'Ada' });

    await expect(signIn(service)).rejects.toMatchObject({ reason: 'link_requires_password' });
    expect(identities.rows).toEqual([]);
  });

  it('refuses to create an account on an unverified address either', async () => {
    const { service, users } = await build({
      exchange: async () => identity({ emailVerified: false }),
    });

    await expect(signIn(service)).rejects.toMatchObject({ reason: 'link_requires_password' });
    expect(users.created).toEqual([]);
  });

  it('refuses a provider that shared no address at all', async () => {
    // `users_identifier_check` requires an address or a number; an account with
    // neither is one nobody could recover, reset or contact. Facebook is the
    // case that hits this — the `email` permission can be declined.
    const { service, users } = await build({
      exchange: async () => identity({ provider: 'facebook', email: null, emailVerified: false }),
    });

    await expect(signIn(service)).rejects.toMatchObject({ reason: 'email_required' });
    expect(users.created).toEqual([]);
  });

  it('uses Apple’s first-login address, and still holds it to the verification rule', async () => {
    // Apple sends the address once, in the form post, so it is captured or
    // lost — but it is the client's word, so an unverified assertion may not
    // adopt an account, and with no account to adopt may not create one either.
    const { service, users } = await build({
      exchange: async () =>
        identity({ provider: 'apple', subject: 'apple-sub', email: null, emailVerified: false }),
    });

    await expect(signIn(service, { email: EMAIL })).rejects.toMatchObject({
      reason: 'link_requires_password',
    });
    expect(users.created).toEqual([]);

    // With the provider's own verified claim, the same flow creates the account.
    const verified = await build({
      exchange: async () =>
        identity({ provider: 'apple', subject: 'apple-sub', email: EMAIL, emailVerified: true }),
    });
    await signIn(verified.service);
    expect(verified.users.created).toMatchObject([{ email: EMAIL, emailVerified: true }]);
  });

  it('captures a first-login display name, and never overwrites one', async () => {
    const { service, users } = await build({
      exchange: async () => identity({ subject: 'google-sub-2' }),
    });
    users.rows.set(USER, { id: USER, email: EMAIL, displayName: null });

    await signIn(service, { firstName: 'Ada' });
    expect(users.rows.get(USER)?.displayName).toBe('Ada');

    users.rows.set(OTHER_USER, {
      id: OTHER_USER,
      email: 'grace@example.com',
      displayName: 'Grace',
    });
    const second = await build({
      exchange: async () => identity({ subject: 'google-sub-3', email: 'grace@example.com' }),
    });
    second.users.rows.set(OTHER_USER, {
      id: OTHER_USER,
      email: 'grace@example.com',
      displayName: 'Grace',
    });
    await signIn(second.service, { firstName: 'Someone Else' });
    expect(second.users.rows.get(OTHER_USER)?.displayName).toBe('Grace');
  });
});

describe('connecting and disconnecting a provider', () => {
  it('records the account at start, not from the callback', async () => {
    // A callback arrives from a browser redirect that may carry no session;
    // trusting a claim in it would let anyone attach their provider account to
    // somebody else's.
    const { service, identities } = await build();
    await service.start('google', USER);
    await service.completeLink({ provider: 'google', code: 'c', state: 'state-1' });

    expect(identities.rows).toMatchObject([{ userId: USER, provider: 'google' }]);
  });

  it('will not mint a session from a linking flow, nor a link from a sign-in flow', async () => {
    const linking = await build();
    await linking.service.start('google', USER);
    await expect(
      linking.service.completeSignIn({ provider: 'google', code: 'c', state: 'state-1' }, context),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });

    const signing = await build();
    await signing.service.start('google');
    await expect(
      signing.service.completeLink({ provider: 'google', code: 'c', state: 'state-1' }),
    ).rejects.toMatchObject({ reason: 'exchange_failed' });
  });

  it('refuses a provider account that belongs to somebody else', async () => {
    const { service, identities } = await build();
    identities.rows.push({
      id: 'other',
      userId: OTHER_USER,
      provider: 'google',
      subject: 'google-sub-1',
      emailIndex: null,
      linkedAt: new Date(),
      lastUsedAt: null,
    });

    await service.start('google', USER);
    await expect(
      service.completeLink({ provider: 'google', code: 'c', state: 'state-1' }),
    ).rejects.toMatchObject({ reason: 'already_linked' });
  });

  it('refuses to disconnect the last way into an account', async () => {
    // "Reconnect it" is not available to someone who lost access to the provider.
    const { service, identities, users } = await build({ hasPassword: false });
    users.rows.set(USER, { id: USER, email: EMAIL, displayName: null });
    identities.rows.push({
      id: 'only',
      userId: USER,
      provider: 'google',
      subject: 'google-sub-1',
      emailIndex: null,
      linkedAt: new Date(),
      lastUsedAt: null,
    });

    await expect(service.unlink(USER, 'google')).rejects.toMatchObject({
      reason: 'last_credential',
    });
    expect(identities.rows).toHaveLength(1);
  });

  it('allows it once the account has a password', async () => {
    const { service, identities, users } = await build({ hasPassword: true });
    users.rows.set(USER, { id: USER, email: EMAIL, displayName: null });
    identities.rows.push({
      id: 'only',
      userId: USER,
      provider: 'google',
      subject: 'google-sub-1',
      emailIndex: null,
      linkedAt: new Date(),
      lastUsedAt: null,
    });

    expect(await service.unlink(USER, 'google')).toEqual([]);
    expect(identities.rows).toEqual([]);
  });

  it('renders the address a link asserted, and never the provider’s sub', async () => {
    const { service, links, identities, users } = await build();
    users.rows.set(USER, { id: USER, email: EMAIL, displayName: null });
    await links.link(USER, 'google', 'google-sub-1', EMAIL);

    const [row] = await service.list(USER);
    expect(row).toMatchObject({ provider: 'google', email: EMAIL });
    expect(JSON.stringify(row)).not.toContain('google-sub-1');
    expect(identities.rows[0]?.emailIndex).not.toBe(EMAIL);
  });

  it('does not relabel a link whose address the account has since changed', async () => {
    const { service, links, users } = await build();
    users.rows.set(USER, { id: USER, email: 'new@example.com', displayName: null });
    await links.link(USER, 'google', 'google-sub-1', EMAIL);

    expect((await service.list(USER))[0]?.email).toBeNull();
  });
});

describe('reading an identity out of a provider’s claims', () => {
  it('takes Google’s boolean email_verified', () => {
    expect(
      identityFromClaims('google', { sub: 's', email: EMAIL, email_verified: true }),
    ).toMatchObject({ subject: 's', email: EMAIL, emailVerified: true });
    expect(
      identityFromClaims('google', { sub: 's', email: EMAIL, email_verified: false }),
    ).toMatchObject({ emailVerified: false });
  });

  it('accepts Apple’s string "true", which is what it actually sends', () => {
    // Reading only the boolean would treat every Apple account as unverified,
    // which under the linking rules refuses every Apple sign-in whose address
    // already has a JEIGER account.
    expect(
      identityFromClaims('apple', { sub: 's', email: EMAIL, email_verified: 'true' }),
    ).toMatchObject({ emailVerified: true });
  });

  it('is never verified without an address to be verified about', () => {
    expect(identityFromClaims('google', { sub: 's', email_verified: true })).toMatchObject({
      email: null,
      emailVerified: false,
    });
  });

  it('refuses a token with no subject — there is no identity in it', () => {
    expect(() => identityFromClaims('google', { email: EMAIL })).toThrow(OauthRejectedError);
    expect(() => identityFromClaims('google', undefined)).toThrow(OauthRejectedError);
  });
});

describe('Apple’s minted client secret', () => {
  it('is an ES256 JWT with the shape Apple’s token endpoint expects', async () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const key = await importPKCS8(
      pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      'ES256',
    );

    const now = Date.UTC(2026, 8, 7, 12);
    const secret = await mintAppleClientSecret(
      { teamId: 'TEAM123', keyId: 'KEY456', clientId: 'com.jeiger.service' },
      key,
      now,
    );

    expect(decodeProtectedHeader(secret)).toMatchObject({ alg: 'ES256', kid: 'KEY456' });
    const claims = decodeJwt(secret);
    expect(claims).toMatchObject({
      iss: 'TEAM123',
      sub: 'com.jeiger.service',
      aud: APPLE_AUDIENCE,
    });
    // Minutes, not Apple's six-month maximum: a secret that lives for one
    // exchange cannot be replayed out of a log.
    expect(Number(claims.exp) - Number(claims.iat)).toBe(APPLE_CLIENT_SECRET_TTL_SECONDS);
  });
});

const httpRequest = { ip: '203.0.113.7', headers: { 'user-agent': 'Test' } } as never;

/** The controller over a stubbed service; the rules themselves are tested above. */
const controller = (service: Record<string, unknown>): OauthController =>
  new OauthController(service as never);

describe('OauthController', () => {
  it('lists only the providers the deployment can complete a sign-in with', async () => {
    const available = vi.fn(async () => ['google'] as OauthProvider[]);
    expect(await controller({ available }).providers()).toEqual({ providers: ['google'] });
  });

  it('maps a disabled provider to a 403 rather than a 500', async () => {
    const start = vi.fn(() =>
      Promise.reject(new OauthRejectedError('provider_disabled', 'not available')),
    );
    await expect(controller({ start }).start('google', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('maps a provider account owned by somebody else to a 409', async () => {
    const completeLink = vi.fn(() =>
      Promise.reject(new OauthRejectedError('already_linked', 'taken')),
    );
    await expect(
      controller({ completeLink }).completeLink('google', { code: 'c', state: 's' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('flattens Apple’s first-login payload into the hint the service takes', async () => {
    const completeSignIn = vi.fn(async (_input: OauthCallbackInput, _context: unknown) => ({
      user: { id: USER },
      tokens: {},
    }));
    await controller({ completeSignIn }).callback(httpRequest, 'apple', {
      code: 'c',
      state: 's',
      user: { name: { firstName: 'Ada', lastName: 'Lovelace' }, email: EMAIL },
    } as never);

    expect(completeSignIn.mock.calls[0]?.[0]).toMatchObject({
      provider: 'apple',
      appleUser: { firstName: 'Ada', lastName: 'Lovelace', email: EMAIL },
    });
  });

  it('sends no hint at all when the provider sent none', async () => {
    const completeSignIn = vi.fn(async (_input: OauthCallbackInput, _context: unknown) => ({
      user: { id: USER },
      tokens: {},
    }));
    await controller({ completeSignIn }).callback(httpRequest, 'google', {
      code: 'c',
      state: 's',
    } as never);

    expect(completeSignIn.mock.calls[0]?.[0]).not.toHaveProperty('appleUser');
  });

  it('scopes every /me/identities route to the caller’s own id', async () => {
    const start = vi.fn(async () => ({
      authorizationUrl: 'https://x',
      state: 's',
      expiresAt: 'now',
    }));
    const list = vi.fn(async () => []);
    const unlink = vi.fn(async () => []);
    const subject = controller({ start, list, unlink });

    await subject.startLink(USER, 'google');
    await subject.list(USER);
    await subject.unlink(USER, 'google');

    // The account is stated by the guard, never by the request body.
    expect(start).toHaveBeenCalledWith('google', USER);
    expect(list).toHaveBeenCalledWith(USER);
    expect(unlink).toHaveBeenCalledWith(USER, 'google');
  });

  it('maps "that is your last way in" to a 403', async () => {
    const unlink = vi.fn(() =>
      Promise.reject(new OauthRejectedError('last_credential', 'set a password first')),
    );
    await expect(controller({ unlink }).unlink(USER, 'google')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
