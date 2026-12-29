import 'server-only';

/**
 * A business's Request a Quote, read for the Quotes console (P93b · `SVC-1`;
 * P80's `/businesses/:id/services/*`, first called here).
 *
 * Every read is **parsed with the contracts wire schema** (P51's rule), so a
 * shape this console does not recognise is the `unavailable` panel rather than
 * a half-drawn one. Every route asks `permission.inbox.manage` at the business.
 *
 * ## Reading one lead is a write
 *
 * `GET …/leads/:leadId` marks a `new` lead `viewed` and opens its thread
 * (`LeadService.get`) — that is the API's definition of "somebody on the
 * business side opened it". So {@link lead} is called by the lead's own page
 * and nowhere else, and the list links to it with prefetching off: a list that
 * prefetched its rows would mark every lead on screen viewed by hovering.
 */

import {
  AppointmentListSchema,
  LeadSponsorshipSchema,
  NearbyJobListSchema,
  ServiceLeadListSchema,
  ServiceLeadSchema,
  ServiceMetricsSchema,
  ServiceSettingsSchema,
  type AppointmentList,
  type AppointmentStatus,
  type LeadSponsorship,
  type NearbyJob,
  type ServiceLead,
  type ServiceLeadList,
  type ServiceLeadStatus,
  type ServiceMetrics,
  type ServiceSettings,
} from '@jeiger/contracts';

import { QUOTES_PAGE_SIZE } from '@/lib/quotes-view';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/services`;

export async function serviceSettings(businessId: string): Promise<ReadResult<ServiceSettings>> {
  return readApi(`${base(businessId)}/settings`, ServiceSettingsSchema);
}

export async function serviceLeads(
  businessId: string,
  filter: { readonly status: ServiceLeadStatus | undefined; readonly offset: number },
): Promise<ReadResult<ServiceLeadList>> {
  return readApi(
    `${base(businessId)}/leads${queryString({
      status: filter.status,
      limit: QUOTES_PAGE_SIZE,
      offset: filter.offset,
    })}`,
    ServiceLeadListSchema,
  );
}

/** One lead — **marks it viewed** the first time. The lead page's read alone. */
export async function openServiceLead(
  businessId: string,
  leadId: string,
): Promise<ReadResult<ServiceLead>> {
  return readApi(`${base(businessId)}/leads/${encodeURIComponent(leadId)}`, ServiceLeadSchema);
}

/**
 * TASK-323 · whether a lead came through a sponsored place, and its credit
 * request. Its own read (the lead's shape is not widened), and it marks
 * nothing viewed.
 */
export async function leadSponsorship(
  businessId: string,
  leadId: string,
): Promise<ReadResult<LeadSponsorship>> {
  return readApi(
    `${base(businessId)}/leads/${encodeURIComponent(leadId)}/sponsorship`,
    LeadSponsorshipSchema,
  );
}

export async function nearbyJobs(businessId: string): Promise<ReadResult<readonly NearbyJob[]>> {
  const read = await readApi(
    `${base(businessId)}/nearby-jobs${queryString({ limit: QUOTES_PAGE_SIZE })}`,
    NearbyJobListSchema,
  );
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function serviceMetrics(businessId: string): Promise<ReadResult<ServiceMetrics>> {
  return readApi(`${base(businessId)}/metrics`, ServiceMetricsSchema);
}

export async function serviceAppointments(
  businessId: string,
  filter: { readonly status: AppointmentStatus | undefined; readonly offset: number },
): Promise<ReadResult<AppointmentList>> {
  return readApi(
    `${base(businessId)}/appointments${queryString({
      status: filter.status,
      limit: QUOTES_PAGE_SIZE,
      offset: filter.offset,
    })}`,
    AppointmentListSchema,
  );
}
