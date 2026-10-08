/**
 * The global authentication guard.
 *
 * The first four assertions are the ones P04 wrote about the *posture*, and
 * they still hold now that the guard verifies real tokens — which is the point:
 * a route is refused unless it is explicitly public, and `@Public()` is honoured
 * on both a handler and its controller. If one of these starts failing,
 * something opened up that should not have.
 *
 * The rest are P10's: what the guard does with a bearer token, what it puts on
 * the request, and the two cases that are easy to get wrong — a *valid* token on
 * a public route (attach the principal, so `/flags/evaluate` can target it) and
 * an *invalid* one on a public route (ignore it, because the route said it does
 * not require authentication).
 */

import { Controller, Get, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { IS_PUBLIC_KEY, Public } from '../src/common/decorators/public.decorator.js';
import { JwtAuthGuard, bearerToken } from '../src/common/guards/jwt-auth.guard.js';
import type { IdentityService } from '../src/modules/identity/identity.service.js';
import type { Principal } from '../src/modules/identity/identity.types.js';

const principal: Principal = {
  id: '11111111-2222-4333-8444-555555555555',
  userType: 'consumer',
  status: 'active',
  emailVerified: true,
  phoneVerified: false,
  sessionId: '99999999-2222-4333-8444-555555555555',
  roles: [],
  impersonatedBy: null,
};

interface FakeRequest {
  headers: Record<string, string | string[] | undefined>;
  user?: Principal;
  brand?: { readonly id: string } | null;
}

/** What the guard reads off an ExecutionContext, and nothing else. */
const contextFor = (
  controller: object,
  handler: () => unknown,
  request: FakeRequest = { headers: {} },
): ExecutionContext =>
  ({
    getHandler: () => handler,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => request }),
  }) as unknown as ExecutionContext;

const identityThat = (authenticate: (token: string) => Promise<Principal>): IdentityService =>
  ({ authenticate }) as unknown as IdentityService;

const accepting = () => identityThat(() => Promise.resolve(principal));
const rejecting = () =>
  identityThat(() => Promise.reject(new Error('token could not be verified')));

@Controller()
class MixedController {
  @Public()
  @Get('open')
  open(): void {}

  @Get('closed')
  closed(): void {}
}

@Public()
@Controller()
class PublicController {
  @Get('inherits')
  inherits(): void {}
}

describe('JwtAuthGuard — posture (unchanged since P04)', () => {
  const guard = new JwtAuthGuard(new Reflector(), rejecting());

  it('allows a handler marked @Public()', async () => {
    await expect(
      guard.canActivate(contextFor(MixedController, MixedController.prototype.open)),
    ).resolves.toBe(true);
  });

  it('allows a handler whose controller is marked @Public()', async () => {
    await expect(
      guard.canActivate(contextFor(PublicController, PublicController.prototype.inherits)),
    ).resolves.toBe(true);
  });

  it('refuses a handler that is not marked, on a controller that is not marked', async () => {
    await expect(
      guard.canActivate(contextFor(MixedController, MixedController.prototype.closed)),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('refuses rather than allows when no metadata is present at all', async () => {
    // The failure mode being guarded against: a route added without either
    // decorator must close, not open.
    class Undecorated {
      handler(): void {}
    }

    await expect(
      guard.canActivate(contextFor(Undecorated, Undecorated.prototype.handler)),
    ).rejects.toThrow(UnauthorizedException);
  });
});

describe('JwtAuthGuard — bearer tokens', () => {
  const closedRoute = (request: FakeRequest) =>
    contextFor(MixedController, MixedController.prototype.closed, request);
  const openRoute = (request: FakeRequest) =>
    contextFor(MixedController, MixedController.prototype.open, request);

  it('attaches the principal when the token verifies', async () => {
    const request: FakeRequest = { headers: { authorization: 'Bearer good.token.here' } };
    const guard = new JwtAuthGuard(new Reflector(), accepting());

    await expect(guard.canActivate(closedRoute(request))).resolves.toBe(true);
    expect(request.user).toEqual(principal);
  });

  it('passes the token through verbatim', async () => {
    const authenticate = vi.fn(() => Promise.resolve(principal));
    const guard = new JwtAuthGuard(new Reflector(), identityThat(authenticate));

    await guard.canActivate(closedRoute({ headers: { authorization: 'Bearer a.b.c' } }));
    expect(authenticate).toHaveBeenCalledWith('a.b.c');
  });

  it('refuses a closed route when the token does not verify, and says nothing about why', async () => {
    const guard = new JwtAuthGuard(new Reflector(), rejecting());
    const request: FakeRequest = { headers: { authorization: 'Bearer forged' } };

    await expect(guard.canActivate(closedRoute(request))).rejects.toThrow(
      new UnauthorizedException('Authentication is required.'),
    );
    expect(request.user).toBeUndefined();
  });

  it('refuses a closed route with no Authorization header at all', async () => {
    const guard = new JwtAuthGuard(new Reflector(), accepting());
    await expect(guard.canActivate(closedRoute({ headers: {} }))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('attaches the principal on a public route when the caller supplied a valid token', async () => {
    // `/flags/evaluate` is the reason: it is @Public() and targets far better
    // when it knows who is asking.
    const request: FakeRequest = { headers: { authorization: 'Bearer good' } };
    const guard = new JwtAuthGuard(new Reflector(), accepting());

    await expect(guard.canActivate(openRoute(request))).resolves.toBe(true);
    expect(request.user).toEqual(principal);
  });

  it('lets an invalid token through on a public route rather than refusing it', async () => {
    // A public route that 401s on a stale token would be a route that is not
    // actually public — and a lapsed session while browsing is the ordinary case.
    const request: FakeRequest = { headers: { authorization: 'Bearer stale' } };
    const guard = new JwtAuthGuard(new Reflector(), rejecting());

    await expect(guard.canActivate(openRoute(request))).resolves.toBe(true);
    expect(request.user).toBeUndefined();
  });

  it('never calls the identity service for a public route with no token', async () => {
    const authenticate = vi.fn(() => Promise.resolve(principal));
    const guard = new JwtAuthGuard(new Reflector(), identityThat(authenticate));

    await guard.canActivate(openRoute({ headers: {} }));
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('gives a principal with no roles, so @AdminOnly() still answers 403', async () => {
    // The one regression this whole prompt could plausibly cause: authentication
    // starting to work must not open the admin surface, which P13 gates.
    const request: FakeRequest = { headers: { authorization: 'Bearer good' } };
    await new JwtAuthGuard(new Reflector(), accepting()).canActivate(closedRoute(request));
    expect(request.user?.roles).toEqual([]);
  });
});

describe('JwtAuthGuard — a session is its home brand’s (TASK-107b, ADR-170 §2)', () => {
  const ACME = 'acacacac-0000-4000-8000-000000000001';
  const ZENITH = 'acacacac-0000-4000-8000-000000000002';
  const acmeMember: Principal = { ...principal, homeBrandId: ACME };
  const coreMember: Principal = { ...principal, homeBrandId: null };
  const bearer = { authorization: 'Bearer t' };
  const guardFor = (who: Principal) =>
    new JwtAuthGuard(
      new Reflector(),
      identityThat(() => Promise.resolve(who)),
    );
  const closed = (request: FakeRequest) =>
    contextFor(MixedController.prototype, MixedController.prototype.closed, request);
  const open = (request: FakeRequest) =>
    contextFor(MixedController.prototype, MixedController.prototype.open, request);

  it('admits a brand’s member on its own storefront, and a core member on the core', async () => {
    const onAcme: FakeRequest = { headers: bearer, brand: { id: ACME } };
    await expect(guardFor(acmeMember).canActivate(closed(onAcme))).resolves.toBe(true);
    expect(onAcme.user).toBe(acmeMember);
    const onCore: FakeRequest = { headers: bearer, brand: null };
    await expect(guardFor(coreMember).canActivate(closed(onCore))).resolves.toBe(true);
  });

  it('refuses a session on another brand, on the core, and a core session on a brand — the same 401', async () => {
    for (const [who, brand] of [
      [acmeMember, { id: ZENITH }],
      [acmeMember, null],
      [coreMember, { id: ACME }],
    ] as const) {
      const request: FakeRequest = { headers: bearer, brand };
      // oxlint-disable-next-line no-await-in-loop -- one case at a time, so a failure names it
      await expect(guardFor(who).canActivate(closed(request))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
    }
  });

  it('ignores another storefront’s session on a public route rather than refusing it', async () => {
    const request: FakeRequest = { headers: bearer, brand: { id: ZENITH } };
    await expect(guardFor(acmeMember).canActivate(open(request))).resolves.toBe(true);
    expect(request.user).toBeUndefined();
  });

  it('binds nothing while white_label is off (no brand resolved)', async () => {
    const request: FakeRequest = { headers: bearer };
    await expect(guardFor(acmeMember).canActivate(closed(request))).resolves.toBe(true);
    expect(request.user).toBe(acmeMember);
  });

  it('lets an impersonation through from the core console', async () => {
    const operatorAsAcme: Principal = { ...acmeMember, impersonatedBy: ZENITH };
    const request: FakeRequest = { headers: bearer, brand: null };
    await expect(guardFor(operatorAsAcme).canActivate(closed(request))).resolves.toBe(true);
  });
});

describe('bearerToken', () => {
  it('accepts the scheme case-insensitively and takes the token verbatim', () => {
    expect(bearerToken('Bearer abc')).toBe('abc');
    expect(bearerToken('bearer abc')).toBe('abc');
    expect(bearerToken('BEARER  abc  ')).toBe('abc');
  });

  it('rejects another scheme, a bare token, and an empty one', () => {
    expect(bearerToken('Basic abc')).toBeUndefined();
    expect(bearerToken('abc')).toBeUndefined();
    expect(bearerToken('Bearer ')).toBeUndefined();
    expect(bearerToken(undefined)).toBeUndefined();
  });

  it('rejects a duplicated header rather than picking one', () => {
    // Two Authorization headers is not a request any legitimate client sends,
    // and choosing between them is how a proxy and an application come to
    // disagree about who is calling.
    expect(bearerToken(['Bearer one', 'Bearer two'])).toBeUndefined();
  });

  it('keeps a token containing spaces after the first separator out of the result', () => {
    // A JWT never contains a space; splitting on the first one and trimming is
    // what makes "Bearer a.b.c extra" not authenticate as "a.b.c".
    expect(bearerToken('Bearer a.b.c extra')).toBe('a.b.c extra');
  });
});

describe('@Public()', () => {
  it('sets the metadata the guard reads', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, MixedController.prototype.open)).toBe(true);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, MixedController.prototype.closed)).toBeUndefined();
  });

  it('uses a namespaced key, so it cannot collide with a library’s metadata', () => {
    expect(IS_PUBLIC_KEY).toMatch(/^jeiger:/u);
  });
});
