'use server';

/**
 * The Reservations console's writes (P81b · `RST-1`).
 *
 * ## Every one re-reads `permission.reservation.manage` at this listing
 *
 * `authorise` does it, against `GET /me/businesses` rather than against the
 * page that rendered the form, so a Restaurant Host whose role was changed
 * while they had the book open gets a sentence rather than a raw 403. That is
 * not the authorisation — `RolesGuard` re-asks `RbacService.can` on the call
 * that follows, and the entitlement pipeline runs behind it.
 *
 * ## The forms are drawn unconditionally, and the write answers
 *
 * Half of these routes also carry `@Requires('reservations')` (or `'kiosk'`),
 * and `can()`'s category step needs the listing's categories, which
 * `BusinessCategoryContextGuard` puts on the **write** request alone. So this
 * app cannot know in advance whether a save will be refused at step 3 — the
 * same reason `venue.actions.ts` draws its form unconditionally — and a plan
 * denial arrives as `reason: 'plan'` with the API's own `upgradePath`.
 *
 * Which of them are gated is the API's decision and worth restating, because
 * it is the shape of the whole section: **taking on new work is gated, and
 * clearing what you already have is not.** Pausing, working the book, working
 * the line and revoking a kiosk carry no capability at all, so a restaurant
 * whose plan lapsed can still seat tonight's guests.
 *
 * ## One action per decision, never a `decision` field
 *
 * `POST …/:id/action` does take an action name, because the API's route does —
 * but this module still exposes one exported function per act, so a "No-show"
 * button cannot be re-pointed at "Cancel" by editing the page. The hidden
 * field a browser sends is whatever the browser feels like sending.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  BookingLinkWriteSchema,
  instantOfZoned,
  ReservationFeeViewSchema,
  type BookingLink,
  type BusinessReservation,
  type ReservationArea,
  type ReservationHostActionName,
  type ReservationSettings,
  type ReservationShift,
} from '@jeiger/contracts';

import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { parseAreas, parseHostBooking, parseSettings, parseShifts } from '@/lib/reservation-form';
import {
  readFeeDecisionForm,
  readFeeRefundForm,
  reservationFeePath,
} from '@/lib/reservation-fee-form';
import { businessPath } from '@/lib/routes';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.reservation.manage';

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/reservations`;

/**
 * Not exported: a `'use server'` module may export only async functions, since
 * every export becomes a callable endpoint.
 */
type Write<T> = ActionResult<T>;

/**
 * Every screen in the section draws from the same few reads, and a change to
 * the terms changes what the book offers — so the whole section is
 * revalidated rather than one page. It is nine paths, all cheap — the floor
 * (P97c) offers today's bookings to seat, and its setup names the areas.
 */
function revalidateSection(businessId: string): void {
  for (const segment of [
    '',
    'waitlist',
    'floor',
    'settings',
    'shifts',
    'areas',
    'floor-plans',
    'links',
    'kiosks',
  ]) {
    revalidatePath(businessPath(businessId, `reservations${segment === '' ? '' : `/${segment}`}`));
  }
}

async function call<T>(
  token: string,
  request: { method: 'POST' | 'PUT'; path: string; body: unknown },
): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

/* ---------------------------------------------------------------- the terms */

export async function saveReservationSettings(
  _previous: Write<ReservationSettings> | undefined,
  form: FormData,
): Promise<Write<ReservationSettings>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = parseSettings(form);
  if (!parsed.ok) return parsed.failure;

  try {
    const saved = await call<ReservationSettings>(allowed.auth.token, {
      method: 'PUT',
      path: `${base(businessId)}/settings`,
      body: parsed.data,
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * Stop taking bookings and waitlist parties.
 *
 * Its own action rather than a checkbox on the form above, because the API
 * gives it its own route for a reason: pausing is **never** gated by a plan,
 * and a restaurant must always be able to stop. Routing it through the
 * settings save would put that behind `@Requires('reservations')`.
 */
export async function pauseReservations(
  _previous: Write<ReservationSettings> | undefined,
  form: FormData,
): Promise<Write<ReservationSettings>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  try {
    const saved = await call<ReservationSettings>(allowed.auth.token, {
      method: 'POST',
      path: `${base(businessId)}/settings/pause`,
      body: {},
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function saveShifts(
  _previous: Write<readonly ReservationShift[]> | undefined,
  form: FormData,
): Promise<Write<readonly ReservationShift[]>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = parseShifts(form);
  if (!parsed.ok) return parsed.failure;

  try {
    const saved = await call<readonly ReservationShift[]>(allowed.auth.token, {
      method: 'PUT',
      path: `${base(businessId)}/shifts`,
      body: parsed.data,
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function saveAreas(
  _previous: Write<readonly ReservationArea[]> | undefined,
  form: FormData,
): Promise<Write<readonly ReservationArea[]>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = parseAreas(form);
  if (!parsed.ok) return parsed.failure;

  try {
    const saved = await call<readonly ReservationArea[]>(allowed.auth.token, {
      method: 'PUT',
      path: `${base(businessId)}/areas`,
      body: parsed.data,
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

/* ----------------------------------------------------------- booking links */

export async function createBookingLink(
  _previous: Write<BookingLink> | undefined,
  form: FormData,
): Promise<Write<BookingLink>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = BookingLinkWriteSchema.safeParse({
    label: String(form.get('label') ?? '').trim(),
    source: String(form.get('source') ?? '').trim(),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That booking link could not be created.');

  try {
    const link = await call<BookingLink>(allowed.auth.token, {
      method: 'POST',
      path: `${base(businessId)}/links`,
      body: parsed.data,
    });
    revalidateSection(businessId);
    return success(link);
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * Turn one off, or back on. Never gated by a plan — a restaurant must always
 * be able to stop a link it has posted somewhere it no longer controls.
 */
export async function setBookingLinkActive(
  _previous: Write<readonly BookingLink[]> | undefined,
  form: FormData,
): Promise<Write<readonly BookingLink[]>> {
  const businessId = String(form.get('businessId') ?? '');
  const linkId = String(form.get('linkId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  try {
    const links = await call<readonly BookingLink[]>(allowed.auth.token, {
      method: 'PUT',
      path: `${base(businessId)}/links/${encodeURIComponent(linkId)}`,
      body: { active: form.get('active') === 'on' },
    });
    revalidateSection(businessId);
    return success(links);
  } catch (error) {
    return apiFailure(error);
  }
}

/* ---------------------------------------------------------------- the book */

/**
 * A booking taken by phone or at the door.
 *
 * No notice applies — somebody standing at the host stand is not going to be
 * told the restaurant needs thirty minutes' warning — but the room's shifts,
 * areas and capacity do, so this can be refused `slot_refused` with the field
 * to highlight, exactly as a guest's hold can.
 */
export async function takeBooking(
  _previous: Write<BusinessReservation> | undefined,
  form: FormData,
): Promise<Write<BusinessReservation>> {
  const businessId = String(form.get('businessId') ?? '');
  const timezone = String(form.get('timezone') ?? '').trim();
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = parseHostBooking(form);
  if (!parsed.ok) return parsed.failure;

  const startsAt = instantOf(parsed.data.date, parsed.data.time, timezone);
  if (startsAt === undefined) {
    return failure('That is not a date and time this book recognises.', {
      fieldErrors: [{ path: 'date', code: 'invalid', message: 'Check the date and time.' }],
      code: 'validation_failed',
    });
  }

  try {
    const booking = await call<BusinessReservation>(allowed.auth.token, {
      method: 'POST',
      path: base(businessId),
      body: {
        startsAt: startsAt.toISOString(),
        partySize: parsed.data.partySize,
        areaId: parsed.data.areaId,
        guaranteeArea: parsed.data.guaranteeArea,
        guestName: parsed.data.guestName,
        phone: parsed.data.phone,
        email: parsed.data.email,
        specialRequests: parsed.data.specialRequests,
      },
    });
    revalidateSection(businessId);
    return success(booking);
  } catch (error) {
    return apiFailure(error);
  }
}

/*
 * One exported function per act. See the header: a single action taking the
 * name out of a hidden field would let a page's own JavaScript turn "Seat" into
 * "No-show".
 */

export async function markArrived(
  _previous: Write<BusinessReservation> | undefined,
  form: FormData,
): Promise<Write<BusinessReservation>> {
  return act(form, 'arrive');
}

export async function markSeated(
  _previous: Write<BusinessReservation> | undefined,
  form: FormData,
): Promise<Write<BusinessReservation>> {
  return act(form, 'seat');
}

export async function markCompleted(
  _previous: Write<BusinessReservation> | undefined,
  form: FormData,
): Promise<Write<BusinessReservation>> {
  return act(form, 'complete');
}

export async function markNoShow(
  _previous: Write<BusinessReservation> | undefined,
  form: FormData,
): Promise<Write<BusinessReservation>> {
  return act(form, 'no_show');
}

export async function cancelBooking(
  _previous: Write<BusinessReservation> | undefined,
  form: FormData,
): Promise<Write<BusinessReservation>> {
  return act(form, 'cancel');
}

async function act(
  form: FormData,
  action: ReservationHostActionName,
): Promise<Write<BusinessReservation>> {
  const businessId = String(form.get('businessId') ?? '');
  const reservationId = String(form.get('reservationId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const note = String(form.get('note') ?? '').trim();

  try {
    const booking = await call<BusinessReservation>(allowed.auth.token, {
      method: 'POST',
      path: `${base(businessId)}/${encodeURIComponent(reservationId)}/action`,
      body: { action, note: note.length === 0 ? null : note },
    });
    revalidateSection(businessId);
    return success(booking);
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * A wall clock in the venue's zone as an instant.
 *
 * `undefined` for anything that is not a date and a time; an unknown zone is
 * refused rather than silently treated as UTC, because a booking several hours
 * out is worse than one that would not save.
 */
function instantOf(date: string, time: string, timezone: string): Date | undefined {
  const [year, month, day] = date.split('-').map((part) => Number.parseInt(part, 10));
  const [hour, minute] = time.split(':').map((part) => Number.parseInt(part, 10));
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    [year, month, day, hour, minute].some(Number.isNaN)
  ) {
    return undefined;
  }

  try {
    const at = instantOfZoned(timezone, { year, month, day, hour, minute });
    return Number.isNaN(at.getTime()) ? undefined : at;
  } catch {
    return undefined;
  }
}

/* --------------------------------------------- TASK-330 · a reservation's fee */

/**
 * Charge a no-show or late-cancellation fee in full or in part, or waive it
 * (`POST …/reservations/:id/fee`, `permission.reservation.manage`).
 *
 * The fee is re-read from the API before the form is judged, so the amount box
 * is read in the fee's own currency and capped at what the policy fixed —
 * never at a figure the browser sent. The API judges again under its lock.
 * Lands on the same page with what happened in the address, because the form
 * that made the decision is gone once it stands.
 */
export async function chargeReservationFee(
  _previous: Write<never> | undefined,
  form: FormData,
): Promise<Write<never>> {
  return decideFee(form, 'charge');
}

/** The other answer, its own action: a waiver moves no money and names no amount. */
export async function waiveReservationFee(
  _previous: Write<never> | undefined,
  form: FormData,
): Promise<Write<never>> {
  return decideFee(form, 'waive');
}

async function decideFee(form: FormData, decision: 'charge' | 'waive'): Promise<Write<never>> {
  const businessId = String(form.get('businessId') ?? '');
  const reservationId = String(form.get('reservationId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  if (!z.uuid().safeParse(reservationId).success) {
    return failure('That reservation could not be found.', { code: 'not_found' });
  }

  const path = `${base(businessId)}/${encodeURIComponent(reservationId)}/fee`;
  let outcome: 'charged' | 'declined' | 'pending' | 'waived';
  try {
    const current = ReservationFeeViewSchema.parse(
      await apiFetch<unknown>({
        path,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    if (current.currency === null || current.dueMinor <= 0) {
      return failure('This reservation has no fee to decide.', { code: 'fee_nothing_due' });
    }
    const read = readFeeDecisionForm(form, decision, {
      dueMinor: current.dueMinor,
      currency: current.currency,
    });
    if (!read.ok) {
      return failure('Check the decision.', {
        code: 'validation_failed',
        fieldErrors: read.fieldErrors,
      });
    }
    const after = ReservationFeeViewSchema.parse(
      await call<unknown>(allowed.auth.token, { method: 'POST', path, body: read.input }),
    );
    const made = after.decisions[0];
    outcome =
      made === undefined || made.status === 'waived'
        ? 'waived'
        : made.status === 'succeeded'
          ? 'charged'
          : made.status === 'pending'
            ? 'pending'
            : 'declined';
  } catch (error) {
    if (error instanceof ApiError) {
      const refusal = error.envelope.details?.['refusal'];
      if (typeof refusal === 'string') {
        return failure(error.envelope.message, { code: `fee_${refusal}` });
      }
      // A 5xx arrives with no reason: say what is known, which is that the read decides.
      if (error.status >= 500) {
        return failure(
          'That could not be completed. Open the fee again to see whether anything was charged.',
          {
            code: 'unavailable',
          },
        );
      }
    }
    return apiFailure(error);
  }

  revalidateSection(businessId);
  redirect(reservationFeePath(businessId, reservationId, outcome) as Route);
}

/**
 * Give a charged fee back to the guest, whole
 * (`POST …/reservations/:id/fee/refund`, `permission.reservation.manage`).
 *
 * Its own action, like the other two answers: a Refund button cannot be
 * re-pointed at a charge by editing the page. It sends a reason and nothing
 * else — no amount exists to edit, because a refund is always the whole charge
 * — and the API judges, under its lock, whether this fee can be refunded at
 * all. A second press is refused there rather than refunding twice.
 */
export async function refundReservationFee(
  _previous: Write<never> | undefined,
  form: FormData,
): Promise<Write<never>> {
  const businessId = String(form.get('businessId') ?? '');
  const reservationId = String(form.get('reservationId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  if (!z.uuid().safeParse(reservationId).success) {
    return failure('That reservation could not be found.', { code: 'not_found' });
  }
  const read = readFeeRefundForm(form);
  if (!read.ok) {
    return failure('Check the reason.', {
      code: 'validation_failed',
      fieldErrors: read.fieldErrors,
    });
  }

  let outcome: 'refunded' | 'refund_failed' | 'refund_pending';
  try {
    const after = ReservationFeeViewSchema.parse(
      await call<unknown>(allowed.auth.token, {
        method: 'POST',
        path: `${base(businessId)}/${encodeURIComponent(reservationId)}/fee/refund`,
        body: read.input,
      }),
    );
    // At most one decision is a charge that stands, and the refund is on it.
    const status = after.decisions.find((decision) => decision.refund !== null)?.refund?.status;
    outcome =
      status === 'succeeded'
        ? 'refunded'
        : status === 'failed'
          ? 'refund_failed'
          : 'refund_pending';
  } catch (error) {
    if (error instanceof ApiError) {
      const refusal = error.envelope.details?.['refusal'];
      if (typeof refusal === 'string') {
        return failure(error.envelope.message, { code: `fee_refund_${refusal}` });
      }
      // A 5xx arrives with no reason: say what is known, which is that the read decides.
      if (error.status >= 500) {
        return failure(
          'That could not be completed. Open the fee again to see whether anything was refunded.',
          { code: 'unavailable' },
        );
      }
    }
    return apiFailure(error);
  }

  revalidateSection(businessId);
  redirect(reservationFeePath(businessId, reservationId, outcome) as Route);
}
