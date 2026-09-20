'use server';

/**
 * Holding, confirming, changing and cancelling a table (`RST-1`, feature map
 * §22 row 1 "Consumer"; P81b · TASK-081b).
 *
 * ## A hold, then a confirmation — two acts, because they are two decisions
 *
 * `POST /restaurants/:id/reservations` holds the table for
 * `reservation.hold_minutes` while somebody types their name and number;
 * `POST /me/reservations/:id/confirm` is what actually books it. The gap is
 * deliberate on the API's side — a table nobody confirms comes back — and the
 * consequence here is that the hold's id travels in the URL, so a reload does
 * not silently take a second table.
 *
 * ## The refusals worth telling apart
 *
 * - **`slot_refused`** — that time cannot be booked, with the engine's own
 *   reason (`full`, `area_unavailable`, `closed`, `too_soon`…). The page
 *   re-reads the day's availability, because the honest next step is "here is
 *   what is free now" rather than "try again".
 * - **`hold_expired`** — five minutes passed. The page starts over at the same
 *   date and party, which is what the person was doing.
 * - **`card_required` / `unknown_card`** — the restaurant's policy asks for a
 *   card hold and none was named, or one that is not this account's. The card
 *   step is the fix and the message says so.
 *
 * Every one of them arrives with `code` from the API's `reason`, never from
 * its sentence, which is localised and may be reworded.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  ReservationConfirmSchema,
  ReservationHoldRequestSchema,
  ReservationModifySchema,
  type Reservation,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { MY_RESERVATIONS_PATH, reservationPath, reserveStepPath } from '@/lib/reservation-view';
import { ApiError, apiFetch, type ApiRequest } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in again.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/**
 * The API's refusal, with the pipeline's or the restaurant's own reason as
 * `code`.
 *
 * `details` keeps the scalar facts a page can act on — the slot engine's
 * `refusal`, and the field it is about — so the Reserve page can highlight the
 * area picker rather than printing a sentence under the whole form.
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);

  const details: Record<string, string> = {};
  for (const key of ['refusal', 'field', 'resetsAt']) {
    const value = error.envelope.details?.[key];
    if (typeof value === 'string') details[key] = value;
  }

  return failure(error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.denyReason ?? error.code,
    ...(Object.keys(details).length === 0 ? {} : { details }),
  });
}

async function call<T>(token: string, request: Omit<ApiRequest, 'accessToken'>): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

/**
 * Hold a table while the guest fills in their details.
 *
 * The slot and the party come from the page's own availability read, and the
 * API re-asks the same engine under the venue's lock — so a table taken in the
 * seconds between is `slot_refused` rather than a double booking.
 *
 * **Succeeds by navigating.** The hold's id belongs in the URL: it is what
 * turns the Reserve page from a list of times into a form for one of them, and
 * putting it in component state would lose the table on a reload while the
 * hold went on running. So this `redirect()`s itself rather than returning the
 * booking for a client effect to act on — the P52 rule, whose worked example
 * was an effect unmounted by the re-render it was waiting for.
 */
export async function holdTable(
  _previous: ActionResult<Reservation> | undefined,
  form: FormData,
): Promise<ActionResult<Reservation>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;

  const businessId = field(form, 'businessId') ?? '';
  const slug = field(form, 'slug') ?? '';
  const parsed = ReservationHoldRequestSchema.safeParse({
    startsAt: field(form, 'startsAt') ?? '',
    partySize: Number(field(form, 'partySize') ?? ''),
    areaId: field(form, 'areaId') ?? null,
    guaranteeArea: form.get('guaranteeArea') !== null,
    linkCode: field(form, 'linkCode') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That time could not be held.');

  let held: Reservation;
  try {
    held = await call<Reservation>(allowed.token, {
      method: 'POST',
      path: `/restaurants/${encodeURIComponent(businessId)}/reservations`,
      body: parsed.data,
    });
  } catch (error) {
    return fromApi(error, 'That time could not be held.');
  }

  // Outside the `try`: `redirect()` signals by throwing, and catching it here
  // would turn a successful hold into "that time could not be held".
  redirect(
    reserveStepPath(slug, {
      date: field(form, 'date'),
      partySize: parsed.data.partySize,
      hold: held.id,
      ...(parsed.data.linkCode === null ? {} : { linkCode: parsed.data.linkCode }),
    }),
  );
}

/** Confirm a held table with the guest's details, and a card if the policy asks. */
export async function confirmReservation(
  _previous: ActionResult<Reservation> | undefined,
  form: FormData,
): Promise<ActionResult<Reservation>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;

  const reservationId = field(form, 'reservationId') ?? '';
  const parsed = ReservationConfirmSchema.safeParse({
    guestName: field(form, 'guestName') ?? '',
    phone: field(form, 'phone') ?? '',
    email: field(form, 'email') ?? null,
    specialRequests: field(form, 'specialRequests') ?? null,
    paymentMethodId: field(form, 'paymentMethodId') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That booking could not be confirmed.');

  let booking: Reservation;
  try {
    booking = await call<Reservation>(allowed.token, {
      method: 'POST',
      path: `/me/reservations/${encodeURIComponent(reservationId)}/confirm`,
      body: parsed.data,
    });
  } catch (error) {
    return fromApi(error, 'That booking could not be confirmed.');
  }

  revalidatePath(MY_RESERVATIONS_PATH);
  revalidatePath(reservationPath(booking.id));
  // The booking's own page is what a confirmed table looks like, and it is
  // what the guest's confirmation message links to. `?booked=1` is a closed
  // value the page checks against a literal, never rendered.
  redirect(`${reservationPath(booking.id)}?booked=1`);
}

/** Change a confirmed booking's time, party size or area. */
export async function modifyReservation(
  _previous: ActionResult<Reservation> | undefined,
  form: FormData,
): Promise<ActionResult<Reservation>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;

  const reservationId = field(form, 'reservationId') ?? '';
  const startsAt = field(form, 'startsAt');
  const partySize = field(form, 'partySize');
  const requests = form.get('specialRequests');

  const parsed = ReservationModifySchema.safeParse({
    ...(startsAt === undefined ? {} : { startsAt }),
    ...(partySize === undefined ? {} : { partySize: Number(partySize) }),
    // An empty textarea is "clear it", which is a change; an absent field is
    // "leave it", which is not. The two have to stay distinguishable.
    ...(requests === null ? {} : { specialRequests: String(requests).trim() || null }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That booking could not be changed.');

  let booking: Reservation;
  try {
    booking = await call<Reservation>(allowed.token, {
      method: 'PATCH',
      path: `/me/reservations/${encodeURIComponent(reservationId)}`,
      body: parsed.data,
    });
  } catch (error) {
    return fromApi(error, 'That booking could not be changed.');
  }

  revalidatePath(MY_RESERVATIONS_PATH);
  revalidatePath(reservationPath(booking.id));
  return success(booking);
}

/**
 * Cancel my booking.
 *
 * Carries no capability at either end: nobody may be kept in a booking by a
 * plan. Inside the policy's free window it costs nothing; after it, the fee
 * the policy fixed at confirmation is **recorded** on the row — JEIGER does
 * not charge it (PRD §12 q537), and the page says so rather than implying a
 * card has been taken.
 */
export async function cancelReservation(
  _previous: ActionResult<Reservation> | undefined,
  form: FormData,
): Promise<ActionResult<Reservation>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;

  const reservationId = field(form, 'reservationId') ?? '';

  let booking: Reservation;
  try {
    booking = await call<Reservation>(allowed.token, {
      method: 'POST',
      path: `/me/reservations/${encodeURIComponent(reservationId)}/cancel`,
      body: {},
    });
  } catch (error) {
    return fromApi(error, 'That booking could not be cancelled.');
  }

  revalidatePath(MY_RESERVATIONS_PATH);
  revalidatePath(reservationPath(booking.id));
  return success(booking);
}
