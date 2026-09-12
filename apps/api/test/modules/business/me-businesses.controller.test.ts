/**
 * `GET /me/businesses` — the location switcher's source (`CFG-2`, `TASK-033`).
 *
 * What matters here is not that it returns listings. It is that:
 *
 *  - **`permissions` is resolved per listing**, which is the whole reason this
 *    route exists — `GET /me/roles` flattens scope on purpose, and a dashboard
 *    scoped to one business cannot use a flattened answer;
 *  - **an internal role confers nothing**, because `scope_id NULL` means "every
 *    scope" and reading it as "every business" would hand a Super Admin the
 *    whole platform as their own dashboard;
 *  - **the owner column and the grants are unioned**, because an ownership
 *    transfer moves one before the other;
 *  - **a grant whose listing is gone is dropped**, rather than becoming a
 *    switcher entry that opens on a 404;
 *  - **an account holding nothing gets an honest empty list**, which is what
 *    the onboarding screen turns into "add or claim a business".
 */

import { describe, expect, it } from 'vitest';
import { SUPER_ADMIN_ROLE, type RoleGrant } from '@jeiger/contracts';

import { MeBusinessesController } from '../../../src/modules/business/me-businesses.controller.js';
import type { BusinessStore } from '../../../src/modules/business/business.store.js';
import type { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import type { BusinessRow } from '../../../src/modules/business/entities/business.entity.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { BUSINESS, OTHER_BUSINESS, OWNER, businessRow } from './support/fakes.js';

const STRANGER = '99999999-9999-4999-8999-999999999999';

function controllerWith(options: {
  readonly grants?: readonly RoleGrant[];
  readonly rows?: readonly BusinessRow[];
  readonly owned?: readonly BusinessRow[];
}): MeBusinessesController {
  const rows = options.rows ?? [];
  const rbac = { grantsOf: async () => options.grants ?? [] } as unknown as RbacService;
  const store = {
    businessesOwnedBy: async () => options.owned ?? [],
    findManyWithPins: async (ids: readonly string[]) =>
      new Map(
        rows
          .filter((row) => ids.includes(row.id))
          .map((row) => [row.id, { row, coordinates: null }]),
      ),
  } as unknown as BusinessStore;

  return new MeBusinessesController(rbac, store);
}

function principal(id = OWNER): Principal {
  return {
    id,
    userType: 'business',
    status: 'active',
    emailVerified: true,
    phoneVerified: false,
    sessionId: '33333333-3333-4333-8333-333333333333',
    roles: [],
    impersonatedBy: null,
  } as Principal;
}

describe('GET /me/businesses', () => {
  it('answers an empty list for an account that works nowhere', async () => {
    const controller = controllerWith({});
    await expect(controller.mine(principal())).resolves.toEqual({ items: [] });
  });

  it('resolves permissions **at the listing**, which is why this route exists', async () => {
    const controller = controllerWith({
      grants: [
        { role: 'business.manager', scopeId: BUSINESS },
        { role: 'business.billing_only', scopeId: OTHER_BUSINESS },
      ],
      rows: [
        businessRow({ id: BUSINESS, name: 'Alpha' }),
        businessRow({ id: OTHER_BUSINESS, name: 'Beta' }),
      ],
    });

    const { items } = await controller.mine(principal());
    const alpha = items.find((item) => item.id === BUSINESS);
    const beta = items.find((item) => item.id === OTHER_BUSINESS);

    // The Manager may edit the listing here and nothing at the other one.
    expect(alpha?.permissions).toContain('permission.business.edit');
    expect(beta?.permissions).not.toContain('permission.business.edit');

    // And the Billing Only member is the mirror image — the acceptance
    // criterion the dashboard's own spec asserts in a browser.
    expect(beta?.permissions).toEqual(['permission.billing.manage']);
  });

  it('applies a grant’s per-module narrowing, because permissionsForGrants does', async () => {
    const controller = controllerWith({
      grants: [{ role: 'business.manager', scopeId: BUSINESS, modules: ['billing'] }],
      rows: [businessRow({ id: BUSINESS })],
    });

    const { items } = await controller.mine(principal());
    // A Manager holds no billing permission, and narrowing to the billing
    // module leaves them with nothing rather than with something else.
    expect(items[0]?.permissions).toEqual([]);
  });

  it('ignores an internal role — `scope_id NULL` is not “every business”', async () => {
    const controller = controllerWith({
      grants: [{ role: SUPER_ADMIN_ROLE, scopeId: null }],
      rows: [businessRow({ id: BUSINESS })],
    });

    await expect(controller.mine(principal(STRANGER))).resolves.toEqual({ items: [] });
  });

  it('includes a listing owned by the caller even with no grant on it', async () => {
    const owned = businessRow({ id: BUSINESS, ownerUserId: OWNER });
    const controller = controllerWith({ rows: [owned], owned: [owned] });

    const { items } = await controller.mine(principal());
    expect(items).toHaveLength(1);
    expect(items[0]?.isOwner).toBe(true);
    // No grant, so nothing is conferred — the listing is visible and the
    // controls on it are still decided by the API on every call.
    expect(items[0]?.permissions).toEqual([]);
  });

  it('separates holding `business.owner` from being the owner of record', async () => {
    const controller = controllerWith({
      grants: [{ role: 'business.owner', scopeId: BUSINESS }],
      rows: [businessRow({ id: BUSINESS, ownerUserId: STRANGER })],
    });

    const { items } = await controller.mine(principal());
    expect(items[0]?.roles).toEqual(['business.owner']);
    // Mid-transfer: the column has moved and the grant has not been revoked.
    expect(items[0]?.isOwner).toBe(false);
  });

  it('drops a grant whose listing no longer exists', async () => {
    const controller = controllerWith({
      grants: [
        { role: 'business.manager', scopeId: BUSINESS },
        { role: 'business.manager', scopeId: OTHER_BUSINESS },
      ],
      rows: [businessRow({ id: BUSINESS })],
    });

    const { items } = await controller.mine(principal());
    expect(items.map((item) => item.id)).toEqual([BUSINESS]);
  });

  it('carries enough address to tell two branches apart, and no street line', async () => {
    const controller = controllerWith({
      grants: [{ role: 'business.manager', scopeId: BUSINESS }],
      rows: [
        businessRow({
          id: BUSINESS,
          address: {
            line1: '1 Example Street',
            locality: 'Shoreditch',
            region: 'London',
            country: 'GB',
          },
        }),
      ],
    });

    const { items } = await controller.mine(principal());
    expect(items[0]).toMatchObject({ locality: 'Shoreditch', region: 'London', country: 'GB' });
    expect(JSON.stringify(items[0])).not.toContain('Example Street');
  });

  it('sorts by name, so a chain reads the way a switcher is read', async () => {
    const controller = controllerWith({
      grants: [
        { role: 'business.manager', scopeId: BUSINESS },
        { role: 'business.manager', scopeId: OTHER_BUSINESS },
      ],
      rows: [
        businessRow({ id: BUSINESS, name: 'Zed Cafe' }),
        businessRow({ id: OTHER_BUSINESS, name: 'Alpha Cafe' }),
      ],
    });

    const { items } = await controller.mine(principal());
    expect(items.map((item) => item.name)).toEqual(['Alpha Cafe', 'Zed Cafe']);
  });
});
