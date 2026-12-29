import 'server-only';

/**
 * A business's, a group's and a Pro Network's analytics (P89 · TASK-089b ·
 * `HOME-6`, `ANA-1`; the network's P100i over P100c).
 *
 * `GET /businesses/:id/analytics` and `GET /organizations/:id/analytics` (P101h)
 * under `permission.business.analytics` at the listing or the organization, and
 * `GET /groups/:id/analytics` and `GET /networks/:id/analytics` under
 * `permission.group.analytics` at the group or the network, each **parsed
 * with the contracts wire schema** (P51: a `.strict()` schema nothing parses
 * with has already drifted). A shape this app does not recognise reads as
 * `unavailable`, the same notice an outage draws.
 */

import {
  AnalyticsDashboardResponseSchema,
  ClickOutSummarySchema,
  OrganizationLocationResultsSchema,
  type AnalyticsDashboardResponse,
  type ClickOutSummary,
  type OrganizationLocationResults,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface AnalyticsRange {
  readonly from: string;
  readonly to: string;
}

export async function businessAnalytics(
  businessId: string,
  range: AnalyticsRange,
): Promise<ReadResult<AnalyticsDashboardResponse>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/analytics${queryString({ ...range })}`,
    AnalyticsDashboardResponseSchema,
  );
}

export async function groupAnalytics(
  groupId: string,
  range: AnalyticsRange,
): Promise<ReadResult<AnalyticsDashboardResponse>> {
  return readApi(
    `/groups/${encodeURIComponent(groupId)}/analytics${queryString({ ...range })}`,
    AnalyticsDashboardResponseSchema,
  );
}

/** Every location's figures summed, each day counting the listings that were its locations then. */
export async function organizationAnalytics(
  organizationId: string,
  range: AnalyticsRange,
): Promise<ReadResult<AnalyticsDashboardResponse>> {
  return readApi(
    `/organizations/${encodeURIComponent(organizationId)}/analytics${queryString({ ...range })}`,
    AnalyticsDashboardResponseSchema,
  );
}

export async function networkAnalytics(
  networkId: string,
  range: AnalyticsRange,
): Promise<ReadResult<AnalyticsDashboardResponse>> {
  return readApi(
    `/networks/${encodeURIComponent(networkId)}/analytics${queryString({ ...range })}`,
    AnalyticsDashboardResponseSchema,
  );
}

/** TASK-337 · the organization's totals taken apart by location, with its location groups. */
export async function organizationResultsByLocation(
  organizationId: string,
  range: AnalyticsRange,
): Promise<ReadResult<OrganizationLocationResults>> {
  return readApi(
    `/organizations/${encodeURIComponent(organizationId)}/analytics/locations${queryString({ ...range })}`,
    OrganizationLocationResultsSchema,
  );
}

/** TASK-339 · how often visitors followed this listing's booking links to another site. */
export async function clickOutSummary(
  businessId: string,
  days: number,
): Promise<ReadResult<ClickOutSummary>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/click-outs/summary${queryString({ days })}`,
    ClickOutSummarySchema.loose(),
  );
}
