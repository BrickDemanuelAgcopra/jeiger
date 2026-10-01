/**
 * The permission matrix (`CFG-2`) — the P13 acceptance criterion "matrix unit
 * tests".
 *
 * These assertions are the catalogue's invariants rather than a restatement of
 * it. A test that listed every role's permissions again would fail whenever the
 * matrix changed and prove nothing about whether the change was right; what is
 * worth asserting is the set of properties the design leans on, above all the
 * two that are *derived* — that the Super Admin holds everything and the
 * Read-only Auditor holds nothing that mutates.
 */

import { describe, expect, it } from 'vitest';

import { FEATURE_KEYS, FEATURE_KEY_META, type FeatureKey } from '../src/feature-keys.js';
import {
  BUSINESS_MODULES,
  BUSINESS_ROLE_COUNT,
  INTERNAL_ROLE_COUNT,
  INTERNAL_ROLE_KEYS,
  MUTATING_PERMISSIONS,
  ORGANIZER_ROLE_COUNT,
  PERMISSIONS,
  PERMISSIONS_GATING,
  PermissionKeySchema,
  READ_ONLY_PERMISSIONS,
  ROLES,
  ROLE_SCOPES,
  RoleKeySchema,
  SUPER_ADMIN_ROLE,
  gatedFeatureKeys,
  grantAllows,
  grantsAllow,
  hasInternalRole,
  isBusinessOnlyFeature,
  isPermissionKey,
  isRoleKey,
  moduleOf,
  permissionDefinition,
  permissionsForGrants,
  permissionsForRoles,
  rbacAllows,
  roleDefinition,
  rolesHavePermission,
  rolesInScope,
  type PermissionKey,
  type RoleKey,
  PARENT_ROLE_SCOPES,
  grantsReachingChildren as reachingChildren,
} from '../src/rbac.js';

/** Feature map §38 lists the sixteen internal roles in this order. */
const FEATURE_MAP_38_INTERNAL = [
  'super_admin',
  'business_verification',
  'content_moderator',
  'review_moderator',
  'customer_support',
  'advertising',
  'restaurant',
  'finance_billing',
  'community_manager',
  'ai',
  'analytics',
  'enterprise_account_manager',
  'developer_api',
  'security',
  'trust_safety',
  'readonly_auditor',
];

/** Feature map §38's business ladder, in its order. */
const FEATURE_MAP_38_BUSINESS = [
  'business.owner',
  'business.administrator',
  'business.manager',
  'business.marketing',
  'business.customer_service',
  'business.restaurant_host',
  'business.analyst',
  'business.billing_only',
];

/** Feature map §10's six organizer roles, in its order. */
const FEATURE_MAP_10_ORGANIZER = [
  'group.primary_organizer',
  'group.co_organizer',
  'group.assistant_organizer',
  'group.event_organizer',
  'group.event_host',
  'network.admin',
];

function permissionsOf(role: string): ReadonlySet<PermissionKey> {
  return new Set(roleDefinition(role)?.permissions ?? []);
}

function isSubset(inner: ReadonlySet<string>, outer: ReadonlySet<string>): boolean {
  return [...inner].every((entry) => outer.has(entry));
}

describe('PERMISSIONS', () => {
  it('contains no duplicate keys', () => {
    const keys = PERMISSIONS.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('names every key `permission.<domain>.<verb>`', () => {
    for (const entry of PERMISSIONS) {
      expect(entry.key).toMatch(/^permission\.[a-z_]+\.[a-z_]+$/u);
    }
  });

  it('includes the two keys the P13 prompt writes out verbatim', () => {
    // `permission.group.edit` and `permission.event.cancel` are quoted in the
    // prompt and in feature map §10; a rename here is a rename of the spec.
    expect(isPermissionKey('permission.group.edit')).toBe(true);
    expect(isPermissionKey('permission.event.cancel')).toBe(true);
  });

  it('sources every permission', () => {
    for (const entry of PERMISSIONS) {
      expect(entry.source.length).toBeGreaterThan(0);
      expect(entry.scopes.length).toBeGreaterThan(0);
    }
  });

  it('splits cleanly into read-only and mutating', () => {
    expect(READ_ONLY_PERMISSIONS.length + MUTATING_PERMISSIONS.length).toBe(PERMISSIONS.length);
    for (const key of READ_ONLY_PERMISSIONS) {
      expect(permissionDefinition(key)?.mutating).toBe(false);
    }
  });

  it('refuses an uncatalogued key', () => {
    expect(isPermissionKey('permission.everything.always')).toBe(false);
    expect(permissionDefinition('permission.everything.always')).toBeUndefined();
    expect(PermissionKeySchema.safeParse('permission.group.edit').success).toBe(true);
    expect(PermissionKeySchema.safeParse('nonsense').success).toBe(false);
  });
});

describe('ROLES', () => {
  it('is the sixteen internal roles of feature map §38, in its order', () => {
    expect(rolesInScope('internal').map((entry) => entry.key)).toEqual(FEATURE_MAP_38_INTERNAL);
    expect(INTERNAL_ROLE_KEYS.length).toBe(INTERNAL_ROLE_COUNT);
  });

  it('is the eight business roles of feature map §38, in its ladder order', () => {
    expect(rolesInScope('business').map((entry) => entry.key)).toEqual(FEATURE_MAP_38_BUSINESS);
    expect(rolesInScope('business').length).toBe(BUSINESS_ROLE_COUNT);
  });

  it('is the six organizer roles of feature map §10, five group and one network', () => {
    const organizer = [...rolesInScope('group'), ...rolesInScope('network')];
    expect(organizer.map((entry) => entry.key)).toEqual(FEATURE_MAP_10_ORGANIZER);
    expect(organizer.length).toBe(ORGANIZER_ROLE_COUNT);
  });

  it('has no duplicate keys and every scope is catalogued', () => {
    const keys = ROLES.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of ROLES) expect(ROLE_SCOPES).toContain(entry.scope);
  });

  it('grants only catalogued permissions', () => {
    for (const entry of ROLES) {
      for (const key of entry.permissions) expect(isPermissionKey(key)).toBe(true);
    }
  });

  it('grants no role a permission outside its own scope — the Super Admin excepted', () => {
    // The Super Admin is the deliberate exception and the only one: its grants
    // carry `scope_id NULL`, which the resolver reads as "every scope", so it
    // legitimately holds business and group permissions with no business or
    // group named.
    for (const entry of ROLES) {
      if (entry.key === SUPER_ADMIN_ROLE) continue;
      for (const key of entry.permissions) {
        expect(permissionDefinition(key)?.scopes).toContain(entry.scope);
      }
    }
  });

  it('refuses an uncatalogued role', () => {
    expect(isRoleKey('god_mode')).toBe(false);
    expect(RoleKeySchema.safeParse('god_mode').success).toBe(false);
    expect(RoleKeySchema.safeParse(SUPER_ADMIN_ROLE).success).toBe(true);
  });
});

describe('the two derived roles', () => {
  it('gives the Super Admin every permission', () => {
    // Derived rather than listed, so a permission added by a later prompt is
    // already the Super Admin's and nobody has to remember.
    expect(permissionsOf(SUPER_ADMIN_ROLE).size).toBe(PERMISSIONS.length);
  });

  it('gives the Read-only Auditor nothing that mutates', () => {
    // The P13 acceptance criterion, stated against the catalogue rather than
    // against a route list: a mutating permission cannot be in this grant.
    const auditor = permissionsOf('readonly_auditor');
    for (const key of auditor) expect(permissionDefinition(key)?.mutating).toBe(false);
    for (const key of MUTATING_PERMISSIONS) expect(auditor.has(key)).toBe(false);
  });

  it('gives the Read-only Auditor every internal permission that changes nothing', () => {
    const auditor = permissionsOf('readonly_auditor');
    const expected = PERMISSIONS.filter(
      (entry) => !entry.mutating && entry.scopes.includes('internal'),
    );
    expect(auditor.size).toBe(expected.length);
    for (const entry of expected) expect(auditor.has(entry.key)).toBe(true);
  });

  it('lets the auditor open the console it audits', () => {
    // A read-only role that cannot reach the admin surface audits nothing.
    expect(rolesHavePermission(['readonly_auditor'], 'permission.admin.access')).toBe(true);
    expect(rolesHavePermission(['readonly_auditor'], 'permission.audit.read')).toBe(true);
  });

  it('lets the auditor read the community consoles without being able to decide (q220)', () => {
    /*
     * PRD §12 q220, closed by P55. The admin Groups console was gated entirely
     * on `permission.community.manage`, which mutates — so the Read-only
     * Auditor could not open the console `CS-9` calls an admin visualization,
     * and neither could anybody else who only reads.
     *
     * The fix is the split every other console in this catalogue already has,
     * and these two assertions are what "a new non-mutating catalogue entry,
     * not a widening" means in practice: the read arrives by derivation, the
     * decision does not follow it.
     */
    expect(rolesHavePermission(['readonly_auditor'], 'permission.community.read')).toBe(true);
    expect(rolesHavePermission(['readonly_auditor'], 'permission.community.manage')).toBe(false);

    // And the role whose console it is holds both, explicitly rather than by
    // derivation — a Community Manager who could decide and not read would
    // have a console full of buttons over an empty table.
    expect(rolesHavePermission(['community_manager'], 'permission.community.read')).toBe(true);
    expect(rolesHavePermission(['community_manager'], 'permission.community.manage')).toBe(true);
  });
});

describe('the internal roles', () => {
  it('lets every one of them open the admin console and no consumer role', () => {
    for (const key of INTERNAL_ROLE_KEYS) {
      expect(rolesHavePermission([key], 'permission.admin.access')).toBe(true);
    }
    for (const entry of ROLES) {
      if (entry.scope === 'internal') continue;
      expect(rolesHavePermission([entry.key], 'permission.admin.access')).toBe(false);
    }
  });

  it('keeps banning with Trust & Safety and impersonation with Customer Support', () => {
    expect(rolesHavePermission(['trust_safety'], 'permission.user.ban')).toBe(true);
    expect(rolesHavePermission(['customer_support'], 'permission.user.ban')).toBe(false);

    expect(rolesHavePermission(['customer_support'], 'permission.user.impersonate')).toBe(true);
    expect(rolesHavePermission(['trust_safety'], 'permission.user.impersonate')).toBe(false);
  });

  it('gives only the Super Admin the power to grant roles', () => {
    // Role assignment is the permission that reaches every other permission, so
    // it is the one worth asserting is not spread around.
    const granters = ROLES.filter((entry) =>
      entry.permissions.includes('permission.role.assign'),
    ).map((entry) => entry.key);
    expect(granters).toEqual([SUPER_ADMIN_ROLE]);
  });

  it('recognises an internal role among a mixed set', () => {
    expect(hasInternalRole(['business.owner', 'customer_support'])).toBe(true);
    expect(hasInternalRole(['business.owner', 'group.event_host'])).toBe(false);
    expect(hasInternalRole([])).toBe(false);
    expect(hasInternalRole(['not_a_role'])).toBe(false);
  });
});

describe('the business ladder (feature map §38)', () => {
  it('makes the Owner a superset of every other business role', () => {
    const owner = permissionsOf('business.owner');
    for (const entry of rolesInScope('business')) {
      expect(isSubset(permissionsOf(entry.key), owner)).toBe(true);
    }
  });

  it('nests the first three rungs: Owner ⊇ Administrator ⊇ Manager', () => {
    expect(
      isSubset(permissionsOf('business.manager'), permissionsOf('business.administrator')),
    ).toBe(true);
    expect(isSubset(permissionsOf('business.administrator'), permissionsOf('business.owner'))).toBe(
      true,
    );
  });

  it('keeps billing with the Owner and the Billing Only role', () => {
    // The axis §38 separates by giving "Billing Only" its own rung.
    const holders = rolesInScope('business')
      .filter((entry) => entry.permissions.includes('permission.billing.manage'))
      .map((entry) => entry.key);
    expect(holders.toSorted()).toEqual(['business.billing_only', 'business.owner']);
  });

  it('makes the four specialists subsets of the Manager', () => {
    const manager = permissionsOf('business.manager');
    for (const key of [
      'business.marketing',
      'business.customer_service',
      'business.restaurant_host',
      'business.analyst',
    ]) {
      expect(isSubset(permissionsOf(key), manager)).toBe(true);
    }
  });

  it('gives Billing Only nothing but billing', () => {
    expect([...permissionsOf('business.billing_only')]).toEqual(['permission.billing.manage']);
  });

  it('lets only the Owner and the Administrator change the team', () => {
    const holders = rolesInScope('business')
      .filter((entry) => entry.permissions.includes('permission.team.manage'))
      .map((entry) => entry.key);
    expect(holders.toSorted()).toEqual(['business.administrator', 'business.owner']);
  });
});

describe('the organizer roles (feature map §10)', () => {
  it('makes the Primary Organizer a superset of every other group role', () => {
    const primary = permissionsOf('group.primary_organizer');
    for (const entry of rolesInScope('group')) {
      expect(isSubset(permissionsOf(entry.key), primary)).toBe(true);
    }
  });

  it('keeps closing, transferring and the permanent privacy change with the Primary Organizer', () => {
    for (const key of [
      'permission.group.close',
      'permission.group.transfer',
      'permission.group.privacy',
    ] as const) {
      const holders = rolesInScope('group')
        .filter((entry) => entry.permissions.includes(key))
        .map((entry) => entry.key);
      expect(holders).toEqual(['group.primary_organizer']);
    }
  });

  it('narrows the ladder from Co-Organizer down to Event Host', () => {
    expect(
      isSubset(permissionsOf('group.assistant_organizer'), permissionsOf('group.co_organizer')),
    ).toBe(true);
    expect(
      isSubset(permissionsOf('group.event_organizer'), permissionsOf('group.co_organizer')),
    ).toBe(true);
    expect([...permissionsOf('group.event_host')]).toEqual(['permission.event.host']);
  });

  it('gives only the Network Admin the network permission', () => {
    const holders = ROLES.filter(
      (entry) =>
        entry.key !== SUPER_ADMIN_ROLE && entry.permissions.includes('permission.network.manage'),
    ).map((entry) => entry.key);
    expect(holders).toEqual(['network.admin']);
  });
});

describe('permissionsForRoles', () => {
  it('unions the grants of several roles', () => {
    const held = permissionsForRoles(['business.analyst', 'business.billing_only']);
    expect(held.toSorted()).toEqual(['permission.billing.manage', 'permission.business.analytics']);
  });

  it('deduplicates an overlap', () => {
    const held = permissionsForRoles(['business.owner', 'business.owner', 'business.manager']);
    expect(new Set(held).size).toBe(held.length);
  });

  it('ignores an unknown role rather than throwing', () => {
    // A `user_roles` row naming a role a later release removed must not take an
    // authenticated request down with it.
    expect(permissionsForRoles(['no_such_role'])).toEqual([]);
    expect(permissionsForRoles(['no_such_role', 'business.analyst'])).toEqual([
      'permission.business.analytics',
    ]);
  });

  it('grants nothing to nobody', () => {
    expect(permissionsForRoles([])).toEqual([]);
  });
});

describe('rbacAllows — PDD §6 step 5', () => {
  it('allows every feature key no permission gates', () => {
    // The ordinary case, and the reason the default is allow: a consumer holds
    // no roles at all, so denying by default would refuse everyone everything.
    const ungated = FEATURE_KEYS.filter((key) => !PERMISSIONS_GATING.has(key));
    expect(ungated.length).toBeGreaterThan(0);
    for (const key of ungated) expect(rbacAllows([], key)).toBe(true);
  });

  it('gates only keys whose plan audience is exactly business', () => {
    // The rule stated in the catalogue header, asserted rather than trusted: a
    // consumer- or organizer-reachable key must never be role-gated.
    for (const key of gatedFeatureKeys()) {
      expect(isBusinessOnlyFeature(key)).toBe(true);
      expect(FEATURE_KEY_META[key].audience).toEqual(['business']);
    }
  });

  it('denies a gated key to a role that holds none of its permissions', () => {
    expect(rbacAllows(['business.billing_only'], 'ads.campaigns')).toBe(false);
    expect(rbacAllows(['business.analyst'], 'masonry.featured.buy')).toBe(false);
    expect(rbacAllows([], 'reservations')).toBe(false);
  });

  it('allows a gated key to a role that holds one of its permissions', () => {
    expect(rbacAllows(['business.marketing'], 'ads.campaigns')).toBe(true);
    expect(rbacAllows(['business.marketing'], 'masonry.featured.buy')).toBe(true);
    expect(rbacAllows(['business.restaurant_host'], 'reservations')).toBe(true);
    // P97a · `RST-2`: the floor is front of house, worked by the same host role.
    expect(rbacAllows(['business.restaurant_host'], 'guest_manager')).toBe(true);
    expect(rbacAllows(['business.restaurant_host'], 'menu_vision')).toBe(true);
  });

  it('is OR within a key: any one gating permission is enough', () => {
    const gated = [...PERMISSIONS_GATING.entries()].find(
      ([, permissions]) => permissions.length > 1,
    );
    if (gated === undefined) return;

    const [featureKey, permissions] = gated;
    for (const key of permissions) {
      const holder = ROLES.find(
        (entry) => entry.key !== SUPER_ADMIN_ROLE && entry.permissions.includes(key),
      );
      if (holder !== undefined) expect(rbacAllows([holder.key], featureKey)).toBe(true);
    }
  });

  it('allows the Super Admin everything', () => {
    for (const key of FEATURE_KEYS) expect(rbacAllows([SUPER_ADMIN_ROLE], key)).toBe(true);
  });

  it('builds the gating map from `gates` rather than a second list', () => {
    for (const entry of PERMISSIONS) {
      for (const featureKey of entry.gates) {
        expect(PERMISSIONS_GATING.get(featureKey as FeatureKey)).toContain(entry.key);
      }
    }
  });
});

describe('the role vocabulary the rest of the platform already uses', () => {
  it('keeps `super_admin` as the Super Admin key', () => {
    // `AdminGuard` has compared against this string since P07 and
    // `maintenance.allowed_roles` defaults to it; renaming it silently opens or
    // closes both.
    expect(SUPER_ADMIN_ROLE).toBe('super_admin');
    expect(roleDefinition(SUPER_ADMIN_ROLE)?.scope).toBe('internal');
  });

  it('prefixes every non-internal role with its scope', () => {
    for (const entry of ROLES) {
      if (entry.scope === 'internal') expect(entry.key).not.toContain('.');
      else expect(entry.key.startsWith(`${entry.scope}.`)).toBe(true);
    }
  });
});

describe('scope and per-module access (feature map §38)', () => {
  it('gives every business permission exactly one module, and no other permission any', () => {
    // Feature map §38's "per-module access" is only enforceable if every screen
    // a business role reaches maps to a section somebody can tick.
    for (const entry of PERMISSIONS) {
      if (entry.scopes.includes('business')) {
        expect(entry.module).toBeDefined();
        expect(BUSINESS_MODULES).toContain(entry.module);
      } else {
        expect(entry.module).toBeUndefined();
      }
    }
  });

  it('has a permission behind every catalogued module', () => {
    const covered = new Set(PERMISSIONS.map((entry) => entry.module).filter(Boolean));
    for (const module of BUSINESS_MODULES) expect(covered.has(module)).toBe(true);
    expect(covered.size).toBe(BUSINESS_MODULES.length);
  });

  it('confines a scoped grant to its own scope', () => {
    const grant = { role: 'business.manager', scopeId: 'biz-1' } as const;
    expect(grantAllows(grant, 'permission.business.edit', 'biz-1')).toBe(true);
    expect(grantAllows(grant, 'permission.business.edit', 'biz-2')).toBe(false);
    // The platform-wide question — no scope named — cannot be answered by a
    // grant that names one.
    expect(grantAllows(grant, 'permission.business.edit')).toBe(false);
  });

  it('lets a platform-wide grant answer for every scope', () => {
    // This is the whole of how the Super Admin works: `scope_id NULL`.
    const grant = { role: SUPER_ADMIN_ROLE, scopeId: null } as const;
    expect(grantAllows(grant, 'permission.business.edit', 'biz-1')).toBe(true);
    expect(grantAllows(grant, 'permission.config.edit')).toBe(true);
  });

  it('narrows a grant to its listed modules and no further', () => {
    const grant = {
      role: 'business.manager',
      scopeId: 'biz-1',
      modules: ['inbox'],
    } as const;
    expect(grantAllows(grant, 'permission.inbox.manage', 'biz-1')).toBe(true);
    expect(grantAllows(grant, 'permission.business.edit', 'biz-1')).toBe(false);
  });

  it('treats an empty module list as no narrowing at all', () => {
    const grant = { role: 'business.manager', scopeId: 'biz-1', modules: [] } as const;
    expect(grantAllows(grant, 'permission.business.edit', 'biz-1')).toBe(true);
  });

  it('never lets a module list widen a role', () => {
    // The role grants and the module list only ever takes away.
    const grant = {
      role: 'business.analyst',
      scopeId: 'biz-1',
      modules: [...BUSINESS_MODULES],
    } as const;
    expect(grantAllows(grant, 'permission.billing.manage', 'biz-1')).toBe(false);
    expect(grantAllows(grant, 'permission.business.analytics', 'biz-1')).toBe(true);
  });

  it('ignores a grant naming a role the catalogue no longer has', () => {
    expect(grantAllows({ role: 'retired_role', scopeId: null }, 'permission.config.edit')).toBe(
      false,
    );
  });

  it('unions what several grants confer', () => {
    const held = permissionsForGrants([
      { role: 'business.billing_only', scopeId: 'biz-1' },
      { role: 'business.analyst', scopeId: 'biz-2' },
      { role: 'group.event_host', scopeId: 'grp-1' },
    ]);
    expect(held.toSorted()).toEqual([
      'permission.billing.manage',
      'permission.business.analytics',
      'permission.event.host',
    ]);
  });

  it('answers with any one satisfying grant', () => {
    const grants = [
      { role: 'business.analyst', scopeId: 'biz-1' },
      { role: 'business.owner', scopeId: 'biz-2' },
    ];
    expect(grantsAllow(grants, 'permission.billing.manage', 'biz-2')).toBe(true);
    expect(grantsAllow(grants, 'permission.billing.manage', 'biz-1')).toBe(false);
  });

  it('names the module a permission is reached through', () => {
    expect(moduleOf('permission.inbox.manage')).toBe('inbox');
    expect(moduleOf('permission.config.edit')).toBeUndefined();
    expect(moduleOf('not.a.permission')).toBeUndefined();
  });
});

/** Typed on purpose: a `RoleKey` widened to `string` would lose the catalogue. */
const superAdmin: RoleKey = SUPER_ADMIN_ROLE;
const groupEdit: PermissionKey = 'permission.group.edit';
void superAdmin;
void groupEdit;

describe('grantsReachingChildren (P100a, ADR-135)', () => {
  it('lists only network grants that carry the permission', () => {
    const grants = [
      { role: 'network.admin', scopeId: 'n1' },
      { role: 'group.co_organizer', scopeId: 'g1' },
      { role: 'super_admin', scopeId: null },
      { role: 'no.such.role', scopeId: 'n2' },
    ];
    expect(reachingChildren(grants, 'permission.group.edit')).toEqual([
      { role: 'network.admin', scopeId: 'n1' },
    ]);
    expect(reachingChildren(grants, 'permission.group.transfer')).toEqual([]);
  });

  it('is network and business only: a group role is already the subject it is asked about', () => {
    expect([...PARENT_ROLE_SCOPES]).toEqual(['network', 'business']);
  });

  it('lists business grants, module narrowing applied (P101a, ADR-141)', () => {
    const grants = [
      { role: 'business.manager', scopeId: 'org1' },
      { role: 'business.analyst', scopeId: 'group1' },
      { role: 'business.administrator', scopeId: 'org2', modules: ['menu'] as const },
    ];
    expect(reachingChildren(grants, 'permission.business.edit')).toEqual([
      { role: 'business.manager', scopeId: 'org1' },
    ]);
    expect(reachingChildren(grants, 'permission.menu.manage')).toEqual([
      { role: 'business.manager', scopeId: 'org1' },
      { role: 'business.administrator', scopeId: 'org2', modules: ['menu'] },
    ]);
    expect(reachingChildren(grants, 'permission.billing.manage')).toEqual([]);
  });
});
