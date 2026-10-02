/**
 * The organization console's sections (P101e · `ADS-3`; feature map §27 row 1
 * "Central dashboard"; PRD §12 q962, q1000).
 *
 * The P100f rule: a node names a **permission**, never a role, and the
 * permission is what its routes ask at the organization (`/me/organizations`
 * answers what the account holds there, module narrowing applied). Reading the
 * organization, its locations and its groups needs only a grant there or at
 * one of its groups, so those nodes name none; writing asks the key in the
 * action and on the page.
 *
 * Routing, feeds, analytics and surveys are TASK-101h's; advertising
 * TASK-101i's — they join this list when they are built.
 */

import type { OrganizationStatus, PermissionKey } from '@jeiger/contracts';

export interface OrganizationNavNode {
  /** The path segment under `/o/:organizationId/`. Empty for the overview. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** Drawn when the viewer holds any of these here. Empty means anybody the console admits. */
  readonly anyOf: readonly PermissionKey[];
}

/** `permission.business.edit` — the profile and bulk updates (`PATCH /organizations/:id`, imports). */
export const ORGANIZATION_EDIT: PermissionKey = 'permission.business.edit';
/** `permission.team.manage` — locations, groups, the team and closing it. */
export const ORGANIZATION_TEAM: PermissionKey = 'permission.team.manage';

export const ORGANIZATION_NAV: readonly OrganizationNavNode[] = [
  { segment: '', messageKey: 'organizations.nav.overview', anyOf: [] },
  { segment: 'profile', messageKey: 'organizations.nav.profile', anyOf: [ORGANIZATION_EDIT] },
  { segment: 'locations', messageKey: 'organizations.nav.locations', anyOf: [] },
  { segment: 'groups', messageKey: 'organizations.nav.groups', anyOf: [] },
  { segment: 'team', messageKey: 'organizations.nav.team', anyOf: [ORGANIZATION_TEAM] },
  { segment: 'bulk', messageKey: 'organizations.nav.bulk', anyOf: [ORGANIZATION_EDIT] },
  { segment: 'manage', messageKey: 'organizations.nav.manage', anyOf: [ORGANIZATION_TEAM] },
];

export function organizationNodeVisible(
  node: OrganizationNavNode,
  permissions: readonly string[],
): boolean {
  return node.anyOf.length === 0 || node.anyOf.some((key) => permissions.includes(key));
}

export function visibleOrganizationNodes(
  permissions: readonly string[],
): readonly OrganizationNavNode[] {
  return ORGANIZATION_NAV.filter((node) => organizationNodeVisible(node, permissions));
}

export function organizationConsolePath(organizationId: string, section = ''): string {
  const suffix = section.length === 0 ? '' : `/${section.replace(/^\/+/u, '')}`;
  return `/o/${encodeURIComponent(organizationId)}${suffix}`;
}

export const NEW_ORGANIZATION_PATH = '/organizations/new';

/**
 * Whether anything may still change. A suspended organization keeps its
 * console readable (the API refuses writes `not_active`); a closed one is not
 * listed at all.
 */
export function organizationWritable(status: OrganizationStatus): boolean {
  return status === 'active';
}
