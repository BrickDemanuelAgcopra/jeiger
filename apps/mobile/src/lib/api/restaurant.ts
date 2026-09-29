/**
 * Booking a table and joining a line, as the phone reads and writes them
 * (`RST-1`, feature map §22 "Consumer": Book, Join; P94e · TASK-094e).
 *
 * The same routes `apps/web`'s `lib/server/restaurant.ts` reads, answered the
 * same way (P72's `Read<T>`): parsed with the contracts wire schema, never
 * cast; a 404/400 is `null` — on this surface that usually means "this place
 * does not take bookings", which is a sentence rather than an error — and a
 * 403/409/503 is a `Refused` keeping the pipeline's step, so a switched-off
 * `restaurant` flag reads as the API's own sentence. Anything else throws.
 *
 * ## The texted status link sends no session
 *
 * `waitlistByToken` and `leaveByToken` are **bearer** calls: the `?t=` token
 * is the whole credential, exactly as P56's invitation link is, so they go out
 * through `fetchJson` with no `Authorization` header and no refresh-and-retry.
 * A signed-in phone opening a forwarded link is not necessarily the party it
 * was sent to. Every refusal on that path reads the same, because telling a
 * replaced link from a guessed one tells a guesser which guesses were close.
 *
 * ## No card detail ever reaches the phone
 *
 * When a restaurant's policy asks for a card hold, the guest names one of the
 * cards they have already saved (`GET /me/billing/payment-methods`) by
 * JEIGER's id — the same choice the web offers. Adding a card is the web's
 * (q474/q688: the card step stays in the browser).
 */

import {
  BookingLinkTargetSchema,
  OrderReferralSchema,
  PaymentMethodSchema,
  PublicMenuListSchema,
  PublicOrderingSchema,
  ReservationAvailabilitySchema,
  ReservationOptionsSchema,
  ReservationSchema,
  WaitlistJoinResultSchema,
  WaitlistPartySchema,
  WaitlistSummarySchema,
  type BookingLinkTarget,
  type OrderReferral,
  type PaymentMethod,
  type PublicMenu,
  type PublicOrdering,
  type Reservation,
  type ReservationAvailability,
  type ReservationConfirm,
  type ReservationHoldRequest,
  type ReservationModify,
  type ReservationOptions,
  type WaitlistJoin,
  type WaitlistJoinResult,
  type WaitlistParty,
  type WaitlistSummary,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, ApiError, query } from './client';
import { fetchJson } from './http';
import type { Read } from './refusal';

/** One read, with the refusal statuses turned into a value. */
async function read<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    return await api({ path }, schema);
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (caught.status === 404 || caught.status === 400) return null;
    if (caught.status === 403 || caught.status === 409 || caught.status === 503) {
      return {
        refused: true,
        status: caught.status,
        reason: caught.denyReason,
        message: caught.message,
      };
    }
    throw caught;
  }
}

const restaurantPath = (businessId: string, rest: string): string =>
  `/restaurants/${encodeURIComponent(businessId)}/${rest}`;

/* ---------------------------------------------- the menu and Order (P98c) */

/*
 * `RST-3`'s guest half. The menus and the Order options are public reads the
 * API answers **empty** for a listing that is not a restaurant and while the
 * `restaurant` flag is off, so every failure here is "nothing to show" rather
 * than an error: the listing draws its Order button and Menu entry from them,
 * and a failed menu read must not take the phone number down with it.
 */

/** The restaurant's menus: sections, dishes, prices in the menu's currency, approved photos. */
export async function publicMenus(businessId: string): Promise<readonly PublicMenu[]> {
  try {
    return (await api({ path: restaurantPath(businessId, 'menus') }, PublicMenuListSchema)).menus;
  } catch {
    return [];
  }
}

/** What the Order button offers — never the provider's reference. */
export async function orderingOptions(businessId: string): Promise<PublicOrdering['options']> {
  try {
    return (await api({ path: restaurantPath(businessId, 'ordering') }, PublicOrderingSchema))
      .options;
  } catch {
    return [];
  }
}

/**
 * An Order tap: records the listing, link, provider, mode and surface, and
 * answers the provider's `https:` URL (parsed — never a URL this version does
 * not recognise). **Sends no session**, like the texted status link: the tap
 * records a surface and never who tapped (PRD §12 q887). A refusal throws the
 * `ApiError` a screen turns into a sentence.
 */
export async function orderFrom(businessId: string, linkId: string): Promise<OrderReferral> {
  return fetchJson(
    {
      method: 'POST',
      path: restaurantPath(businessId, 'ordering/referrals'),
      body: { linkId, surface: 'business_page' },
    },
    OrderReferralSchema,
  );
}

/* -------------------------------------------------------------- the terms */

/** Whether this restaurant takes bookings here, and on what. `accepting: false` is an answer. */
export async function reservationOptions(businessId: string): Promise<Read<ReservationOptions>> {
  return read(restaurantPath(businessId, 'reservations/options'), ReservationOptionsSchema);
}

/** Every start on one local date a party of this size could book. */
export async function availability(
  businessId: string,
  date: string,
  partySize: number,
): Promise<Read<ReservationAvailability>> {
  return read(
    restaurantPath(businessId, `reservations/availability${query({ date, partySize })}`),
    ReservationAvailabilitySchema,
  );
}

/** What a restaurant's published booking link resolves to. Dead or unknown is `null`. */
export async function bookingLinkTarget(code: string): Promise<Read<BookingLinkTarget>> {
  return read(`/restaurants/booking-links/${encodeURIComponent(code)}`, BookingLinkTargetSchema);
}

/* ------------------------------------------------------------ the booking */

/** Hold a table while the guest types their details. `slot_refused` carries the engine's reason. */
export async function holdTable(
  businessId: string,
  request: ReservationHoldRequest,
): Promise<Reservation> {
  return api(
    { method: 'POST', path: restaurantPath(businessId, 'reservations'), body: request },
    ReservationSchema,
  );
}

/** Book the held table. */
export async function confirmReservation(
  reservationId: string,
  details: ReservationConfirm,
): Promise<Reservation> {
  return api(
    {
      method: 'POST',
      path: `/me/reservations/${encodeURIComponent(reservationId)}/confirm`,
      body: details,
    },
    ReservationSchema,
  );
}

/** Change a confirmed booking's party size or requests. */
export async function modifyReservation(
  reservationId: string,
  change: ReservationModify,
): Promise<Reservation> {
  return api(
    {
      method: 'PATCH',
      path: `/me/reservations/${encodeURIComponent(reservationId)}`,
      body: change,
    },
    ReservationSchema,
  );
}

/** Cancel my booking. Never gated: nobody may be kept in a booking by a plan. */
export async function cancelReservation(reservationId: string): Promise<Reservation> {
  return api(
    {
      method: 'POST',
      path: `/me/reservations/${encodeURIComponent(reservationId)}/cancel`,
      body: {},
    },
    ReservationSchema,
  );
}

const ReservationListSchema = z
  .object({ items: z.array(ReservationSchema), total: z.int().min(0) })
  .strict();

export async function myReservations(): Promise<Read<readonly Reservation[]>> {
  const result = await read(`/me/reservations${query({ limit: 50 })}`, ReservationListSchema);
  return result === null || 'refused' in result ? result : result.items;
}

export async function myReservation(reservationId: string): Promise<Read<Reservation>> {
  return read(`/me/reservations/${encodeURIComponent(reservationId)}`, ReservationSchema);
}

const PaymentMethodListSchema = z.object({ items: z.array(PaymentMethodSchema) }).strict();

/** The cards this account already saved — read only when a policy asks for a card hold. */
export async function savedCards(): Promise<Read<readonly PaymentMethod[]>> {
  const result = await read('/me/billing/payment-methods', PaymentMethodListSchema);
  return result === null || 'refused' in result ? result : result.items;
}

/* --------------------------------------------------------------- the line */

export async function waitlistSummary(businessId: string): Promise<Read<WaitlistSummary>> {
  return read(restaurantPath(businessId, 'waitlist'), WaitlistSummarySchema);
}

/** Join from the app. `statusToken` is answered only for a party with no account — never here. */
export async function joinWaitlist(
  businessId: string,
  request: WaitlistJoin,
): Promise<WaitlistJoinResult> {
  return api(
    { method: 'POST', path: restaurantPath(businessId, 'waitlist'), body: request },
    WaitlistJoinResultSchema,
  );
}

const WaitlistListSchema = z.object({ items: z.array(WaitlistPartySchema) }).strict();

export async function myWaitlistParties(): Promise<Read<readonly WaitlistParty[]>> {
  const result = await read('/me/waitlist', WaitlistListSchema);
  return result === null || 'refused' in result ? result : result.items;
}

/** My live place in line — polled while the screen is open (PRD §12 q540). */
export async function myWaitlistParty(partyId: string): Promise<Read<WaitlistParty>> {
  return read(`/me/waitlist/${encodeURIComponent(partyId)}`, WaitlistPartySchema);
}

/** Leave the line. Never gated. */
export async function leaveWaitlist(partyId: string): Promise<WaitlistParty> {
  return api(
    { method: 'POST', path: `/me/waitlist/${encodeURIComponent(partyId)}/cancel`, body: {} },
    WaitlistPartySchema,
  );
}

/* ------------------------------------------------ the texted status link */

export type TokenStatus =
  | { readonly kind: 'ok'; readonly party: WaitlistParty }
  /** No such token, an expired one, or one a later message replaced. */
  | { readonly kind: 'not_found' };

/**
 * A party's live status by the link it was texted. **Sends no session.**
 *
 * `t` rides the query because that is the route's shape and the parameter is
 * already in the API's `SENSITIVE_KEYS`; nothing here logs the path.
 */
export async function waitlistByToken(token: string | undefined): Promise<TokenStatus> {
  if (token === undefined || token.length === 0) return { kind: 'not_found' };
  try {
    const party = await fetchJson(
      { path: `/waitlist/status${query({ t: token })}` },
      WaitlistPartySchema,
    );
    return { kind: 'ok', party };
  } catch (caught) {
    if (caught instanceof ApiError && caught.status >= 400 && caught.status < 500) {
      return { kind: 'not_found' };
    }
    throw caught;
  }
}

/** Leave the line from the texted link. **Sends no session**; the token travels in the body. */
export async function leaveByToken(token: string): Promise<TokenStatus> {
  try {
    const party = await fetchJson(
      { method: 'POST', path: '/waitlist/status/cancel', body: { t: token } },
      WaitlistPartySchema,
    );
    return { kind: 'ok', party };
  } catch (caught) {
    if (caught instanceof ApiError && caught.status >= 400 && caught.status < 500) {
      return { kind: 'not_found' };
    }
    throw caught;
  }
}
