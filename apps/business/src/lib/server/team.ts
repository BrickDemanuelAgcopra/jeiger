import 'server-only';

/**
 * Who works at this listing (`CFG-2`, feature map §38).
 *
 * A team member is a `user_roles` row rather than a table of its own: §38's
 * three columns — job title, location access, per-module access — describe
 * *that grant*, and the same person can be a Manager at one listing with two
 * locations and an Analyst at another.
 *
 * `permission.team.manage` gates both the read and the write, scoped at the
 * business, so an Owner of one listing cannot see another's roster.
 */

import type { RoleAssignment } from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

export async function team(businessId: string): Promise<ReadResult<RoleAssignment[]>> {
  return readApi<RoleAssignment[]>(`/businesses/${encodeURIComponent(businessId)}/team`);
}
