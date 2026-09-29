import 'server-only';

/**
 * Booking a table and joining a line, as this app reads them (`RST-1`, feature
 * map §22 "Consumer" column: Book, Join; P81b · TASK-081b).
 *
 * ## Every answer is parsed, never cast
 *
 * These routes carry decisions a screen renders as controls — which times may
 * be booked, whether a card is needed, whether this booking may still be
 * changed. A shape this app does not recognise is thrown as a named route
 * rather than drawn as a control that lies (the P51 rule).
 *
 * ## A refusal is a section, not an error page
 *
 * A read the API refuses comes back as a `Refused` carrying the pipeline's own
 * reason, so a page can say the right thing; a 404 is `null`, which on this
 * surface usually means "this restaurant does not take bookings" rather than
 * anything being wrong. Anything else is thrown to the error boundary, because
 * a 500 rendered as "no tables available" is a lie about the restaurant.
 *
 * ## Two of these deliberately send no session
 *
 * `bookingLinkTarget` and `waitlistByToken` are **bearer** reads: the code or
 * the token in the URL is the whole credential, exactly as P53's invitation
 * link is. A signed-in visitor following a forwarded link is not necessarily
 * the person it was sent to, so the session is not attached and the API is not
 * asked to reconcile the two.
 *
 * ## The options and the availability are public
 *
 * A restaurant's terms and its free tables are things a logged-out visitor may
 * see — a sign-in wall in front of "do they have a table at eight?" would be a
 * wall in front of the reason the page exists. Holding one needs an account,
 * and that is where the sign-in prompt belongs.
 */

import { cache } from 'react';
import {
  BookingLinkTargetSchema,
  PaymentMethodSchema,
  PublicMenuListSchema,
  PublicOrderingSchema,
  ReservationAvailabilitySchema,
  ReservationOptionsSchema,
  ReservationSchema,
  WaitlistPartySchema,
  WaitlistSummarySchema,
  type BookingLinkTarget,
  type PaymentMethod,
  type PublicMenu,
  type PublicOrdering,
  type Reservation,
  type ReservationAvailability,
  type ReservationOptions,
  type WaitlistParty,
  type WaitlistSummary,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** A read the API refused on the `can()` pipeline or a restaurant's own rule. */
export interface Refused {
  readonly refused: true;
  readonly status: number;
  /** `can()`'s step (`flag`, `geo`, `plan`…) or the restaurant's own reason. */
  readonly reason: string | undefined;
  readonly message: string;
}

export type Read<T> = T | Refused | null;

export function isRefused<T>(value: Read<T>): value is Refused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

/**
 * Parse a payload, or throw naming the **route**.
 *
 * Never the path: a path here can carry a status token, and a thrown error
 * ends up in a log line.
 */
function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

function refusalOf(error: ApiError): Refused {
  return {
    refused: true,
    status: error.status,
    reason: error.denyReason,
    message: error.envelope.message,
  };
}

/** A read with no session at all — the page is public or the token is the credential. */
async function readPublic<T>(route: string, path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    const payload = await apiFetch<unknown>({ path, forward: await forwardedFromHeaders() });
    return parse(route, schema, payload);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400 || error.status === 410) return null;
    if (error.status === 403 || error.status === 409 || error.status === 503) {
      return refusalOf(error);
    }
    throw error;
  }
}

/** A read of the account's own rows. No session is `null`: there is nothing to show. */
async function readMine<T>(route: string, path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    const payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return parse(route, schema, payload);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return null;
    if (error.status === 403 || error.status === 409 || error.status === 503) {
      return refusalOf(error);
    }
    throw error;
  }
}

/* ------------------------------------------------- the menu and Order (P98c) */

/**
 * The restaurant's menus as a guest reads them (`RST-3`): sections, dishes,
 * prices in the menu's currency, dietary keys and approved photos only.
 *
 * Public, and **never a failure of the listing**: the tab strip asks this on
 * every listing page, and a menu read that failed must not take the address
 * and the phone number down with it. A refusal, a 404 and a thrown read are
 * all "no menu here" — the API itself answers empty for a listing that is not
 * a restaurant and while the `restaurant` flag is off. `React.cache`, so the
 * layout and the menu tab share one round trip.
 */
export const publicMenus = cache(async (businessId: string): Promise<readonly PublicMenu[]> => {
  try {
    const read = await readPublic(
      'GET /restaurants/:id/menus',
      `/restaurants/${encodeURIComponent(businessId)}/menus`,
      PublicMenuListSchema,
    );
    return read === null || isRefused(read) ? [] : read.menus;
  } catch {
    return [];
  }
});

/**
 * What the Order button offers — delivery, takeout, catering — never the
 * provider's reference (the tap is what resolves a link to a URL). The same
 * "empty, never an error" rule, because the action row is on every tab.
 */
export const orderingOptions = cache(
  async (businessId: string): Promise<PublicOrdering['options']> => {
    try {
      const read = await readPublic(
        'GET /restaurants/:id/ordering',
        `/restaurants/${encodeURIComponent(businessId)}/ordering`,
        PublicOrderingSchema,
      );
      return read === null || isRefused(read) ? [] : read.options;
    } catch {
      return [];
    }
  },
);

/* ------------------------------------------------------------- the terms */

/**
 * Whether this restaurant takes bookings here, and on what.
 *
 * `accepting: false` is an ordinary answer, not a refusal — a restaurant that
 * has stopped, or that has never set itself up, is a sentence on the page.
 */
export async function reservationOptions(businessId: string): Promise<Read<ReservationOptions>> {
  return readPublic(
    'GET /restaurants/:id/reservations/options',
    `/restaurants/${encodeURIComponent(businessId)}/reservations/options`,
    ReservationOptionsSchema,
  );
}

/** Every start on one local date a party of this size could book. */
export async function availability(
  businessId: string,
  date: string,
  partySize: number,
): Promise<Read<ReservationAvailability>> {
  const query = new URLSearchParams({ date, partySize: String(partySize) });
  return readPublic(
    'GET /restaurants/:id/reservations/availability',
    `/restaurants/${encodeURIComponent(businessId)}/reservations/availability?${query.toString()}`,
    ReservationAvailabilitySchema,
  );
}

/**
 * What a booking link's code resolves to.
 *
 * No session: the code is the credential, and a dead or switched-off link is
 * the same 404 as one that never existed — which is what keeps a link's code
 * from being an oracle for "does this restaurant exist".
 */
export async function bookingLinkTarget(code: string): Promise<Read<BookingLinkTarget>> {
  return readPublic(
    'GET /restaurants/booking-links/:code',
    `/restaurants/booking-links/${encodeURIComponent(code)}`,
    BookingLinkTargetSchema,
  );
}

/* --------------------------------------------------------- my reservations */

const ReservationListSchema = z
  .object({ items: z.array(ReservationSchema), total: z.int().min(0) })
  .strict();

export async function myReservations(): Promise<
  Read<{ items: readonly Reservation[]; total: number }>
> {
  return readMine('GET /me/reservations', '/me/reservations?limit=50', ReservationListSchema);
}

export async function myReservation(reservationId: string): Promise<Read<Reservation>> {
  return readMine(
    'GET /me/reservations/:id',
    `/me/reservations/${encodeURIComponent(reservationId)}`,
    ReservationSchema,
  );
}

/**
 * The cards this account has already saved with Stripe.
 *
 * Read only when a restaurant's policy asks for a card hold. The reservation
 * names one of these by JEIGER's own id — no card detail ever transits this
 * app, and the only fields here are the ones PCI permits and a person needs to
 * recognise their own card.
 */
const PaymentMethodListSchema = z.object({ items: z.array(PaymentMethodSchema) }).strict();

export async function savedCards(): Promise<Read<readonly PaymentMethod[]>> {
  const result = await readMine(
    'GET /me/billing/payment-methods',
    '/me/billing/payment-methods',
    PaymentMethodListSchema,
  );
  if (result === null || isRefused(result)) return result;
  return result.items;
}

/* --------------------------------------------------------------- the line */

export async function waitlistSummary(businessId: string): Promise<Read<WaitlistSummary>> {
  return readPublic(
    'GET /restaurants/:id/waitlist',
    `/restaurants/${encodeURIComponent(businessId)}/waitlist`,
    WaitlistSummarySchema,
  );
}

const WaitlistListSchema = z.object({ items: z.array(WaitlistPartySchema) }).strict();

export async function myWaitlistParties(): Promise<Read<readonly WaitlistParty[]>> {
  const result = await readMine('GET /me/waitlist', '/me/waitlist', WaitlistListSchema);
  if (result === null || isRefused(result)) return result;
  return result.items;
}

/**
 * My live place in line.
 *
 * Polled by the page rather than pushed (PRD §12 q540): the queue changes when
 * a host acts, not continuously, and a socket per waiting guest would be a
 * connection held open for a number that moves a handful of times an hour.
 */
export async function myWaitlistParty(partyId: string): Promise<Read<WaitlistParty>> {
  return readMine(
    'GET /me/waitlist/:id',
    `/me/waitlist/${encodeURIComponent(partyId)}`,
    WaitlistPartySchema,
  );
}

export type TokenStatus =
  | { readonly kind: 'ok'; readonly party: WaitlistParty }
  /** No such token, or one that has been replaced by a later message. */
  | { readonly kind: 'not_found' };

/**
 * A party's live status, by the link it was texted.
 *
 * No session: the token is the whole credential. It is **re-minted with every
 * message**, so only the newest SMS works — a forwarded older link is
 * `not_found`, which is the same answer a guessed one gets.
 */
export async function waitlistByToken(token: string | undefined): Promise<TokenStatus> {
  if (token === undefined || token.length === 0) return { kind: 'not_found' };

  const query = new URLSearchParams({ t: token });
  try {
    const payload = await apiFetch<unknown>({
      path: `/waitlist/status?${query.toString()}`,
      forward: await forwardedFromHeaders(),
    });
    return { kind: 'ok', party: parse('GET /waitlist/status', WaitlistPartySchema, payload) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    /*
     * Every refusal reads the same. A link that has expired, one that was
     * replaced and one that was never real are all "this link no longer
     * works", because telling them apart would tell somebody holding a
     * guessed token which guesses were close.
     */
    if (error.status >= 400 && error.status < 500) return { kind: 'not_found' };
    throw error;
  }
}
