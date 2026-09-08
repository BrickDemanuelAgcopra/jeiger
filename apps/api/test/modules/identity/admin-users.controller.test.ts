/**
 * `AdminUsersController` — the part of `AUTH-7` a decorator cannot express.
 *
 * The routes, their Swagger document and their closure to an unauthenticated
 * caller are covered by `admin-routes.e2e.test.ts`; the services are covered by
 * `admin-users.test.ts`. What is left, and what is worth a file of its own, is
 * the check the route decorator *cannot* make: which permission a status change
 * needs depends on the verb in the body, and feature map §38 gives banning to
 * Trust & Safety and not to Customer Support.
 */

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { permissionsForRoles, type PermissionKey } from '@jeiger/contracts';

import type { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import { AdminUsersController } from '../../../src/modules/identity/admin/admin-users.controller.js';
import type { AdminUsersService } from '../../../src/modules/identity/admin/admin-users.service.js';
import type { ImpersonationService } from '../../../src/modules/identity/admin/impersonation.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const SUBJECT = '5b000000-0000-4000-8000-00000000000b';
const REASON = 'ticket 4471: repeated harassment reports';

function principalWith(roles: readonly string[]): Principal {
  return {
    id: 'ad000000-0000-4000-8000-00000000000a',
    userType: 'consumer',
    status: 'active',
    emailVerified: true,
    phoneVerified: true,
    sessionId: '5e551000-0000-4000-8000-00000000000a',
    roles,
    impersonatedBy: null,
  };
}

/**
 * A controller whose RBAC engine answers from the **real** catalogue for the
 * roles given, so "Customer Support may not ban" is asserted against feature
 * map §38's matrix rather than against a stub that repeats the assertion.
 */
function controllerFor(roles: readonly string[]) {
  const held = new Set<string>(permissionsForRoles(roles));
  const changeStatus = vi.fn(async () => ({ id: SUBJECT }));
  const start = vi.fn(async () => ({ sessionId: 's' }));

  const controller = new AdminUsersController(
    {
      changeStatus,
      findById: vi.fn(async () => null),
      findByIdentifier: vi.fn(async () => null),
      summarise: vi.fn(async () => ({ id: SUBJECT })),
    } as unknown as AdminUsersService,
    { start } as unknown as ImpersonationService,
    {
      can: vi.fn(async (_userId: string, permission: PermissionKey) => held.has(permission)),
    } as unknown as RbacService,
  );

  return { controller, changeStatus, start, principal: principalWith(roles) };
}

describe('the permission a status change actually needs', () => {
  it('lets Customer Support suspend and lift a suspension', async () => {
    // A role that can suspend and cannot undo it turns every mistaken
    // suspension into a Trust & Safety ticket.
    const { controller, changeStatus, principal } = controllerFor(['customer_support']);

    await Promise.all(
      (['suspend', 'reinstate'] as const).map((action) =>
        controller.changeStatus(principal, { id: SUBJECT }, { action, reason: REASON }),
      ),
    );
    expect(changeStatus).toHaveBeenCalledTimes(2);
  });

  it('refuses Customer Support a ban and an unban', async () => {
    // Feature map §38 gives banning to Trust & Safety. The route's own
    // decorator names only the coarse permission, which Customer Support holds.
    const { controller, changeStatus, principal } = controllerFor(['customer_support']);

    await expect(
      controller.changeStatus(principal, { id: SUBJECT }, { action: 'ban', reason: REASON }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.changeStatus(principal, { id: SUBJECT }, { action: 'unban', reason: REASON }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it('lets Trust & Safety perform all four', async () => {
    const { controller, changeStatus, principal } = controllerFor(['trust_safety']);

    const actions = ['suspend', 'ban', 'unban', 'reinstate'] as const;
    await Promise.all(
      actions.map((action) =>
        controller.changeStatus(principal, { id: SUBJECT }, { action, reason: REASON }),
      ),
    );
    expect(changeStatus).toHaveBeenCalledTimes(actions.length);
  });

  it('refuses an operator holding nothing', async () => {
    const { controller, principal } = controllerFor([]);
    await expect(
      controller.changeStatus(principal, { id: SUBJECT }, { action: 'suspend', reason: REASON }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('search', () => {
  it('demands exactly one of id and identifier', async () => {
    const { controller, principal } = controllerFor(['customer_support']);
    void principal;

    await expect(controller.search({})).rejects.toThrow(/exactly one/u);
    await expect(
      controller.search({ id: SUBJECT, identifier: 'someone@example.com' }),
    ).rejects.toThrow(/exactly one/u);
  });

  it('answers the same 404 for no such account and for an address nobody holds', async () => {
    // The two are the same fact, and the route is already behind
    // `permission.user.read`.
    const { controller } = controllerFor(['customer_support']);

    await expect(controller.search({ id: SUBJECT })).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.search({ identifier: 'someone@example.com' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(controller.findOne({ id: SUBJECT })).rejects.toBeInstanceOf(NotFoundException);
  });
});
