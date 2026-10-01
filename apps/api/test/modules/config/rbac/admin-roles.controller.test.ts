/**
 * `AdminRolesController` and `BusinessTeamController` — the two consoles that
 * change *who holds a role* (`CFG-2`, feature map §38).
 *
 * The routes and their Swagger document are covered by `admin-routes.e2e.test.ts`;
 * what cannot be reached through HTTP without a seeded internal role is the
 * mapping each controller does — the catalogue response, and the translation of
 * a domain refusal into the status a console branches on.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PERMISSIONS, ROLES, SUPER_ADMIN_ROLE } from '@jeiger/contracts';

import { AdminRolesController } from '../../../../src/modules/config/rbac/admin-roles.controller.js';
import type { RbacService } from '../../../../src/modules/config/rbac/rbac.service.js';
import { RoleGrantRejectedError } from '../../../../src/modules/config/rbac/rbac.types.js';
import { BusinessTeamController } from '../../../../src/modules/business/business-team.controller.js';
import type { Principal } from '../../../../src/modules/identity/identity.types.js';

const PRINCIPAL: Principal = {
  id: 'ad000000-0000-4000-8000-00000000000a',
  userType: 'consumer',
  status: 'active',
  emailVerified: true,
  phoneVerified: true,
  sessionId: '5e551000-0000-4000-8000-00000000000a',
  roles: [SUPER_ADMIN_ROLE],
  impersonatedBy: null,
};

const BUSINESS = 'b0000000-0000-4000-8000-00000000000d';

function rbacWith(overrides: Partial<Record<keyof RbacService, unknown>> = {}) {
  return {
    storedRoles: vi.fn(async () => ROLES.map((role) => ({ key: role.key }))),
    assignmentsFor: vi.fn(async () => []),
    assignmentsAt: vi.fn(async () => []),
    grant: vi.fn(async () => ({ id: 'new' })),
    revoke: vi.fn(async () => ({ id: 'gone' })),
    ...overrides,
  } as unknown as RbacService;
}

describe('GET /admin/roles', () => {
  it('returns the whole matrix in one response', async () => {
    // §38 asks for a "RBAC permission matrix"; an admin console renders it in
    // one screen, so it is one request.
    const controller = new AdminRolesController(rbacWith());
    const response = await controller.catalogue();

    expect(response.roles).toHaveLength(ROLES.length);
    expect(response.permissions).toHaveLength(PERMISSIONS.length);
  });

  it('marks a role that is catalogued but not yet in the database', async () => {
    // A migration that has not run is visible rather than silent.
    const controller = new AdminRolesController(
      rbacWith({ storedRoles: vi.fn(async () => [{ key: SUPER_ADMIN_ROLE }]) }),
    );
    const response = await controller.catalogue();

    expect(response.roles.find((role) => role.key === SUPER_ADMIN_ROLE)?.seeded).toBe(true);
    expect(response.roles.find((role) => role.key === 'trust_safety')?.seeded).toBe(false);
  });

  it('carries the module a business permission is reached through, and omits it elsewhere', async () => {
    const controller = new AdminRolesController(rbacWith());
    const { permissions } = await controller.catalogue();

    expect(permissions.find((entry) => entry.key === 'permission.inbox.manage')?.module).toBe(
      'inbox',
    );
    expect(permissions.find((entry) => entry.key === 'permission.config.edit')).not.toHaveProperty(
      'module',
    );
  });
});

describe('granting and revoking', () => {
  it('passes the acting administrator through as the actor', async () => {
    const rbac = rbacWith();
    const controller = new AdminRolesController(rbac);

    await controller.grant(PRINCIPAL, { userId: 'u1' }, { role: 'trust_safety' } as never);
    expect(rbac.grant).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', role: 'trust_safety' }),
      PRINCIPAL.id,
    );
  });

  it('maps a duplicate grant to 409 and a missing one to 404', async () => {
    const conflicting = new AdminRolesController(
      rbacWith({
        grant: vi.fn(() =>
          Promise.reject(new RoleGrantRejectedError('already_granted', 'already')),
        ),
      }),
    );
    await expect(
      conflicting.grant(PRINCIPAL, { userId: 'u1' }, { role: 'trust_safety' } as never),
    ).rejects.toBeInstanceOf(ConflictException);

    const missing = new AdminRolesController(
      rbacWith({
        revoke: vi.fn(() => Promise.reject(new RoleGrantRejectedError('not_found', 'gone'))),
      }),
    );
    await expect(
      missing.revoke(PRINCIPAL, { userId: 'u1', assignmentId: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('maps every other refusal to 400 with its reason intact', async () => {
    // The caller is a member of staff on a console that already lists the
    // roles, so hiding the reason would produce a screen that can only say
    // "something went wrong".
    const controller = new AdminRolesController(
      rbacWith({
        grant: vi.fn(() =>
          Promise.reject(
            new RoleGrantRejectedError('scope_required', 'A business role must name a business.'),
          ),
        ),
      }),
    );

    await expect(
      controller.grant(PRINCIPAL, { userId: 'u1' }, { role: 'business.owner' } as never),
    ).rejects.toMatchObject({
      status: 400,
      message: 'A business role must name a business.',
    });
  });

  it('lets an error it does not own become a 500', async () => {
    const failure = new Error('the database is on fire');
    const controller = new AdminRolesController(
      rbacWith({ grant: vi.fn(() => Promise.reject(failure)) }),
    );

    await expect(
      controller.grant(PRINCIPAL, { userId: 'u1' }, { role: 'trust_safety' } as never),
    ).rejects.toBe(failure);
  });
});

describe('the business team console', () => {
  // P101a: the team routes answer only for a real listing (an organization's
  // team is its own route), so every case here names one.
  const listings = { findById: vi.fn(async () => ({ id: BUSINESS })) } as never;

  it('grants at the business named in the path, never one from the body', async () => {
    const rbac = rbacWith();
    const controller = new BusinessTeamController(rbac, listings);

    await controller.invite(PRINCIPAL, { businessId: BUSINESS }, {
      userId: 'u1',
      role: 'business.manager',
      modules: ['inbox'],
    } as never);

    expect(rbac.grant).toHaveBeenCalledWith(
      expect.objectContaining({ scopeId: BUSINESS, modules: ['inbox'] }),
      PRINCIPAL.id,
    );
  });

  it('refuses a role that is not a business role', async () => {
    // "That is not a business role" is a different mistake from "that role
    // needs a subject", and saying so is the difference between a usable
    // console and a puzzle.
    const controller = new BusinessTeamController(rbacWith(), listings);

    await expect(
      controller.invite(PRINCIPAL, { businessId: BUSINESS }, {
        userId: 'u1',
        role: 'trust_safety',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('passes the business id to the revoke as a guard, not as a lookup key', async () => {
    // Without it, one business's manager could remove another's team member by
    // guessing a uuid.
    const rbac = rbacWith();
    const controller = new BusinessTeamController(rbac, listings);

    await controller.remove(PRINCIPAL, { businessId: BUSINESS, assignmentId: 'x' });
    expect(rbac.revoke).toHaveBeenCalledWith('x', PRINCIPAL.id, BUSINESS);
  });

  it('lists only the grants on this business', async () => {
    const rbac = rbacWith();
    const controller = new BusinessTeamController(rbac, listings);

    await controller.list({ businessId: BUSINESS });
    expect(rbac.assignmentsAt).toHaveBeenCalledWith(BUSINESS);
  });
});
