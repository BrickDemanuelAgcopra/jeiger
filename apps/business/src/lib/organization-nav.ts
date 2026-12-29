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
 * P101h added the four sections over 101b's API, each naming the key its
 * routes ask at the organization: lead routing (`permission.team.manage`, the
 * verb that runs its structure), data feeds (`permission.developer.manage`,
 * every webhook route's), analytics (`permission.business.analytics`) and the
 * multi-location surveys (`permission.reservation.manage`, the survey reads'
 * key at a listing). P101i added advertising (`permission.marketing.manage`
 * runs campaigns and reads contracts, `permission.billing.manage` accepts a
 * contract and pays its invoices — either opens the section, and its own tabs
 * name each half).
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
/** `permission.team.manage` — locations, groups, the team, lead routing and closing it. */
export const ORGANIZATION_TEAM: PermissionKey = 'permission.team.manage';
/** `permission.developer.manage` — the data feeds (`/organizations/:id/developer/webhooks`). */
export const ORGANIZATION_FEEDS: PermissionKey = 'permission.developer.manage';
/** `permission.business.analytics` — `GET /organizations/:id/analytics` and its export. */
export const ORGANIZATION_ANALYTICS: PermissionKey = 'permission.business.analytics';
/** `permission.marketing.manage` and `permission.billing.manage` — `/organizations/:id/ads/*` (P79's split). */
export const ORGANIZATION_ADS: readonly PermissionKey[] = [
  'permission.marketing.manage',
  'permission.billing.manage',
];
/** `permission.reservation.manage` — `GET /organizations/:id/surveys/summary`. */
export const ORGANIZATION_SURVEYS: PermissionKey = 'permission.reservation.manage';

export const ORGANIZATION_NAV: readonly OrganizationNavNode[] = [
  { segment: '', messageKey: 'organizations.nav.overview', anyOf: [] },
  { segment: 'profile', messageKey: 'organizations.nav.profile', anyOf: [ORGANIZATION_EDIT] },
  { segment: 'locations', messageKey: 'organizations.nav.locations', anyOf: [] },
  { segment: 'groups', messageKey: 'organizations.nav.groups', anyOf: [] },
  { segment: 'team', messageKey: 'organizations.nav.team', anyOf: [ORGANIZATION_TEAM] },
  { segment: 'bulk', messageKey: 'organizations.nav.bulk', anyOf: [ORGANIZATION_EDIT] },
  { segment: 'routing', messageKey: 'organizations.nav.routing', anyOf: [ORGANIZATION_TEAM] },
  { segment: 'feeds', messageKey: 'organizations.nav.feeds', anyOf: [ORGANIZATION_FEEDS] },
  {
    segment: 'analytics',
    messageKey: 'organizations.nav.analytics',
    anyOf: [ORGANIZATION_ANALYTICS],
  },
  { segment: 'surveys', messageKey: 'organizations.nav.surveys', anyOf: [ORGANIZATION_SURVEYS] },
  { segment: 'ads', messageKey: 'organizations.nav.ads', anyOf: ORGANIZATION_ADS },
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

/**
 * The address of the organization's public brand page on the consumer site
 * (TASK-336), or `null` when there is none to link to: the page is public for
 * an **active** organization only (anything else is the API's 404), and a
 * deployment that has not named the consumer origin gets no guessed host.
 */
export function organizationBrandPageUrl(
  consumerOrigin: string | undefined,
  organization: { readonly id: string; readonly status: string },
): string | null {
  if (consumerOrigin === undefined || organization.status !== 'active') return null;
  return `${consumerOrigin}/brands/${encodeURIComponent(organization.id)}`;
}
