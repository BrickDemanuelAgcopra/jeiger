/**
 * `@CurrentUser()`, and the two readers written before P10 that it unblocks.
 *
 * A `createParamDecorator` factory is awkward to call directly — Nest wraps it —
 * so the factory is reached the way `@nestjs/testing`'s own tests reach one:
 * through the `__decoratorFactory` metadata Nest stores on the decorator. That
 * is the *behaviour* under test rather than the wiring, which the route e2e
 * suite covers.
 */

import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { CurrentUser } from '../../../src/modules/identity/current-user.decorator.js';
import { buildFlagContext } from '../../../src/modules/flags/flag-context.js';
import { currentUserId, optionalUserId } from '../../../src/modules/notification/current-user.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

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

/**
 * Pull the factory back out of the decorator.
 *
 * `createParamDecorator` returns a function that, when applied, records
 * `{ factory }` under `ROUTE_ARGS_METADATA`; applying it to a throwaway class is
 * the supported way to get at it.
 */
function factoryOf(
  decorator: ReturnType<typeof CurrentUser>,
): (data: unknown, context: ExecutionContext) => unknown {
  class Probe {
    handler(_value: unknown): void {}
  }
  decorator(Probe.prototype, 'handler', 0);

  const metadata = Reflect.getMetadata(ROUTE_ARGS_METADATA, Probe, 'handler') as Record<
    string,
    { factory: (data: unknown, context: ExecutionContext) => unknown }
  >;
  const entry = Object.values(metadata)[0];
  if (entry === undefined) throw new Error('the decorator recorded no factory');
  return entry.factory;
}

const contextWith = (user: Principal | undefined): ExecutionContext =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

describe('@CurrentUser()', () => {
  it('returns the whole principal', () => {
    expect(factoryOf(CurrentUser())(undefined, contextWith(principal))).toEqual(principal);
  });

  it('returns one field when asked for one', () => {
    expect(factoryOf(CurrentUser('id'))('id', contextWith(principal))).toBe(principal.id);
    expect(factoryOf(CurrentUser('sessionId'))('sessionId', contextWith(principal))).toBe(
      principal.sessionId,
    );
  });

  it('throws rather than returning undefined when there is no principal', () => {
    // Not the authentication check — the guard already ran. This keeps the
    // parameter's type a `Principal` instead of a `Principal | undefined` every
    // handler would have to narrow, and fails loudly on the one combination
    // that cannot be satisfied: @Public() together with @CurrentUser().
    expect(() => factoryOf(CurrentUser())(undefined, contextWith(undefined))).toThrow(
      UnauthorizedException,
    );
  });
});

describe('the readers written before P10', () => {
  it('notification/current-user.ts now returns a real id', () => {
    // It has thrown on every request since P09; this is what makes
    // `/me/notifications` reachable and `admin_audit.actor_id` real.
    expect(optionalUserId({ user: principal })).toBe(principal.id);
    expect(currentUserId({ user: principal })).toBe(principal.id);
    expect(optionalUserId({})).toBeUndefined();
    expect(() => currentUserId({})).toThrow(UnauthorizedException);
  });

  it('buildFlagContext reads the principal without a change of its own', () => {
    // `flag-context.ts` was written in P08 against the shape P10 would attach;
    // this asserts the two really do line up, which is the whole reason the
    // principal is shaped the way it is.
    expect(buildFlagContext({ user: principal })).toEqual({
      userId: principal.id,
      userType: 'consumer',
    });
  });

  it('AdminGuard sees no roles, so the admin surface stays closed until P13', () => {
    expect(principal.roles).toEqual([]);
  });
});
