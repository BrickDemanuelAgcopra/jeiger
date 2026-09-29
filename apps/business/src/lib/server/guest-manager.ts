import 'server-only';

/**
 * The Guest Manager's back-office reads (P97d · `RST-2`; feature map §22 row 3;
 * the API is P97b's, ADR-131).
 *
 * Every one is parsed with the contracts wire schema (P51): a shape this app
 * does not recognise is `unavailable`, never a screen drawn from a guess.
 *
 * None carries an entitlement. The API asks `permission.reservation.manage`
 * alone of every read here — a restaurant whose add-on lapsed still reads its
 * guestbook, forgets an address and hands over the bag on the counter (ADR-130
 * §2) — so the pages draw every form and let the write answer (P81b).
 */

import {
  BookCalendarSchema,
  DailyReportSchema,
  GuestManagerRulesSchema,
  GuestManagerSettingsSchema,
  GuestProfileSchema,
  GuestTextSchema,
  GuestbookEntrySchema,
  ToGoOrderSchema,
  type BookCalendar,
  type CalendarDate,
  type DailyReport,
  type GuestManagerRules,
  type GuestManagerSettings,
  type GuestProfile,
  type GuestText,
  type GuestbookEntry,
  type ToGoOrder,
} from '@jeiger/contracts';
import { z } from 'zod';

import type { TextSubject } from '@/lib/guest-manager';
import { GUESTBOOK_PAGE_SIZE } from '@/lib/guest-manager';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

const GuestbookPageSchema = z
  .object({ items: z.array(GuestbookEntrySchema), total: z.int().min(0) })
  .strict();

export async function guestbook(
  businessId: string,
  query: { readonly search: string | undefined; readonly offset: number },
): Promise<ReadResult<{ readonly items: readonly GuestbookEntry[]; readonly total: number }>> {
  return readApi(
    `${base(businessId)}/guests${queryString({
      search: query.search,
      limit: GUESTBOOK_PAGE_SIZE,
      offset: query.offset,
    })}`,
    GuestbookPageSchema,
  );
}

export async function guestProfile(
  businessId: string,
  guestId: string,
): Promise<ReadResult<GuestProfile>> {
  return readApi(`${base(businessId)}/guests/${encodeURIComponent(guestId)}`, GuestProfileSchema);
}

/** One thread, oldest first. */
export async function guestTexts(
  businessId: string,
  subject: TextSubject,
): Promise<ReadResult<readonly GuestText[]>> {
  return readApi(
    `${base(businessId)}/guest-texts${queryString({
      subjectType: subject.subjectType,
      subjectId: subject.subjectId,
    })}`,
    z.array(GuestTextSchema),
  );
}

/** One local day's pickups, in pickup order; the API's default is today in the listing's zone. */
export async function toGoOrders(
  businessId: string,
  date: CalendarDate | undefined,
): Promise<ReadResult<readonly ToGoOrder[]>> {
  return readApi(`${base(businessId)}/to-go${queryString({ date })}`, z.array(ToGoOrderSchema));
}

export async function guestManagerSettings(
  businessId: string,
): Promise<ReadResult<GuestManagerSettings>> {
  return readApi(`${base(businessId)}/floor/settings`, GuestManagerSettingsSchema);
}

/** The earliest auto-remove, the POS a business may choose, the texting rules — as the writes read them. */
export async function guestManagerRules(
  businessId: string,
): Promise<ReadResult<GuestManagerRules>> {
  return readApi(`${base(businessId)}/floor/settings/rules`, GuestManagerRulesSchema);
}

export async function bookCalendar(
  businessId: string,
  span: { readonly from: CalendarDate; readonly to: CalendarDate },
): Promise<ReadResult<BookCalendar>> {
  return readApi(
    `${base(businessId)}/floor/calendar${queryString({ from: span.from, to: span.to })}`,
    BookCalendarSchema,
  );
}

export async function dailyReport(
  businessId: string,
  date: CalendarDate | undefined,
): Promise<ReadResult<DailyReport>> {
  return readApi(
    `${base(businessId)}/floor/reports/daily${queryString({ date })}`,
    DailyReportSchema,
  );
}
