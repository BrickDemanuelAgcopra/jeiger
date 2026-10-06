import 'server-only';

/**
 * Network reach and email placements, read for the Ads section (P106q over
 * P106e's routes; ADR-166). Every route asks `permission.marketing.manage` at
 * the business; none asks a plan or a switch, so a business can always read
 * what it has and stop it. Each read is parsed with the contracts wire schema
 * (P51), so a shape this console does not recognise is the `unavailable`
 * panel rather than a half-drawn one.
 */

import {
  AdNetworkReachSchema,
  EmailAdBookingReportSchema,
  EmailAdBookingSchema,
  EmailAdSlotSchema,
  type AdNetworkReach,
  type EmailAdBooking,
  type EmailAdBookingReport,
  type EmailAdSlot,
} from '@jeiger/contracts';
import { z } from 'zod';

import { readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/ads`;

const SlotListSchema = z.object({ items: z.array(EmailAdSlotSchema) }).strict();
const BookingListSchema = z.object({ items: z.array(EmailAdBookingSchema) }).strict();

export async function networkReach(
  businessId: string,
  campaignId: string,
): Promise<ReadResult<AdNetworkReach>> {
  return readApi(
    `${base(businessId)}/campaigns/${encodeURIComponent(campaignId)}/network-reach`,
    AdNetworkReachSchema,
  );
}

/** The slots taking bookings — the open ones only, which is all the route lists. */
export async function emailSlots(businessId: string): Promise<ReadResult<readonly EmailAdSlot[]>> {
  const read = await readApi(`${base(businessId)}/email/slots`, SlotListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

/** This listing's bookings, newest first. */
export async function emailBookings(
  businessId: string,
): Promise<ReadResult<readonly EmailAdBooking[]>> {
  const read = await readApi(`${base(businessId)}/email/bookings`, BookingListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function emailBookingReport(
  businessId: string,
  bookingId: string,
): Promise<ReadResult<EmailAdBookingReport>> {
  return readApi(
    `${base(businessId)}/email/bookings/${encodeURIComponent(bookingId)}`,
    EmailAdBookingReportSchema,
  );
}
