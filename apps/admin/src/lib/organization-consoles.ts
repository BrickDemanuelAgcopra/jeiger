/**
 * §40 Enterprise & Networks ▸ Brands/Organizations, ▸ Locations, ▸ Bulk
 * (P101f · TASK-101f, `ADS-3`; feature map §27 row 1 Super Admin "parent-child
 * hierarchy, routing engine, feed manager, import engine"; ADR-141, ADR-142).
 *
 * The pure vocabulary of three consoles over `/admin/organizations`: paths, the
 * status queues, what each status means, which decision a status allows (from
 * the contracts' source table, never a hand list), the redirect after one, and
 * the switches an operator flips elsewhere that decide who may do what — so a
 * test can hold all of it to the shipped catalogues. Nothing here decides; the
 * owners run their organizations, and the console reads, suspends and
 * reinstates.
 */

import {
  ORGANIZATION_DECISIONS,
  ORGANIZATION_DECISION_SOURCES,
  ORGANIZATION_DECISION_TARGETS,
  ORGANIZATION_STATUSES,
  type ConfigKey,
  type FeatureKey,
  type FlagKey,
  type OrganizationDecision,
  type OrganizationStatus,
} from '@jeiger/contracts';

export const ENTERPRISE_PATH = '/enterprise-networks';
export const ORGANIZATIONS_PATH = '/enterprise-networks/brands-organizations';
export const LOCATIONS_PATH = '/enterprise-networks/locations';
export const BULK_PATH = '/enterprise-networks/bulk';

/** One organization's page. */
export function organizationPath(organizationId: string): string {
  return `${ORGANIZATIONS_PATH}/${encodeURIComponent(organizationId)}`;
}

/** The Locations or Bulk console narrowed to one organization. */
export function forOrganization(path: string, organizationId: string): string {
  return `${path}?organizationId=${encodeURIComponent(organizationId)}`;
}

/* --------------------------------------------------------------- the list */

export const ORGANIZATION_QUEUES = [
  { id: 'active', label: 'Active', status: 'active' },
  { id: 'suspended', label: 'Suspended', status: 'suspended' },
  { id: 'closed', label: 'Closed by their owners', status: 'closed' },
  { id: 'all', label: 'All', status: undefined },
] as const satisfies readonly {
  readonly id: string;
  readonly label: string;
  readonly status: OrganizationStatus | undefined;
}[];

/** A hand-edited `?queue=` narrows to the first list, never to an error. */
export function organizationQueueOf(
  value: string | undefined,
): (typeof ORGANIZATION_QUEUES)[number] {
  return ORGANIZATION_QUEUES.find((queue) => queue.id === value) ?? ORGANIZATION_QUEUES[0];
}

/** What each status means to the brand's team — the page says it beside the badge. */
export const ORGANIZATION_STATUS_MEANING: Readonly<Record<OrganizationStatus, string>> = {
  active:
    'Running: its team’s grants at the organization and its location groups reach its active locations.',
  suspended:
    'Stopped by an administrator. No grant at the organization or a group reaches any location until it is reinstated; each listing’s own team is untouched.',
  closed:
    'Closed by its own team, which let every location go. Final; its listings carry on on their own.',
};

export function organizationStatusTone(
  status: OrganizationStatus,
): 'success' | 'warning' | 'danger' | 'neutral' {
  switch (status) {
    case 'active':
      return 'success';
    case 'suspended':
      return 'danger';
    case 'closed':
      return 'neutral';
  }
}

/* ------------------------------------------------------------ the decision */

export const ORGANIZATION_DECISION_LABELS: Readonly<Record<OrganizationDecision, string>> = {
  suspend: 'Suspend',
  reinstate: 'Reinstate',
};

/** The decisions a status takes — read from the contracts' source table. */
export function organizationDecisionsFrom(
  status: OrganizationStatus,
): readonly OrganizationDecision[] {
  return ORGANIZATION_DECISIONS.filter(
    (decision) => ORGANIZATION_DECISION_SOURCES[decision] === status,
  );
}

/** `?decided=` narrowed to a status a decision lands in; anything else says nothing. */
export function organizationDecidedOf(value: string | undefined): OrganizationStatus | undefined {
  const decided = ORGANIZATION_STATUSES.find((status) => status === value);
  return decided !== undefined && Object.values(ORGANIZATION_DECISION_TARGETS).includes(decided)
    ? decided
    : undefined;
}

/** The redirect after a decision: the organization's own page, saying what it now is. */
export function organizationDecidedHref(
  organizationId: string,
  decision: OrganizationDecision,
): string {
  return `${organizationPath(organizationId)}?decided=${ORGANIZATION_DECISION_TARGETS[decision]}`;
}

/* ------------------------------------------- the switches each console reads */

export interface ExplainedSwitch<K extends string> {
  readonly key: K;
  readonly decides: string;
}

/** Who may found an organization and run its engines — each asked by `can()`. */
export const ENTERPRISE_FLAGS = [
  {
    key: 'enterprise_organizations',
    decides:
      'Founding organizations, and bulk updates. Off: nobody founds one and no upload is checked or applied; existing organizations keep running.',
  },
  {
    key: 'enterprise_lead_routing',
    decides:
      'Saving lead-routing rules. Off: no rule is saved and leads go to each listing’s own team.',
  },
  {
    key: 'enterprise_data_feeds',
    decides: 'Registering an organization’s data feed. Existing feeds still deliver.',
  },
] as const satisfies readonly ExplainedSwitch<FlagKey>[];

/** The plan cells, asked of the founder's plan (q971). */
export const ENTERPRISE_FEATURES = [
  { key: 'enterprise.organizations', decides: 'Founding an organization.' },
  { key: 'enterprise.bulk', decides: 'Checking and applying a bulk upload.' },
  { key: 'enterprise.routing', decides: 'Saving routing rules, and routing at all.' },
  { key: 'enterprise.feeds', decides: 'Registering a data feed.' },
] as const satisfies readonly ExplainedSwitch<FeatureKey>[];

/** The config rows these consoles explain and edit through the settings editor. */
export const ENTERPRISE_CONFIG_KEYS = [
  'enterprise.import_max_rows',
  'enterprise.routing_max_rules',
] as const satisfies readonly ConfigKey[];
