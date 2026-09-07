/**
 * The placeholder admin gate.
 *
 * Its value today is entirely in what it *refuses*: internal roles arrive in
 * P13, so anything it lets through now would be an open admin route nobody is
 * looking at. These assertions are the record of that, and the fixtures P13
 * inherits when it swaps in the real `RolesGuard`.
 */

import { ForbiddenException, Logger, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import {
  ADMIN_ONLY_KEY,
  AdminGuard,
  SUPER_ADMIN_ROLE,
} from '../../../src/modules/config/guards/admin.guard.js';

/** Stand-ins for the handler and controller the reflector would read metadata from. */
function handler(): void {
  /* the guard only ever passes this to the reflector */
}
class ProbeController {
  handler = handler;
}

function contextWith(user?: { id?: string; roles?: readonly string[] }): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => ProbeController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function guardFor(adminOnly: boolean | undefined): AdminGuard {
  const reflector = new Reflector();
  vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(adminOnly);
  return new AdminGuard(reflector);
}

describe('AdminGuard', () => {
  it('refuses an unauthenticated caller on an @AdminOnly route', () => {
    expect(() => guardFor(true).canActivate(contextWith())).toThrow(ForbiddenException);
  });

  it('refuses a caller with no admin role', () => {
    expect(() => guardFor(true).canActivate(contextWith({ id: 'u1', roles: ['user'] }))).toThrow(
      ForbiddenException,
    );
  });

  it('admits a caller holding the Super Admin role', () => {
    // Nothing populates `request.user.roles` until P13, so this is the shape
    // that prompt has to produce rather than a path reachable today.
    expect(guardFor(true).canActivate(contextWith({ id: 'u1', roles: [SUPER_ADMIN_ROLE] }))).toBe(
      true,
    );
  });

  it('ignores routes that are not marked @AdminOnly', () => {
    expect(guardFor(undefined).canActivate(contextWith())).toBe(true);
  });

  it('names no missing role in the refusal', () => {
    // Telling an unauthorised caller which role it lacks is a map of the
    // admin surface.
    try {
      guardFor(true).canActivate(contextWith({ roles: ['user'] }));
      expect.unreachable('the guard should have refused');
    } catch (error) {
      expect((error as Error).message).not.toContain(SUPER_ADMIN_ROLE);
    }
  });

  it('says once at boot that it is a placeholder', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    guardFor(true).onModuleInit();
    // A placeholder whose state is invisible in the log is worse than no
    // placeholder — the same reason `JwtAuthGuard` warns.
    expect(warn.mock.calls[0]?.[0]).toContain('P13');
  });

  it('keys its metadata under a namespaced symbol-like string', () => {
    expect(ADMIN_ONLY_KEY).toBe('jeiger:adminOnly');
  });
});
