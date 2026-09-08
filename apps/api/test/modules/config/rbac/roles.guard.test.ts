/**
 * `RolesGuard` — the real internal gate, replacing P07's placeholder.
 *
 * The placeholder's assertions were entirely about what it *refused*, because
 * nothing could satisfy it. These are about what it now admits and, more
 * importantly, about the three refusals that are security boundaries rather
 * than validation: an impersonated session may not reach a gated route, a
 * scoped permission is asked at its scope rather than platform-wide, and a
 * refusal names nothing.
 */

import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { SUPER_ADMIN_ROLE } from '@jeiger/contracts';

import type { RbacService } from '../../../../src/modules/config/rbac/rbac.service.js';
import {
  ADMIN_ONLY_KEY,
  AdminOnly,
  PERMISSIONS_KEY,
  PERMISSION_SCOPE_KEY,
  ROLES_KEY,
  RequiresPermission,
  Roles,
  RolesGuard,
} from '../../../../src/modules/config/rbac/roles.guard.js';

/** Stand-ins for the handler and controller the reflector reads metadata from. */
function handler(): void {
  /* the guard only ever passes this to the reflector */
}
class ProbeController {
  handler = handler;
}

interface Declared {
  adminOnly?: boolean;
  roles?: readonly string[];
  permissions?: readonly string[];
  scopeParam?: string;
}

interface Caller {
  id?: string;
  roles?: readonly string[];
  impersonatedBy?: string | null;
}

/**
 * One `ExecutionContext` over **one** request object.
 *
 * The request has to be the same object on every `getRequest()` call, because
 * the guard memoises its verdict on it — and because that is what Express does.
 */
function contextWith(user?: Caller, params: Record<string, string> = {}): ExecutionContext {
  const request = { user, params };
  return {
    getHandler: () => handler,
    getClass: () => ProbeController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function guardFor(declared: Declared, can: (permission: string, scopeId?: string) => boolean) {
  const reflector = new Reflector();
  vi.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: unknown) => {
    if (key === ADMIN_ONLY_KEY) return declared.adminOnly as never;
    if (key === ROLES_KEY) return declared.roles as never;
    if (key === PERMISSIONS_KEY) return declared.permissions as never;
    if (key === PERMISSION_SCOPE_KEY) return declared.scopeParam as never;
    return undefined as never;
  });

  const calls: { permission: string; scopeId: string | undefined }[] = [];
  const rbac = {
    can: vi.fn(async (_userId: string, permission: string, scopeId?: string) => {
      calls.push({ permission, scopeId });
      return can(permission, scopeId);
    }),
  } as unknown as RbacService;

  return { guard: new RolesGuard(reflector, rbac), calls };
}

const YES = () => true;
const NO = () => false;

describe('a route that declares nothing', () => {
  it('is not the guard’s business', async () => {
    // A class-level `@AdminOnly()` puts the guard on every handler of that
    // controller; one that declares nothing of its own is still covered by the
    // class-level declaration, and a handler with neither is not gated here.
    const { guard } = guardFor({}, NO);
    expect(await guard.canActivate(contextWith())).toBe(true);
  });
});

describe('@AdminOnly()', () => {
  it('refuses a caller with no principal', async () => {
    const { guard } = guardFor({ adminOnly: true }, YES);
    await expect(guard.canActivate(contextWith())).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a caller holding no internal role', async () => {
    const { guard } = guardFor({ adminOnly: true }, YES);
    await expect(
      guard.canActivate(contextWith({ id: 'u1', roles: ['business.owner'], impersonatedBy: null })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('admits any of the sixteen internal roles', async () => {
    const { guard } = guardFor({ adminOnly: true }, YES);
    const admitted = await Promise.all(
      [SUPER_ADMIN_ROLE, 'readonly_auditor', 'trust_safety'].map((role) =>
        guard.canActivate(contextWith({ id: 'u1', roles: [role], impersonatedBy: null })),
      ),
    );
    expect(admitted).toEqual([true, true, true]);
  });

  it('names no missing role in the refusal', async () => {
    // Telling an unauthorised caller which role it lacks is a map of the admin
    // surface — the same rule the P07 placeholder established.
    const { guard } = guardFor({ adminOnly: true }, YES);
    await expect(
      guard.canActivate(contextWith({ id: 'u1', roles: [], impersonatedBy: null })),
    ).rejects.toThrow(/^(?!.*super_admin).*$/u);
  });
});

describe('@Roles()', () => {
  it('is satisfied by holding any one of the named roles', async () => {
    const { guard } = guardFor({ roles: ['trust_safety', 'security'] }, YES);
    expect(
      await guard.canActivate(contextWith({ id: 'u1', roles: ['security'], impersonatedBy: null })),
    ).toBe(true);
  });

  it('refuses a caller holding none of them', async () => {
    const { guard } = guardFor({ roles: ['trust_safety'] }, YES);
    await expect(
      guard.canActivate(contextWith({ id: 'u1', roles: ['analytics'], impersonatedBy: null })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('@RequiresPermission()', () => {
  it('asks the RBAC engine rather than deriving from the principal’s roles', async () => {
    // The derived answer would be scope-blind, so a Manager of one business
    // would satisfy `permission.business.edit` on another business's route.
    const { guard, calls } = guardFor({ permissions: ['permission.config.edit'] }, YES);

    expect(
      await guard.canActivate(
        contextWith({ id: 'u1', roles: ['super_admin'], impersonatedBy: null }),
      ),
    ).toBe(true);
    expect(calls).toEqual([{ permission: 'permission.config.edit', scopeId: undefined }]);
  });

  it('asks the platform-wide question when no scope parameter is declared', async () => {
    const { guard, calls } = guardFor({ permissions: ['permission.config.read'] }, YES);
    await guard.canActivate(contextWith({ id: 'u1', roles: ['analytics'], impersonatedBy: null }));
    expect(calls[0]?.scopeId).toBeUndefined();
  });

  it('reads the declared route parameter as the scope', async () => {
    const { guard, calls } = guardFor(
      { permissions: ['permission.team.manage'], scopeParam: 'businessId' },
      YES,
    );

    await guard.canActivate(
      contextWith({ id: 'u1', roles: [], impersonatedBy: null }, { businessId: 'b1' }),
    );
    expect(calls[0]).toEqual({ permission: 'permission.team.manage', scopeId: 'b1' });
  });

  it('falls back to the platform-wide question when the parameter is missing', async () => {
    // The safe direction for a mistake in a route definition: the route
    // becomes "an internal role may do this", not "anybody may".
    const { guard, calls } = guardFor(
      { permissions: ['permission.team.manage'], scopeParam: 'businessId' },
      YES,
    );

    await guard.canActivate(contextWith({ id: 'u1', roles: [], impersonatedBy: null }, {}));
    expect(calls[0]?.scopeId).toBeUndefined();
  });

  it('refuses when the engine says no', async () => {
    const { guard } = guardFor({ permissions: ['permission.config.edit'] }, NO);
    await expect(
      guard.canActivate(
        contextWith({ id: 'u1', roles: ['readonly_auditor'], impersonatedBy: null }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('requires every declared permission, not any of them', async () => {
    const { guard } = guardFor(
      { permissions: ['permission.config.read', 'permission.config.edit'] },
      (permission) => permission === 'permission.config.read',
    );
    await expect(
      guard.canActivate(contextWith({ id: 'u1', roles: ['super_admin'], impersonatedBy: null })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses at decoration time if the key is not catalogued', () => {
    // A typo would otherwise produce a route gated by a permission nobody can
    // hold, which reads as "locked down" and is in fact "unreachable".
    expect(() => RequiresPermission('permission.made.up' as never)).toThrow(
      /not a catalogued permission/u,
    );
  });
});

describe('the second attachment', () => {
  it('answers a repeat call from the memo, without asking the engine again', async () => {
    // A controller marked `@AdminOnly()` whose handler carries
    // `@RequiresPermission()` attaches this guard twice, and Nest concatenates
    // the two lists rather than deduplicating them — measured, not assumed.
    const { guard, calls } = guardFor(
      { adminOnly: true, permissions: ['permission.config.edit'] },
      YES,
    );
    const request = contextWith({ id: 'u1', roles: ['super_admin'], impersonatedBy: null });

    expect(await guard.canActivate(request)).toBe(true);
    expect(await guard.canActivate(request)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('does not memoise across requests', async () => {
    const { guard, calls } = guardFor({ permissions: ['permission.config.edit'] }, YES);

    await guard.canActivate(contextWith({ id: 'u1', roles: [], impersonatedBy: null }));
    await guard.canActivate(contextWith({ id: 'u2', roles: [], impersonatedBy: null }));
    expect(calls).toHaveLength(2);
  });
});

describe('an impersonated session', () => {
  it('is refused on an @AdminOnly() route even holding an internal role', async () => {
    // Impersonation exists so support can *see* what a user sees. Letting it
    // also act as an administrator would turn it into a way to launder an admin
    // action into somebody else's name.
    const { guard } = guardFor({ adminOnly: true }, YES);
    await expect(
      guard.canActivate(
        contextWith({ id: 'u1', roles: [SUPER_ADMIN_ROLE], impersonatedBy: 'operator-1' }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('is refused before the RBAC engine is consulted', async () => {
    const { guard, calls } = guardFor({ permissions: ['permission.config.edit'] }, YES);
    await expect(
      guard.canActivate(
        contextWith({ id: 'u1', roles: [SUPER_ADMIN_ROLE], impersonatedBy: 'operator-1' }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(calls).toEqual([]);
  });
});

describe('the decorators', () => {
  it('key their metadata under namespaced strings', () => {
    expect(ADMIN_ONLY_KEY).toBe('jeiger:adminOnly');
    expect(ROLES_KEY).toBe('jeiger:roles');
    expect(PERMISSIONS_KEY).toBe('jeiger:permissions');
    expect(PERMISSION_SCOPE_KEY).toBe('jeiger:permissionScope');
  });

  it('are all constructible', () => {
    // `applyDecorators` composes eagerly, so a malformed decorator throws here
    // rather than at the first request.
    expect(() => AdminOnly()).not.toThrow();
    expect(() => Roles('super_admin')).not.toThrow();
    expect(() => RequiresPermission('permission.config.read')).not.toThrow();
    expect(() =>
      RequiresPermission('permission.team.manage', { scopeParam: 'businessId' }),
    ).not.toThrow();
  });
});
