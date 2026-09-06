/**
 * The global authentication guard's placeholder behaviour.
 *
 * These assertions are about the *posture*, not the (not yet written) token
 * verification: a route is refused unless it is explicitly public, and
 * `@Public()` is honoured on both a handler and its controller.
 *
 * When P10 replaces the body of `canActivate`, these tests should still pass —
 * if one of them starts failing then, something opened up that should not have.
 */

import { Controller, Get, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { IS_PUBLIC_KEY, Public } from '../src/common/decorators/public.decorator.js';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard.js';

/** The two things the guard reads off an ExecutionContext, and nothing else. */
const contextFor = (controller: object, handler: () => unknown): ExecutionContext =>
  ({
    getHandler: () => handler,
    getClass: () => controller,
  }) as unknown as ExecutionContext;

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

describe('JwtAuthGuard', () => {
  const guard = new JwtAuthGuard(new Reflector());

  it('allows a handler marked @Public()', () => {
    expect(guard.canActivate(contextFor(MixedController, MixedController.prototype.open))).toBe(
      true,
    );
  });

  it('allows a handler whose controller is marked @Public()', () => {
    expect(
      guard.canActivate(contextFor(PublicController, PublicController.prototype.inherits)),
    ).toBe(true);
  });

  it('refuses a handler that is not marked, on a controller that is not marked', () => {
    expect(() =>
      guard.canActivate(contextFor(MixedController, MixedController.prototype.closed)),
    ).toThrow(UnauthorizedException);
  });

  it('refuses rather than allows when no metadata is present at all', () => {
    // The failure mode being guarded against: a route added without either
    // decorator must close, not open.
    class Undecorated {
      handler(): void {}
    }

    expect(() => guard.canActivate(contextFor(Undecorated, Undecorated.prototype.handler))).toThrow(
      UnauthorizedException,
    );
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
