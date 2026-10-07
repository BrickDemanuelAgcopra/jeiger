import 'server-only';

/**
 * Advertising ▸ Placements ▸ Syndication and ▸ Email — the reads (TASK-106n ·
 * `MON-3`; ADR-166), each parsed with its contracts wire schema (the P51
 * rule). The slot list and the booking page had no schema until this task
 * (`EmailAdSlotListSchema`, `EmailAdBookingPageSchema`, the P101j rule).
 *
 * Every route here asks `permission.ad.read`, Advertising's read, so the
 * Read-only Auditor sees both pages. The writes are
 * `ad-inventory.actions.ts`, on `permission.ad.manage`.
 */

import {
  AdNetworkListSchema,
  AdSyndicationReportSchema,
  EmailAdBookingPageSchema,
  EmailAdReportSchema,
  EmailAdSlotListSchema,
  type AdNetworkList,
  type AdSyndicationReport,
  type EmailAdBookingPage,
  type EmailAdBookingStatus,
  type EmailAdReport,
  type EmailAdSlot,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One page of bookings, under the API's maximum of 100. */
export const BOOKING_PAGE_SIZE = 25;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

/** Every network, and the adapters installed in this deployment. */
export function listNetworks(): Promise<ReadResult<AdNetworkList>> {
  return parsed('/admin/ads/networks', AdNetworkListSchema);
}

/** Delivery, gross, the network's share and net by network and day. */
export function syndicationReport(window: {
  readonly from: string;
  readonly to: string;
  readonly networkId?: string;
}): Promise<ReadResult<AdSyndicationReport>> {
  return parsed(
    `/admin/ads/syndication/report${queryString({
      from: window.from,
      to: window.to,
      networkId: window.networkId,
    })}`,
    AdSyndicationReportSchema,
  );
}

/** Every email ad slot, every status. */
export async function listSlots(): Promise<ReadResult<EmailAdSlot[]>> {
  const result = await parsed('/admin/ads/email/slots', EmailAdSlotListSchema);
  return result.ok ? { ok: true, data: result.data.items } : result;
}

/** Bookings, newest first, by status (`in_review` is the review queue). */
export function listBookings(filter: {
  readonly status?: EmailAdBookingStatus;
  readonly offset: number;
}): Promise<ReadResult<EmailAdBookingPage>> {
  return parsed(
    `/admin/ads/email/bookings${queryString({
      status: filter.status,
      limit: BOOKING_PAGE_SIZE,
      offset: filter.offset === 0 ? undefined : filter.offset,
    })}`,
    EmailAdBookingPageSchema,
  );
}

/** Each slot's days: considered, filled, suppressed as premium, capped, unfilled, clicks. */
export function emailAdReport(window: {
  readonly from: string;
  readonly to: string;
}): Promise<ReadResult<EmailAdReport>> {
  return parsed(
    `/admin/ads/email/report${queryString({ from: window.from, to: window.to })}`,
    EmailAdReportSchema,
  );
}
