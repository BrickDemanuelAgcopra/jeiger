import 'server-only';

/**
 * The Reservations console's reads (P81b · `RST-1`; feature map §22
 * Business/Organizer column: "Shifts, inventory, capacity, seating areas,
 * policies", "Manage queue", "Configure kiosk").
 *
 * ## Every answer is parsed, never cast
 *
 * These routes carry decisions the console renders as controls: whether a
 * booking can still be marked a no-show, how long a hold lasts, whether a
 * kiosk is live. A shape this app does not recognise is `unavailable` rather
 * than a control drawn from a guess — the P51 rule, whose worked example was a
 * schema nothing parsed with drifting silently for eighteen prompts.
 *
 * ## Which reads carry an entitlement, and which do not
 *
 * None of them. `@Requires('reservations')` is on the routes that **take on
 * work** — the settings, the shifts and areas, a booking link, a booking taken
 * by phone, a new kiosk — and on nothing that reads or clears what a
 * restaurant already has. So a venue whose plan lapsed still opens the book,
 * still seats tonight's guests and still works the line; it simply cannot
 * agree to anything new. That is the API's decision and this file does not
 * second-guess it, which is why a page draws its *forms* unconditionally and
 * lets the write answer.
 *
 * ## `settings.accepting` is the one thing every page asks
 *
 * A restaurant that has never saved settings takes nothing, and — since P81a's
 * own self-review — one with no seating area cannot be accepting at all. Both
 * are ordinary states rather than failures, so they are a notice on the page
 * rather than an empty table with no explanation.
 */

import {
  BookingLinkSchema,
  BusinessReservationRulesSchema,
  BusinessReservationSchema,
  BusinessWaitlistPartySchema,
  KioskSchema,
  ReservationAreaSchema,
  ReservationFeeViewSchema,
  ReservationSettingsSchema,
  ReservationShiftSchema,
  type BookingLink,
  type BusinessReservation,
  type BusinessReservationRules,
  type BusinessWaitlistParty,
  type Kiosk,
  type ReservationArea,
  type ReservationFeeView,
  type ReservationSettings,
  type ReservationShift,
  type ReservationStatus,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** The API's own default, restated so a caller sees what it gets. */
const DEFAULT_LIMIT = 200;

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/reservations`;

/** Parse a successful read; a shape this app does not recognise is `unavailable`. */
async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

/* -------------------------------------------------------------- the terms */

export async function reservationSettings(
  businessId: string,
): Promise<ReadResult<ReservationSettings>> {
  return parsed(`${base(businessId)}/settings`, ReservationSettingsSchema);
}

/**
 * The platform's own rules, as they resolve for **this** listing.
 *
 * `reservation.booking_rules` is region-scoped, so these are read per business
 * rather than held here — a copy in this app would be right in one country and
 * wrong in the rest. The settings page explains them beside the fields they
 * bound; the book asks `noShowGraceMinutes` to decide whether "No-show" may be
 * offered yet.
 */
export async function reservationRules(
  businessId: string,
): Promise<ReadResult<BusinessReservationRules>> {
  return parsed(`${base(businessId)}/rules`, BusinessReservationRulesSchema);
}

export async function reservationShifts(
  businessId: string,
): Promise<ReadResult<readonly ReservationShift[]>> {
  return parsed(`${base(businessId)}/shifts`, z.array(ReservationShiftSchema));
}

export async function reservationAreas(
  businessId: string,
): Promise<ReadResult<readonly ReservationArea[]>> {
  return parsed(`${base(businessId)}/areas`, z.array(ReservationAreaSchema));
}

export async function bookingLinks(
  businessId: string,
): Promise<ReadResult<readonly BookingLink[]>> {
  return parsed(`${base(businessId)}/links`, z.array(BookingLinkSchema));
}

/* ---------------------------------------------------------------- the book */

export interface ReservationPage {
  readonly items: readonly BusinessReservation[];
  readonly total: number;
}

const ReservationPageSchema = z
  .object({ items: z.array(BusinessReservationSchema), total: z.int().min(0) })
  .strict();

/**
 * The book over one window.
 *
 * The filter is the API's: `from` selects bookings that **end after** it and
 * `to` those that **start before** it, so a service spanning the window's edge
 * is in the page. A day view therefore reads one page and needs no per-row
 * request — the same shape P54's calendar relies on for its capacity view.
 */
export async function reservations(
  businessId: string,
  filter: {
    readonly status?: ReservationStatus | undefined;
    /** ISO instants. */
    readonly from?: string | undefined;
    readonly to?: string | undefined;
    readonly limit?: number;
    readonly offset?: number;
  } = {},
): Promise<ReadResult<ReservationPage>> {
  const query = queryString({
    status: filter.status,
    from: filter.from,
    to: filter.to,
    limit: filter.limit ?? DEFAULT_LIMIT,
    offset: filter.offset ?? 0,
  });
  return parsed(`${base(businessId)}${query}`, ReservationPageSchema);
}

export async function reservation(
  businessId: string,
  reservationId: string,
): Promise<ReadResult<BusinessReservation>> {
  return parsed(
    `${base(businessId)}/${encodeURIComponent(reservationId)}`,
    BusinessReservationSchema,
  );
}

/* ---------------------------------------------------------------- the line */

const WaitlistLineSchema = z.object({ items: z.array(BusinessWaitlistPartySchema) }).strict();

/**
 * TASK-330 · what a reservation's policy says is owed, whether it can be
 * decided now, and what has been decided. Parsed with the contracts schema, so
 * a drifted field reads as unavailable rather than as a wrong amount.
 */
export async function reservationFee(
  businessId: string,
  reservationId: string,
): Promise<ReadResult<ReservationFeeView>> {
  return parsed(
    `${base(businessId)}/${encodeURIComponent(reservationId)}/fee`,
    ReservationFeeViewSchema,
  );
}

/**
 * The line: everyone waiting or notified, and those who left in the last
 * hours.
 *
 * Not paged, deliberately — the API answers the whole of it, because a queue
 * a host cannot see the bottom of is a queue somebody is going to be forgotten
 * in. The history beyond it is what the page trims, not the read.
 */
export async function waitlistLine(
  businessId: string,
): Promise<ReadResult<readonly BusinessWaitlistParty[]>> {
  const result = await parsed(
    `/businesses/${encodeURIComponent(businessId)}/waitlist`,
    WaitlistLineSchema,
  );
  return result.ok ? { ok: true, data: result.data.items } : result;
}

/* -------------------------------------------------------------- the kiosks */

export async function kiosks(businessId: string): Promise<ReadResult<readonly Kiosk[]>> {
  return parsed(`/businesses/${encodeURIComponent(businessId)}/kiosks`, z.array(KioskSchema));
}
