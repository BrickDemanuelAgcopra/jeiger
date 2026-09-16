/**
 * P42's fourth acceptance criterion — **the role permission matrix is
 * enforced** (`GRP-3`, feature map §10's Roles row).
 *
 * Two halves, and they are different claims.
 *
 * ## 1. The matrix itself, walked exhaustively
 *
 * §10 names six roles and describes what each may do. The catalogue is where
 * the cells live, so this walks the whole product of *group role* × *group
 * permission* and asserts each cell — not the half-dozen a reader would think
 * to write down. The table below is written independently of `rbac.ts` rather
 * than derived from it, so the test is a second statement of §10 rather than a
 * restatement of the code.
 *
 * The one cell worth reading twice is **`permission.group.roles`**, which P42
 * added: only the Primary Organizer holds it. A Co-Organizer who could assign
 * roles could assign themselves a stronger one, which is the escalation an
 * "assign" verb invites and the reason the key was granted through
 * `groupPermissions`' derived list rather than added to anybody's explicit one.
 *
 * ## 2. The routes ask for the right cell
 *
 * A perfect matrix enforces nothing if a route names the wrong key. The second
 * half sweeps the four group controllers' metadata and asserts what each route
 * gates on — that the privacy route is `permission.group.privacy` and not
 * `permission.group.edit`, that every scoped route names `groupId` and not a
 * platform-wide check, and that the organizer routes are `permission.group.roles`.
 */

import { describe, expect, it } from 'vitest';
import {
  ASSIGNABLE_GROUP_ROLES,
  PRIMARY_ORGANIZER_ROLE,
  permissionsForRoles,
  roleDefinition,
  type PermissionKey,
} from '@jeiger/contracts';

import {
  PERMISSION_SCOPE_KEY,
  PERMISSIONS_KEY,
} from '../../../src/modules/config/rbac/roles.guard.js';
import { AdminGroupsController } from '../../../src/modules/group/admin-groups.controller.js';
import { GroupListingController } from '../../../src/modules/group/group-listing.controller.js';
import { GroupMembersController } from '../../../src/modules/group/group-members.controller.js';
import { GroupOrganizersController } from '../../../src/modules/group/group-organizers.controller.js';
import { GroupsController } from '../../../src/modules/group/groups.controller.js';

/**
 * Feature map §10's ladder, written out from the document.
 *
 * `Y` where §10's description of the role covers the verb, blank where it does
 * not. Read the rows against §10's Roles row and its role descriptions.
 */
const MATRIX: Readonly<Record<string, readonly PermissionKey[]>> = {
  'group.primary_organizer': [
    'permission.group.edit',
    'permission.group.close',
    'permission.group.transfer',
    'permission.group.privacy',
    'permission.group.roles',
    'permission.membership.manage',
    'permission.discussion.moderate',
    'permission.group.analytics',
    'permission.event.create',
    'permission.event.edit',
    'permission.event.cancel',
    'permission.event.host',
  ],
  // "Cannot close it, hand it on, or make its privacy change" — and, from P42,
  // cannot assign roles either.
  'group.co_organizer': [
    'permission.group.edit',
    'permission.membership.manage',
    'permission.discussion.moderate',
    'permission.group.analytics',
    'permission.event.create',
    'permission.event.edit',
    'permission.event.cancel',
    'permission.event.host',
  ],
  // "Helps run members and events; cannot edit the group or cancel an event."
  'group.assistant_organizer': [
    'permission.membership.manage',
    'permission.discussion.moderate',
    'permission.group.analytics',
    'permission.event.create',
    'permission.event.edit',
    'permission.event.host',
  ],
  // "Owns events and nothing else about the group."
  'group.event_organizer': [
    'permission.event.create',
    'permission.event.edit',
    'permission.event.cancel',
    'permission.event.host',
  ],
  // "Runs the day."
  'group.event_host': ['permission.event.host'],
};

/** Every permission any group role might hold — the columns of the matrix. */
const COLUMNS: readonly PermissionKey[] = [
  ...new Set(Object.values(MATRIX).flat()),
] as PermissionKey[];

describe('the group role matrix (GRP-3)', () => {
  it('grants exactly the documented cell, over the whole product', () => {
    for (const [role, granted] of Object.entries(MATRIX)) {
      const held = new Set(permissionsForRoles([role]));

      for (const permission of COLUMNS) {
        expect({ role, permission, held: held.has(permission) }).toEqual({
          role,
          permission,
          held: granted.includes(permission),
        });
      }
    }
  });

  it('gives only the Primary Organizer the power to assign roles', () => {
    // P42's added cell. A Co-Organizer who could assign roles could assign
    // themselves a stronger one.
    const holders = Object.keys(MATRIX).filter((role) =>
      permissionsForRoles([role]).includes('permission.group.roles'),
    );
    expect(holders).toEqual([PRIMARY_ORGANIZER_ROLE]);
  });

  it('scopes every group role to a group, so a grant must name one', () => {
    for (const role of Object.keys(MATRIX)) {
      expect(roleDefinition(role)?.scope, role).toBe('group');
    }
  });

  it('offers no route to a second Primary Organizer', () => {
    // There is exactly one, and moving it is `permission.group.transfer`.
    expect(ASSIGNABLE_GROUP_ROLES).not.toContain(PRIMARY_ORGANIZER_ROLE);
    expect([...ASSIGNABLE_GROUP_ROLES].toSorted()).toEqual([
      'group.assistant_organizer',
      'group.co_organizer',
      'group.event_host',
      'group.event_organizer',
    ]);
  });
});

/** The permission and scope parameter a handler declares, from its metadata. */
function gateOf(
  controller: new (...args: never[]) => object,
  handler: string,
): { permissions: string[]; scopeParam: string | undefined } {
  const method = (controller.prototype as Record<string, unknown>)[handler];
  return {
    permissions: (Reflect.getMetadata(PERMISSIONS_KEY, method as object) as string[]) ?? [],
    scopeParam: Reflect.getMetadata(PERMISSION_SCOPE_KEY, method as object) as string | undefined,
  };
}

describe('the routes ask for the right cell', () => {
  it.each([
    ['update', 'permission.group.edit'],
    ['setTopics', 'permission.group.edit'],
    // Its own permission, not `edit`: the change to private is permanent, and a
    // permanent change should not ride on the key that renames the group.
    ['setPrivacy', 'permission.group.privacy'],
    ['close', 'permission.group.close'],
    ['restore', 'permission.group.close'],
    ['remove', 'permission.group.close'],
    ['transfer', 'permission.group.transfer'],
    // Non-mutating, so an Assistant Organizer can find out who removed somebody.
    ['activityLog', 'permission.group.analytics'],
  ])('gates GroupListingController.%s on %s at the group', (handler, permission) => {
    expect(gateOf(GroupListingController, handler)).toEqual({
      permissions: [permission],
      scopeParam: 'groupId',
    });
  });

  it.each([
    ['setQuestions', 'permission.group.edit'],
    ['decide', 'permission.membership.manage'],
    ['setStatus', 'permission.membership.manage'],
    ['setTitle', 'permission.membership.manage'],
  ])('gates GroupMembersController.%s on %s at the group', (handler, permission) => {
    expect(gateOf(GroupMembersController, handler)).toEqual({
      permissions: [permission],
      scopeParam: 'groupId',
    });
  });

  it.each(['list', 'grant', 'revoke'])(
    'gates GroupOrganizersController.%s on permission.group.roles at the group',
    (handler) => {
      expect(gateOf(GroupOrganizersController, handler)).toEqual({
        permissions: ['permission.group.roles'],
        scopeParam: 'groupId',
      });
    },
  );

  it('leaves joining and leaving to any authenticated account', () => {
    // Feature map §29 sells no tier of "may belong to a group"; §10's Consumer
    // column is "Join, browse". Waived as `universal` in the route sweep.
    expect(gateOf(GroupMembersController, 'join').permissions).toEqual([]);
    expect(gateOf(GroupMembersController, 'leave').permissions).toEqual([]);
  });

  it('gates creating a group on the capability rather than on a permission', () => {
    // `groups.max` is a *limit*, checked when one is created — and nobody holds
    // a group permission before the group exists.
    expect(gateOf(GroupsController, 'create').permissions).toEqual([]);
  });

  it.each(['decide', 'setStatus', 'transfer'])(
    'gates AdminGroupsController.%s on permission.community.manage, platform-wide',
    (handler) => {
      // §38's Community Manager key, and the one `ENFORCEMENT_PERMISSION`
      // already uses for `suspend_group`. Unscoped, because an administrator
      // works every group.
      expect(gateOf(AdminGroupsController, handler)).toEqual({
        permissions: ['permission.community.manage'],
        scopeParam: undefined,
      });
    },
  );

  it.each(['list', 'read', 'roles'])(
    'gates AdminGroupsController.%s on permission.community.read, platform-wide',
    (handler) => {
      /*
       * P55, closing PRD §12 q220. The reads are a *different* permission from
       * the decisions, and the difference is the whole point: it is
       * non-mutating, so the Read-only Auditor — derived as every internal
       * permission that is not — reaches this console without gaining any power
       * to approve, close or transfer a group.
       */
      expect(gateOf(AdminGroupsController, handler)).toEqual({
        permissions: ['permission.community.read'],
        scopeParam: undefined,
      });
    },
  );

  it('does not let the read permission decide anything', () => {
    // The assertion that makes the split worth having: nothing that changes a
    // group may be reachable with the read key alone.
    for (const handler of ['decide', 'setStatus', 'transfer']) {
      expect(gateOf(AdminGroupsController, handler).permissions).not.toContain(
        'permission.community.read',
      );
    }
  });
});
