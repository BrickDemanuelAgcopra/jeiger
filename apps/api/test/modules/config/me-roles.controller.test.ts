/**
 * `GET /me/roles` — the one question no route could answer before P31
 * (`CFG-2`, feature map §38).
 *
 * What matters here is not that it returns a list. It is that:
 *
 *  - **an account holding nothing gets an honest empty answer** rather than a
 *    403, because "you are not staff" is the answer a console needs and an
 *    error is not one;
 *  - **`permissions` is derived from the catalogue**, so the Read-only Auditor
 *    — which `rbac.ts` defines as every non-mutating internal permission — comes
 *    out right without anybody listing it;
 *  - **a stored role the catalogue has dropped is reported and confers
 *    nothing**, which is the explanation for a console that looks emptier than
 *    expected;
 *  - **`impersonatedBy` is carried**, because an impersonated session reaches no
 *    gated route and a client that did not know would draw controls that always
 *    refuse.
 */

import { describe, expect, it } from 'vitest';
import { PERMISSIONS, roleDefinition, type RoleGrant } from '@jeiger/contracts';

import { MeRolesController } from '../../../src/modules/config/rbac/me-roles.controller.js';
import type { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const USER = '11111111-1111-4111-8111-111111111111';
const OPERATOR = '22222222-2222-4222-8222-222222222222';

function controllerWith(grants: readonly RoleGrant[]): MeRolesController {
  const rbac = { grantsOf: async () => grants } as unknown as RbacService;
  return new MeRolesController(rbac);
}

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: USER,
    userType: 'consumer',
    status: 'active',
    emailVerified: true,
    phoneVerified: false,
    sessionId: '33333333-3333-4333-8333-333333333333',
    roles: [],
    impersonatedBy: null,
    ...overrides,
  } as Principal;
}

describe('GET /me/roles', () => {
  it('answers empty for an account that holds nothing', async () => {
    // Not a 403: a consumer asking is the ordinary case, and the console turns
    // this into "you are not staff" rather than into an error page.
    const result = await controllerWith([]).mine(principal());

    expect(result).toEqual({
      userId: USER,
      roles: [],
      permissions: [],
      internal: false,
      impersonatedBy: null,
    });
  });

  it('derives every permission a role grants, from the catalogue', async () => {
    const result = await controllerWith([{ role: 'super_admin', scopeId: null }]).mine(principal());

    expect(result.roles).toEqual(['super_admin']);
    expect(result.internal).toBe(true);
    expect(result.permissions.toSorted()).toEqual(
      [...(roleDefinition('super_admin')?.permissions ?? [])].toSorted(),
    );
  });

  it('gives the Read-only Auditor every non-mutating internal permission and no other', async () => {
    /*
     * The acceptance criterion "Read-only Auditor sees read-only UI" is this
     * assertion plus a console that asks for a permission rather than naming a
     * role. `rbac.ts` derives the role, so a mutating permission added later is
     * already outside the grant — and this test says so rather than trusting it.
     */
    const result = await controllerWith([{ role: 'readonly_auditor', scopeId: null }]).mine(
      principal(),
    );

    const held = new Set(result.permissions);
    const mutatingInternal = PERMISSIONS.filter(
      (entry) => entry.mutating && entry.scopes.includes('internal'),
    );

    expect(held.size).toBeGreaterThan(0);
    for (const permission of mutatingInternal) {
      expect(held.has(permission.key), `${permission.key} must not be granted`).toBe(false);
    }
    // And it does hold the read half — otherwise "no mutations" would be
    // satisfied by granting nothing at all.
    expect(held.has('permission.config.read')).toBe(true);
    expect(held.has('permission.audit.read')).toBe(true);
  });

  it('de-duplicates a role held at more than one scope', async () => {
    const result = await controllerWith([
      { role: 'business.manager', scopeId: '44444444-4444-4444-8444-444444444444' },
      { role: 'business.manager', scopeId: '55555555-5555-4555-8555-555555555555' },
    ]).mine(principal());

    expect(result.roles).toEqual(['business.manager']);
  });

  it('is not internal for a business or group role, however many are held', async () => {
    // The gate is "one of the sixteen internal roles", not "holds any role" —
    // a business owner is not staff.
    const result = await controllerWith([
      { role: 'business.administrator', scopeId: '44444444-4444-4444-8444-444444444444' },
      { role: 'group.organizer', scopeId: '55555555-5555-4555-8555-555555555555' },
    ]).mine(principal());

    expect(result.internal).toBe(false);
  });

  it('reports a role the catalogue no longer knows, and grants nothing for it', async () => {
    const result = await controllerWith([{ role: 'role_that_was_removed', scopeId: null }]).mine(
      principal(),
    );

    expect(result.roles).toEqual(['role_that_was_removed']);
    expect(result.permissions).toEqual([]);
    expect(result.internal).toBe(false);
  });

  it('carries the impersonator, so a console can draw the banner', async () => {
    const result = await controllerWith([{ role: 'super_admin', scopeId: null }]).mine(
      principal({ impersonatedBy: OPERATOR }),
    );

    expect(result.impersonatedBy).toBe(OPERATOR);
  });

  it('answers about the caller, naming them', async () => {
    // `userId` is the account asking, so it is never a privilege — and it is
    // what lets the Audit Logs console offer "only my changes" without a second
    // round trip to find out who is reading it.
    const result = await controllerWith([]).mine(principal());
    expect(result.userId).toBe(USER);
  });

  it('reads the caller and never a parameter', async () => {
    // There is no id in the signature. The route cannot be pointed at somebody
    // else, which is why it needs no permission — `GET /admin/users/:id/roles`
    // is the one that reads another account and is gated at
    // `permission.role.read`.
    expect(MeRolesController.prototype.mine).toHaveLength(1);
  });
});
