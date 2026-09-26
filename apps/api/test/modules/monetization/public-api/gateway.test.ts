/**
 * The public API's front door (P91 · `INT-1`, `MON-3`; ADR-118 §5–§7): who is
 * calling, whether the route's scope is held, and the tier's per-minute limit —
 * the acceptance line's "rate limits".
 */

import { HttpException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { hashBearerToken, mintPrefixedSecret } from '../../../../src/common/bearer-token.js';
import type { ApiAccessService } from '../../../../src/modules/monetization/public-api/access/api-access.service.js';
import {
  ApiCallerResolver,
  addressAllowed,
} from '../../../../src/modules/monetization/public-api/gateway/api-caller.resolver.js';
import {
  ApiKeyGuard,
  MeterInterceptor,
  credentialOf,
  isPagedRequest,
} from '../../../../src/modules/monetization/public-api/gateway/api-key.guard.js';
import { OauthTokenService } from '../../../../src/modules/monetization/public-api/gateway/oauth-token.service.js';
import { RateLimiterService } from '../../../../src/modules/monetization/public-api/gateway/rate-limiter.service.js';
import { MeterService } from '../../../../src/modules/monetization/public-api/usage/meter.service.js';
import { redisKeys } from '../../../../src/modules/monetization/public-api/public-api.constants.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import type {
  CredentialJoin,
  PublicApiStore,
} from '../../../../src/modules/monetization/public-api/public-api.store.js';
import type {
  ApiKeyRow,
  ApiOauthClientRow,
} from '../../../../src/modules/monetization/public-api/public-api.types.js';
import {
  APPLICATION,
  DEFAULT_CONFIG,
  FakeRedis,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';

const KEY = mintPrefixedSecret('jk_');
const CLIENT_SECRET = mintPrefixedSecret('jcs_');

function keyRow(overrides: Partial<ApiKeyRow> = {}): ApiKeyRow {
  return {
    id: '0f0f0f0f-0000-4000-8000-000000000001',
    applicationId: applicationRow().id,
    name: 'server',
    prefix: KEY.token.slice(0, 11),
    scopes: ['places:read', 'events:read', 'leads:read'],
    allowedCidrs: [],
    status: 'active',
    lastUsedAt: null,
    createdBy: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    revokedAt: null,
    ...overrides,
  };
}

function clientRow(overrides: Partial<ApiOauthClientRow> = {}): ApiOauthClientRow {
  return {
    id: '0e0e0e0e-0000-4000-8000-000000000001',
    applicationId: applicationRow().id,
    name: 'crm',
    clientId: 'jci_abc',
    secretHash: CLIENT_SECRET.hash,
    scopes: ['places:read', 'events:read'],
    status: 'active',
    createdBy: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    revokedAt: null,
    ...overrides,
  };
}

interface World {
  key?: CredentialJoin<ApiKeyRow> | null;
  client?: CredentialJoin<ApiOauthClientRow> | null;
  touched: string[];
}

function storeOf(world: World): PublicApiStore {
  return {
    keyByHash: async (hash: string) => (hash === KEY.hash ? (world.key ?? null) : null),
    clientByClientId: async (id: string) =>
      world.client?.credential.clientId === id ? world.client : null,
    clientById: async (id: string) => (world.client?.credential.id === id ? world.client : null),
    touchKey: async (id: string) => {
      world.touched.push(id);
    },
  } as unknown as PublicApiStore;
}

function allowAccess(allowed = true): ApiAccessService {
  return {
    cached: async () =>
      allowed ? { allowed: true, country: 'GB' } : { allowed: false, reason: 'plan' },
  } as unknown as ApiAccessService;
}

function resolverFor(
  world: World,
  options: { access?: boolean; config?: Record<string, unknown>; redis?: FakeRedis } = {},
) {
  const store = storeOf(world);
  const config = fakeConfig({ ...DEFAULT_CONFIG, ...options.config });
  const redis = options.redis ?? new FakeRedis();
  const tokens = new OauthTokenService(store, config, redis);
  return {
    resolver: new ApiCallerResolver(store, tokens, allowAccess(options.access ?? true), config),
    tokens,
    redis,
  };
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PublicApiRejectedError) return error.reason;
    throw error;
  }
  return 'resolved';
}

describe('ApiCallerResolver', () => {
  const join = (overrides: Partial<CredentialJoin<ApiKeyRow>> = {}): CredentialJoin<ApiKeyRow> => ({
    credential: keyRow(),
    application: applicationRow(),
    plan: planRow(),
    ...overrides,
  });

  it('resolves a live key to its application and tier', async () => {
    const world: World = { key: join(), touched: [] };
    const { resolver } = resolverFor(world);
    const { caller, deprecated } = await resolver.resolve(KEY.token, '203.0.113.9');
    expect(caller.application.id).toBe(applicationRow().id);
    expect(caller.plan.slug).toBe('base');
    expect(deprecated).toBe(false);
    expect(world.touched).toEqual([keyRow().id]);
  });

  it('narrows the key’s scopes to what the tier still sells', async () => {
    // The key holds leads:read; the tier sells places and events only.
    const { resolver } = resolverFor({ key: join(), touched: [] });
    const { caller } = await resolver.resolve(KEY.token, undefined);
    expect([...caller.scopes].toSorted()).toEqual(['events:read', 'places:read']);
  });

  it('refuses no credential, a malformed one, an unknown one and a revoked one alike', async () => {
    const world: World = { key: join({ credential: keyRow({ status: 'revoked' }) }), touched: [] };
    const { resolver } = resolverFor(world);
    expect(await reasonOf(resolver.resolve(undefined, undefined))).toBe('invalid_credential');
    expect(await reasonOf(resolver.resolve('not-a-key', undefined))).toBe('invalid_credential');
    expect(await reasonOf(resolver.resolve(mintPrefixedSecret('jk_').token, undefined))).toBe(
      'invalid_credential',
    );
    expect(await reasonOf(resolver.resolve(KEY.token, undefined))).toBe('invalid_credential');
  });

  it('refuses a suspended application', async () => {
    const world: World = {
      key: join({
        application: applicationRow({
          status: 'suspended',
          suspendedReason: 'scraping',
          suspendedAt: new Date(),
        }),
      }),
      touched: [],
    };
    expect(await reasonOf(resolverFor(world).resolver.resolve(KEY.token, undefined))).toBe(
      'suspended',
    );
  });

  it('holds a key to its address allow-list', async () => {
    const world: World = {
      key: join({ credential: keyRow({ allowedCidrs: ['203.0.113.0/24'] }) }),
      touched: [],
    };
    const { resolver } = resolverFor(world);
    await expect(resolver.resolve(KEY.token, '203.0.113.200')).resolves.toBeDefined();
    await expect(resolver.resolve(KEY.token, '::ffff:203.0.113.7')).resolves.toBeDefined();
    expect(await reasonOf(resolver.resolve(KEY.token, '198.51.100.1'))).toBe('address_not_allowed');
    expect(await reasonOf(resolver.resolve(KEY.token, undefined))).toBe('address_not_allowed');
  });

  it('refuses an application pinned to a version no longer served, and flags a deprecated one', async () => {
    const world: World = { key: join(), touched: [] };
    expect(
      await reasonOf(
        resolverFor(world, { config: { 'api.supported_versions': ['2'] } }).resolver.resolve(
          KEY.token,
          undefined,
        ),
      ),
    ).toBe('version_retired');
    const { deprecated } = await resolverFor(world, {
      config: { 'api.deprecated_versions': ['1'] },
    }).resolver.resolve(KEY.token, undefined);
    expect(deprecated).toBe(true);
  });

  it('re-asks api.access on every call: a lapsed plan stops a live key', async () => {
    const world: World = { key: join(), touched: [] };
    expect(
      await reasonOf(resolverFor(world, { access: false }).resolver.resolve(KEY.token, undefined)),
    ).toBe('access_denied');
  });
});

describe('the client-credentials grant', () => {
  const join = (overrides: Partial<CredentialJoin<ApiOauthClientRow>> = {}) => ({
    credential: clientRow(),
    application: applicationRow(),
    plan: planRow(),
    ...overrides,
  });

  it('issues a token only for the right secret, and the token resolves to the client', async () => {
    const world: World = { client: join(), touched: [] };
    const { tokens, resolver, redis } = resolverFor(world);
    expect(
      await reasonOf(
        tokens.grant({ clientId: 'jci_abc', clientSecret: mintPrefixedSecret('jcs_').token }),
      ),
    ).toBe('invalid_credential');
    expect(
      await reasonOf(tokens.grant({ clientId: 'jci_nope', clientSecret: CLIENT_SECRET.token })),
    ).toBe('invalid_credential');

    const granted = await tokens.grant({ clientId: 'jci_abc', clientSecret: CLIENT_SECRET.token });
    expect(granted.token_type).toBe('Bearer');
    expect(granted.expires_in).toBe(3_600);
    expect(granted.scope.split(' ').toSorted()).toEqual(['events:read', 'places:read']);
    // Only the hash of the token is a key; the token itself is nowhere in Redis.
    expect([...redis.strings.keys()]).toEqual([
      `api:oauth:${hashBearerToken(granted.access_token)}`,
    ]);
    expect([...redis.strings.values()].join()).not.toContain(granted.access_token);

    const { caller } = await resolver.resolve(granted.access_token, undefined);
    expect(caller.credential).toEqual({ kind: 'oauth', id: clientRow().id });
  });

  it('narrows a token to the scopes asked for, and refuses a scope the client does not hold', async () => {
    const world: World = { client: join(), touched: [] };
    const { tokens, resolver } = resolverFor(world);
    const granted = await tokens.grant({
      clientId: 'jci_abc',
      clientSecret: CLIENT_SECRET.token,
      scope: 'places:read',
    });
    expect(granted.scope).toBe('places:read');
    expect((await resolver.resolve(granted.access_token, undefined)).caller.scopes).toEqual([
      'places:read',
    ]);
    expect(
      await reasonOf(
        tokens.grant({
          clientId: 'jci_abc',
          clientSecret: CLIENT_SECRET.token,
          scope: 'leads:read',
        }),
      ),
    ).toBe('scope');
  });

  it('kills every token the moment its client is revoked', async () => {
    const world: World = { client: join(), touched: [] };
    const { tokens, resolver } = resolverFor(world);
    const granted = await tokens.grant({ clientId: 'jci_abc', clientSecret: CLIENT_SECRET.token });
    world.client = join({ credential: clientRow({ status: 'revoked', revokedAt: new Date() }) });
    expect(await reasonOf(resolver.resolve(granted.access_token, undefined))).toBe(
      'invalid_credential',
    );
  });

  it('fails closed without Redis: no token issued, none read', async () => {
    const world: World = { client: join(), touched: [] };
    const redis = new FakeRedis();
    const { tokens, resolver } = resolverFor(world, { redis });
    const granted = await tokens.grant({ clientId: 'jci_abc', clientSecret: CLIENT_SECRET.token });
    redis.broken = true;
    expect(
      await reasonOf(tokens.grant({ clientId: 'jci_abc', clientSecret: CLIENT_SECRET.token })),
    ).toBe('unmetered');
    expect(await reasonOf(resolver.resolve(granted.access_token, undefined))).toBe('unmetered');
  });
});

describe('RateLimiterService — the tier’s per-minute limit', () => {
  it('admits the limit, refuses the next call with when it lifts, and resets each minute', async () => {
    const limiter = new RateLimiterService(new FakeRedis());
    const now = new Date('2026-09-26T10:00:30.000Z');
    for (let index = 0; index < 3; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential calls are the point.
      const decision = await limiter.take('app', 3, now);
      expect(decision.remaining).toBe(2 - index);
    }
    const refused = await limiter.take('app', 3, now).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PublicApiRejectedError);
    expect((refused as PublicApiRejectedError).reason).toBe('rate_limited');
    expect((refused as PublicApiRejectedError).details).toEqual({
      limit: 3,
      resetsAt: '2026-09-26T10:01:00.000Z',
    });
    // Another application's window is its own.
    await expect(limiter.take('other', 3, now)).resolves.toMatchObject({ remaining: 2 });
    // The next minute starts again.
    await expect(
      limiter.take('app', 3, new Date('2026-09-26T10:01:00.000Z')),
    ).resolves.toMatchObject({
      remaining: 2,
    });
  });

  it('fails closed: a call that cannot be counted is not served', async () => {
    const redis = new FakeRedis();
    redis.broken = true;
    const refused = await new RateLimiterService(redis)
      .take('app', 3)
      .catch((error: unknown) => error);
    expect((refused as PublicApiRejectedError).reason).toBe('unmetered');
  });
});

function contextFor(headers: Record<string, string>, resource: string | null) {
  const request: Record<string, unknown> = { headers, ip: '203.0.113.9' };
  const responseHeaders: Record<string, string> = {};
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({
        setHeader: (name: string, value: string) => {
          responseHeaders[name] = value;
        },
      }),
    }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
  const reflector = { getAllAndOverride: () => resource } as unknown as Reflector;
  return { context, request, responseHeaders, reflector };
}

describe('ApiKeyGuard', () => {
  function guardFor(resource: string | null) {
    const world: World = {
      key: { credential: keyRow(), application: applicationRow(), plan: planRow() },
      touched: [],
    };
    const { resolver, redis } = resolverFor(world);
    const parts = contextFor({ 'x-jeiger-api-key': KEY.token }, resource);
    return {
      ...parts,
      guard: new ApiKeyGuard(
        parts.reflector,
        resolver,
        new RateLimiterService(redis),
        new MeterService(redis, {} as never, {} as never),
      ),
      redis,
    };
  }

  it('admits a held scope, attaches the caller and answers the rate headers', async () => {
    const { guard, context, request, responseHeaders } = guardFor('places');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request['apiCaller']).toBeDefined();
    expect(responseHeaders['RateLimit-Limit']).toBe('3');
    expect(responseHeaders['RateLimit-Remaining']).toBe('2');
  });

  it('refuses a scope the tier does not sell with 403 scope', async () => {
    const { guard, context } = guardFor('leads');
    const error = await guard.canActivate(context).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({ reason: 'scope' });
  });

  it('answers 429 with Retry-After once the tier’s minute is spent', async () => {
    const { guard, context, responseHeaders, redis } = guardFor('places');
    for (let index = 0; index < 3; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential calls are the point.
      await guard.canActivate(context);
    }
    const error = await guard.canActivate(context).catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).getResponse()).toMatchObject({ reason: 'rate_limited' });
    expect(responseHeaders['RateLimit-Remaining']).toBe('0');
    expect(Number(responseHeaders['Retry-After'])).toBeGreaterThanOrEqual(0);
    // P91b · the refusal is the burst detector's signal — and never a billed call.
    await new Promise((resolve) => setImmediate(resolve));
    const day = new Date().toISOString().slice(0, 10);
    const counted = redis.hashes.get(redisKeys.meter(day, APPLICATION));
    expect(counted?.get('signal:rate_limited')).toBe(1);
    expect(counted?.get('places')).toBeUndefined();
  });

  it('refuses a request with no credential with 401', async () => {
    const { reflector } = contextFor({}, 'places');
    const { resolver, redis } = resolverFor({ touched: [] });
    const guard = new ApiKeyGuard(
      reflector,
      resolver,
      new RateLimiterService(redis),
      new MeterService(redis, {} as never, {} as never),
    );
    const error = await guard
      .canActivate(contextFor({}, 'places').context)
      .catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(401);
  });
});

describe('credentialOf and addressAllowed', () => {
  it('reads the key header first, then a Bearer', () => {
    expect(credentialOf({ 'x-jeiger-api-key': ' jk_x ' })).toBe('jk_x');
    expect(credentialOf({ authorization: 'Bearer jat_y' })).toBe('jat_y');
    expect(credentialOf({ authorization: 'Basic abc' })).toBeUndefined();
    expect(credentialOf({})).toBeUndefined();
  });

  it('admits everybody with no list, and nobody unreadable with one', () => {
    expect(addressAllowed(undefined, [])).toBe(true);
    expect(addressAllowed('2001:db8::1', ['2001:db8::/32'])).toBe(true);
    expect(addressAllowed('2001:db9::1', ['2001:db8::/32'])).toBe(false);
    expect(addressAllowed('garbage', ['0.0.0.0/0'])).toBe(false);
  });
});

describe('MeterInterceptor (P91b signals)', () => {
  it('counts a served page after the first as the scrape detector’s signal', async () => {
    const redis = new FakeRedis();
    const meter = new MeterService(redis, {} as never, {} as never);
    const caller = { application: applicationRow() };
    const run = async (query: Record<string, unknown>) => {
      const context = {
        switchToHttp: () => ({ getRequest: () => ({ headers: {}, query, apiCaller: caller }) }),
        getHandler: () => undefined,
        getClass: () => undefined,
      } as unknown as ExecutionContext;
      const reflector = { getAllAndOverride: () => 'places' } as unknown as Reflector;
      await lastValueFrom(
        new MeterInterceptor(reflector, meter).intercept(context, { handle: () => of([]) }),
      );
      await new Promise((resolve) => setImmediate(resolve));
    };
    await run({});
    await run({ cursor: 'abc' });
    await run({ cursor: '' });
    const day = new Date().toISOString().slice(0, 10);
    const counted = redis.hashes.get(redisKeys.meter(day, APPLICATION));
    expect(counted?.get('places')).toBe(3);
    expect(counted?.get('signal:paged')).toBe(1);
  });

  it('reads only a non-empty string cursor as a page after the first', () => {
    expect(isPagedRequest(undefined)).toBe(false);
    expect(isPagedRequest({ cursor: '' })).toBe(false);
    expect(isPagedRequest({ cursor: ['a'] })).toBe(false);
    expect(isPagedRequest({ cursor: 'eyJ' })).toBe(true);
  });
});
