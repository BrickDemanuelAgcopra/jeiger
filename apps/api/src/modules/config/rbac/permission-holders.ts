/**
 * Who holds one permission at one business, group or network.
 *
 * Every assignment at the scope, then `can()` on each: a role's grant is the
 * catalogue's, so the rows alone do not say who may act.
 */

import type { PermissionKey } from '@jeiger/contracts';

import type { RbacService } from './rbac.service.js';

export async function permissionHoldersAt(
  rbac: Pick<RbacService, 'assignmentsAt' | 'can'>,
  permission: PermissionKey,
  scopeId: string,
): Promise<string[]> {
  const assignments = await rbac.assignmentsAt(scopeId);
  const candidates = [...new Set(assignments.map((assignment) => assignment.userId))];
  const allowed = await Promise.all(
    candidates.map(async (userId) => rbac.can(userId, permission, scopeId)),
  );
  return candidates.filter((_, index) => allowed[index]);
}
