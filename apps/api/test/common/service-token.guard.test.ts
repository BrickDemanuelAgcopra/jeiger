/**
 * `ServiceTokenGuard` — the door `apps/game` comes through (P58).
 *
 * The properties worth asserting are all about what happens when something is
 * *missing*, because a service credential that fails open is an open endpoint
 * with an authentication story attached to it.
 */

import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  ServiceTokenGuard,
  SERVICE_TOKEN_HEADER,
} from '../../src/common/guards/service-token.guard.js';

const SECRET = 'a-long-shared-secret-value';

function contextWith(headers: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
    getHandler: () => () => undefined,
    getClass: () => contextWith,
  } as unknown as ExecutionContext;
}

function build(options: {
  readonly caller?: string | undefined;
  readonly secret?: string | undefined;
}) {
  const reflector = { getAllAndOverride: vi.fn(() => options.caller) } as unknown as Reflector;
  const env = { optional: vi.fn(() => options.secret) } as never;
  return new ServiceTokenGuard(reflector, env);
}

describe('routes this guard has no opinion about', () => {
  it('lets an ordinary route through untouched', () => {
    const guard = build({ caller: undefined, secret: SECRET });
    expect(guard.canActivate(contextWith({}))).toBe(true);
  });
});

describe('a service route', () => {
  it('accepts the configured secret', () => {
    const guard = build({ caller: 'game', secret: SECRET });
    expect(guard.canActivate(contextWith({ [SERVICE_TOKEN_HEADER]: SECRET }))).toBe(true);
  });

  it('refuses a wrong one', () => {
    const guard = build({ caller: 'game', secret: SECRET });
    expect(() => guard.canActivate(contextWith({ [SERVICE_TOKEN_HEADER]: 'nope' }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses a missing header', () => {
    const guard = build({ caller: 'game', secret: SECRET });
    expect(() => guard.canActivate(contextWith({}))).toThrow(UnauthorizedException);
  });

  it('refuses a header that is not a string — an array, from a repeated header', () => {
    const guard = build({ caller: 'game', secret: SECRET });
    expect(() => guard.canActivate(contextWith({ [SERVICE_TOKEN_HEADER]: [SECRET] }))).toThrow(
      UnauthorizedException,
    );
  });

  /*
   * The property that matters most. Until P59 there is no game server and no
   * deployment sets `GAME_SERVICE_TOKEN`; a guard that treated "unconfigured"
   * as "unguarded" would leave these routes open on every one of them.
   */
  it('refuses EVERY call when no secret is configured, rather than accepting any', () => {
    const guard = build({ caller: 'game', secret: undefined });

    expect(() => guard.canActivate(contextWith({}))).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(contextWith({ [SERVICE_TOKEN_HEADER]: '' }))).toThrow(
      UnauthorizedException,
    );
    expect(() => guard.canActivate(contextWith({ [SERVICE_TOKEN_HEADER]: SECRET }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses when the secret is configured as an empty string', () => {
    const guard = build({ caller: 'game', secret: '' });
    expect(() => guard.canActivate(contextWith({ [SERVICE_TOKEN_HEADER]: '' }))).toThrow(
      UnauthorizedException,
    );
  });

  /*
   * `timingSafeEqual` throws on a length mismatch, which would itself be an
   * oracle; both sides are hashed to a fixed width first. This asserts the
   * behaviour rather than the timing: a wrong-length token is refused, not a
   * crash.
   */
  it('refuses tokens of the wrong length without throwing something else', () => {
    const guard = build({ caller: 'game', secret: SECRET });
    for (const presented of ['', 'x', `${SECRET}x`, SECRET.slice(0, -1)]) {
      expect(() => guard.canActivate(contextWith({ [SERVICE_TOKEN_HEADER]: presented }))).toThrow(
        UnauthorizedException,
      );
    }
  });
});
