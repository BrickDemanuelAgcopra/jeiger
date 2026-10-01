/**
 * TASK-101a — **user/location permissions** (P101a · `ADS-3`; ADR-141 §1).
 *
 * The real `RbacService` (grants from the RBAC suite's fake repository) with
 * the real `RbacScopeParentRegistry`, fed by `OrganizationScopeParents` over an
 * in-memory organization store. §38's business ladder granted at an
 * organization reaches its active locations; granted at a location group it
 * reaches that group's locations; module narrowing still narrows; and a
 * suspension, a removal or a group edit takes the reach away with no grant
 * touched. Every listing route asks `can(user, permission, businessId)`, so
 * this is the whole of what changes for them.
 */

import { describe, expect, it } from 'vitest';

import { OrganizationScopeParents } from '../../../src/modules/business/organizations/organization-contributors.js';
import { RbacScopeParentRegistry } from '../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import {
  FakeKeyValue,
  fakeUserRoleRepository,
  grantRow,
  type FakeGrantRow,
} from '../config/rbac/support/fakes.js';
import { FakeOrganizationStore, organizationRow } from './support/organization-fakes.js';

const ORG = '0a0a0a0a-1111-4000-8000-000000000001';
const OTHER_ORG = '0a0a0a0a-1111-4000-8000-000000000002';
const GROUP_EAST = '0d0d0d0d-1111-4000-8000-000000000001';

const SHOP_A = 'b0b0b0b0-1111-4000-8000-00000000000a';
const SHOP_B = 'b0b0b0b0-1111-4000-8000-00000000000b';
const SHOP_C = 'b0b0b0b0-1111-4000-8000-00000000000c';
const SHOP_OTHER = 'b0b0b0b0-1111-4000-8000-00000000000d';

const OWNER = 'aaaaaaaa-2222-4000-8000-000000000001';
const REGIONAL = 'aaaaaaaa-2222-4000-8000-000000000002';
const MENU_ONLY = 'aaaaaaaa-2222-4000-8000-000000000003';
const SHOP_A_OWNER = 'aaaaaaaa-2222-4000-8000-000000000004';
const OTHER_OWNER = 'aaaaaaaa-2222-4000-8000-000000000005';

function build() {
  const grants: FakeGrantRow[] = [
    grantRow({
      id: 'g-1',
      user_id: OWNER,
      role: 'business.owner',
      scope: 'business',
      scope_id: ORG,
    }),
    grantRow({
      id: 'g-2',
      user_id: REGIONAL,
      role: 'business.manager',
      scope: 'business',
      scope_id: GROUP_EAST,
    }),
    grantRow({
      id: 'g-3',
      user_id: MENU_ONLY,
      role: 'business.administrator',
      scope: 'business',
      scope_id: ORG,
      modules: ['menu'],
    }),
    grantRow({
      id: 'g-4',
      user_id: SHOP_A_OWNER,
      role: 'business.owner',
      scope: 'business',
      scope_id: SHOP_A,
    }),
    grantRow({
      id: 'g-5',
      user_id: OTHER_OWNER,
      role: 'business.owner',
      scope: 'business',
      scope_id: OTHER_ORG,
    }),
  ];
  const { repository } = fakeUserRoleRepository(grants);
  const parents = new RbacScopeParentRegistry();
  const rbac = new RbacService(
    repository as never,
    {} as never,
    {} as never,
    new FakeKeyValue(),
    {} as never,
    parents,
  );

  const store = new FakeOrganizationStore();
  store.seedOrganization(organizationRow({ id: ORG }));
  store.seedOrganization(organizationRow({ id: OTHER_ORG }));
  const locationA = store.seedLocation(ORG, SHOP_A, 'NYC-01');
  const locationB = store.seedLocation(ORG, SHOP_B, 'NYC-02');
  store.seedLocation(OTHER_ORG, SHOP_OTHER);
  store.seedGroup(ORG, [SHOP_A], GROUP_EAST);
  new OrganizationScopeParents(parents, store as never).onModuleInit();

  return { rbac, store, parents, locationA, locationB };
}

describe('organization reach (TASK-101a)', () => {
  it('an Owner at the organization holds the whole ladder at every active location, and nowhere else', async () => {
    const { rbac } = build();
    const verbs = [
      'permission.business.edit',
      'permission.team.manage',
      'permission.billing.manage',
    ] as const;
    const answers = await Promise.all(
      [SHOP_A, SHOP_B].flatMap((shop) => verbs.map(async (verb) => rbac.can(OWNER, verb, shop))),
    );
    expect(answers).toEqual([true, true, true, true, true, true]);
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_C)).toBe(false);
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_OTHER)).toBe(false);
    // The platform-wide question never goes through a parent.
    expect(await rbac.can(OWNER, 'permission.business.edit')).toBe(false);
  });

  it('a grant at a location group reaches that group’s locations, with that role’s verbs', async () => {
    const { rbac } = build();
    expect(await rbac.can(REGIONAL, 'permission.business.edit', SHOP_A)).toBe(true);
    expect(await rbac.can(REGIONAL, 'permission.business.edit', SHOP_B)).toBe(false);
    // A Manager cannot change a team, here or anywhere.
    expect(await rbac.can(REGIONAL, 'permission.team.manage', SHOP_A)).toBe(false);
  });

  it('module narrowing narrows at a location as it does on one listing’s team', async () => {
    const { rbac } = build();
    expect(await rbac.can(MENU_ONLY, 'permission.menu.manage', SHOP_B)).toBe(true);
    expect(await rbac.can(MENU_ONLY, 'permission.business.edit', SHOP_B)).toBe(false);
  });

  it('a listing’s own team gains nothing at its sister locations', async () => {
    const { rbac } = build();
    expect(await rbac.can(SHOP_A_OWNER, 'permission.business.edit', SHOP_A)).toBe(true);
    expect(await rbac.can(SHOP_A_OWNER, 'permission.business.edit', SHOP_B)).toBe(false);
    expect(await rbac.can(OTHER_OWNER, 'permission.business.edit', SHOP_A)).toBe(false);
  });

  it('suspending the organization removes every reach at once, and reinstating restores it', async () => {
    const { rbac, store } = build();
    await store.update(ORG, { status: 'suspended' });
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_A)).toBe(false);
    expect(await rbac.can(REGIONAL, 'permission.business.edit', SHOP_A)).toBe(false);
    // The listing's own team is untouched by its organization's suspension.
    expect(await rbac.can(SHOP_A_OWNER, 'permission.business.edit', SHOP_A)).toBe(true);
    await store.update(ORG, { status: 'active' });
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_A)).toBe(true);
  });

  it('a location that leaves takes the organization’s and its groups’ reach with it', async () => {
    const { rbac, store, locationA } = build();
    await store.endLocation(locationA.id, 'left');
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_A)).toBe(false);
    expect(await rbac.can(REGIONAL, 'permission.business.edit', SHOP_A)).toBe(false);
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_B)).toBe(true);
  });

  it('taking a location out of a group ends that group’s reach, not the organization’s', async () => {
    const { rbac, store } = build();
    await store.replaceGroupMembers(GROUP_EAST, [SHOP_B]);
    expect(await rbac.can(REGIONAL, 'permission.business.edit', SHOP_A)).toBe(false);
    expect(await rbac.can(REGIONAL, 'permission.business.edit', SHOP_B)).toBe(true);
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_A)).toBe(true);
  });

  it('a lookup that fails answers no', async () => {
    const { rbac, store } = build();
    store.reachingParentsOf = async () => {
      throw new Error('database down');
    };
    expect(await rbac.can(OWNER, 'permission.business.edit', SHOP_A)).toBe(false);
  });

  it('registers one contributor named organization', () => {
    const { parents } = build();
    expect(parents.registeredNames()).toEqual(['organization']);
  });
});
