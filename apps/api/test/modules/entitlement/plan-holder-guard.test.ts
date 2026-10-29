/**
 * The scoped role check runs before a plan-holder decision (ADR-176, TASK-198b).
 *
 * On most business routes `@RequiresPermission(…, { scopeParam })` sits above
 * `@Requires()`, which makes Nest run `RolesGuard` *after* `RequiresGuard`.
 * Once the pipeline reads the owner's plans, that order would resolve a
 * stranger against the owner's purchases before anybody asked whether they may
 * act for the business. `RequiresGuard` therefore runs the scoped check itself
 * whenever the holder applies, on the decorator order most routes use.
 */

import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { Decision, FeatureKey } from '@jeiger/contracts';

import { RequiresPermission } from '../../../src/modules/config/rbac/roles.guard.js';
import type { EntitlementContext } from '../../../src/modules/entitlement/can/entitlement-context.js';
import { Requires } from '../../../src/modules/entitlement/can/requires.decorator.js';
import { RequiresGuard } from '../../../src/modules/entitlement/can/requires.guard.js';

const SHOP = '0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';
const OWNER = 'owner-1';

/** The order 62 of the 68 business-audience routes use: permission above capability. */
class ReservationsLike {
  @RequiresPermission('permission.reservation.manage', { scopeParam: 'businessId' })
  @Requires('reservations')
  save(): void {}
}

class FakeResolver {
  holderApplies = true;
  readonly decided: EntitlementContext[] = [];

  async usesPlanHolder(): Promise<boolean> {
    return this.holderApplies;
  }

  async decide(context: EntitlementContext, _key: FeatureKey): Promise<{ decision: Decision }> {
    this.decided.push(context);
    return { decision: { allowed: true } };
  }
}

class FakeRbac {
  readonly asked: { userId: string; permission: string; scopeId: string | undefined }[] = [];
  constructor(private readonly allowed: boolean) {}

  async can(userId: string, permission: string, scopeId?: string): Promise<boolean> {
    this.asked.push({ userId, permission, scopeId });
    return this.allowed;
  }
}

function contextFor(request: Record<string, unknown>) {
  return {
    getHandler: () => ReservationsLike.prototype.save,
    getClass: () => ReservationsLike,
    switchToHttp: () => ({ getRequest: () => request }),
  } as never;
}

function requestOf(planHolder?: { userId: string | null }): Record<string, unknown> {
  return {
    user: { id: 'stranger-1', userType: 'consumer', roles: [] },
    params: { businessId: SHOP },
    categoryIds: ['restaurant'],
    ...(planHolder === undefined ? {} : { planHolder }),
  };
}

describe('RequiresGuard — the scoped role check comes first (ADR-176)', () => {
  it('refuses a stranger before the owner’s plans are read', async () => {
    const resolver = new FakeResolver();
    const rbac = new FakeRbac(false);
    const guard = new RequiresGuard(new Reflector(), resolver as never, rbac as never);

    await expect(
      guard.canActivate(contextFor(requestOf({ userId: OWNER }))),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rbac.asked).toEqual([
      { userId: 'stranger-1', permission: 'permission.reservation.manage', scopeId: SHOP },
    ]);
    expect(resolver.decided).toEqual([]);
  });

  it('lets a scoped member through to the owner’s plans', async () => {
    const resolver = new FakeResolver();
    const guard = new RequiresGuard(
      new Reflector(),
      resolver as never,
      new FakeRbac(true) as never,
    );

    expect(await guard.canActivate(contextFor(requestOf({ userId: OWNER })))).toBe(true);
    expect(resolver.decided[0]?.planHolder).toEqual({ userId: OWNER });
  });

  it('leaves the order alone when the holder does not apply (switch off)', async () => {
    const resolver = new FakeResolver();
    resolver.holderApplies = false;
    const rbac = new FakeRbac(false);
    const guard = new RequiresGuard(new Reflector(), resolver as never, rbac as never);

    expect(await guard.canActivate(contextFor(requestOf({ userId: OWNER })))).toBe(true);
    expect(rbac.asked).toEqual([]);
  });

  it('leaves the order alone on a request about no business', async () => {
    const resolver = new FakeResolver();
    const rbac = new FakeRbac(false);
    const guard = new RequiresGuard(new Reflector(), resolver as never, rbac as never);

    expect(await guard.canActivate(contextFor(requestOf()))).toBe(true);
    expect(rbac.asked).toEqual([]);
  });

  it('refuses, rather than skipping the check, when it has no RbacService', async () => {
    const resolver = new FakeResolver();
    const guard = new RequiresGuard(new Reflector(), resolver as never);

    await expect(
      guard.canActivate(contextFor(requestOf({ userId: OWNER }))),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(resolver.decided).toEqual([]);
  });
});
