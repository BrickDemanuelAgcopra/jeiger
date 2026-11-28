'use server';

/**
 * PDD §8.5's three decisions: Accept, Decline, Propose time (`RST-4`, P54).
 *
 * ## The permission here is the reservation one, not the inbox one
 *
 * `POST …/venue-bookings/:id/{accept,decline,propose-time}` carries
 * `@RequiresPermission('permission.reservation.manage')` *and*
 * `@Requires('venue.book')`. The first is re-read here before the write, so
 * somebody whose role was changed while they had the page open gets a sentence
 * rather than a raw 403; the second can only be answered by the API, because
 * `can()`'s category step needs the listing's categories and
 * `BusinessCategoryContextGuard` puts them on the *write* request alone — the
 * same reason `venue.actions.ts` draws its form unconditionally.
 *
 * This is why the thread page can hold a Venue request card that a Customer
 * Service account reads and cannot answer: the inbox permission gets them the
 * thread, and this one gets them the buttons.
 *
 * ## Three refusals worth telling apart
 *
 * - **`capacity`** — the only one that is *about the booking*. The API's
 *   `details` carry `capacity`, `held` and `partySize`, so the sentence can say
 *   what is actually in the way rather than "conflict". It is a 409 and not a
 *   validation error because nothing the person typed was wrong.
 * - **`illegal_transition`** — somebody else answered first, or this one was
 *   already answered and the page is stale. Re-reading is the fix, so the copy
 *   says so.
 * - **`not_bookable`** — the listing has stopped being a venue. Different from
 *   a plan denial, which arrives as `reason: 'plan'` with the API's own
 *   `upgradePath`.
 *
 * ## Revalidating both screens
 *
 * The same booking is drawn in the Bookings queue, in the calendar, on its own
 * page and on its inbox thread. A decision changes all four, so all four are
 * revalidated: a venue that accepted from the thread and then opened the
 * calendar must not see the request still waiting.
 */

import { refresh, revalidatePath } from 'next/cache';
import {
  VENUE_EXTENSION_REFUSALS,
  VenueBookingAcceptSchema,
  VenueBookingExtendWriteSchema,
  VenueBookingNoteSchema,
  VenueBookingProposeTimeSchema,
  VenueRainCheckClosureResultSchema,
  VenueRainCheckSchema,
  instantOfZoned,
  type VenueBooking,
  type VenueExtensionRefusal,
  type VenueRainCheckClosureResult,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { businessPath } from '@/lib/routes';
import { apiFetch, ApiError } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { parseVenueQuoteForm } from '@/lib/venue-quote-form';
import {
  parseRainCheckClosureForm,
  parseRainCheckIssueForm,
  parseRainCheckRedeemForm,
} from '@/lib/venue-rain-check-form';

const DECIDE = 'permission.reservation.manage';

/**
 * Not exported: a `'use server'` module may export only async functions, since
 * every export becomes a callable endpoint. The components that render these
 * results spell the same shape out of `ActionResult` themselves.
 */
type BookingActionResult = ActionResult<{ status: VenueBooking['status'] }>;

/*
 * One action per decision rather than one taking a `decision` field, because a
 * form's hidden field is whatever the browser sends: three endpoints means a
 * "Decline" button cannot be re-pointed at "Accept" by editing the page. The
 * three share everything below the first line.
 */

export async function acceptBookingAction(
  _previous: BookingActionResult | undefined,
  form: FormData,
): Promise<BookingActionResult> {
  return decide(form, 'accept');
}

export async function declineBookingAction(
  _previous: BookingActionResult | undefined,
  form: FormData,
): Promise<BookingActionResult> {
  return decide(form, 'decline');
}

export async function proposeTimeBookingAction(
  _previous: BookingActionResult | undefined,
  form: FormData,
): Promise<BookingActionResult> {
  return decide(form, 'propose_time');
}

const PATHS = {
  accept: 'accept',
  decline: 'decline',
  propose_time: 'propose-time',
} as const;

async function decide(form: FormData, decision: keyof typeof PATHS): Promise<BookingActionResult> {
  const businessId = String(form.get('businessId') ?? '');
  const bookingId = String(form.get('bookingId') ?? '');
  const conversationId = String(form.get('conversationId') ?? '');

  const allowed = await authorise(form, businessId, DECIDE);
  if (!allowed.ok) return allowed;

  const parsedBody = decision === 'propose_time' ? parseProposal(form) : parseNote(form);
  if (!parsedBody.ok) return parsedBody;
  // TASK-241a follow-up: the courts the venue ticked; none ticked is "the first free ones".
  const unitIds = decision === 'accept' ? form.getAll('unitId').map(String) : [];
  const accept = VenueBookingAcceptSchema.safeParse({
    ...parsedBody.data,
    ...(unitIds.length === 0 ? {} : { unitIds }),
  });
  if (decision === 'accept' && !accept.success) {
    return failure('Those courts could not be read. Please choose again.');
  }
  const body = decision === 'accept' && accept.success ? success(accept.data) : parsedBody;

  let updated: VenueBooking;
  try {
    updated = await apiFetch<VenueBooking>({
      method: 'POST',
      path:
        `/businesses/${encodeURIComponent(businessId)}` +
        `/venue-bookings/${encodeURIComponent(bookingId)}/${PATHS[decision]}`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return bookingFailure(error);
  }

  revalidatePath(businessPath(businessId, 'bookings'));
  revalidatePath(businessPath(businessId, `bookings/${bookingId}`));
  revalidatePath(businessPath(businessId, 'inbox'));
  if (conversationId.length > 0) {
    revalidatePath(businessPath(businessId, `inbox/${conversationId}`));
  }
  return success({ status: updated.status });
}

/**
 * The optional note, shared by all three.
 *
 * An empty textarea is *absent*, not an empty string: the schema's `min(1)`
 * would otherwise reject the ordinary case of accepting without saying
 * anything.
 */
function parseNote(form: FormData): ActionResult<{ notes?: string }> {
  const raw = String(form.get('notes') ?? '').trim();
  const parsed = VenueBookingNoteSchema.safeParse(raw.length === 0 ? {} : { notes: raw });
  if (!parsed.success) return fromZod(parsed.error, 'That note could not be sent.');
  return success(parsed.data);
}

/**
 * The proposed slot, from a date, a time and a length in minutes.
 *
 * Three controls rather than two instants because that is how somebody thinks
 * about it — "the same Friday, an hour later, still two hours" — and because a
 * `datetime-local` pair gives two chances to typo an end before its start. The
 * values are read as the **venue's** wall clock: the hidden `timezone` field is
 * the listing's own, rendered by the server, never the browser's.
 */
function parseProposal(
  form: FormData,
): ActionResult<{ slot: { start: string; end: string }; notes?: string }> {
  const date = String(form.get('date') ?? '').trim();
  const time = String(form.get('time') ?? '').trim();
  const durationRaw = String(form.get('durationMin') ?? '').trim();
  const timezone = String(form.get('timezone') ?? '').trim();

  const missing: { path: string; code: string; message: string }[] = [];
  if (date.length === 0) missing.push({ path: 'date', code: 'required', message: 'Required.' });
  if (time.length === 0) missing.push({ path: 'time', code: 'required', message: 'Required.' });
  const duration = Number(durationRaw);
  if (!Number.isInteger(duration) || duration <= 0) {
    missing.push({
      path: 'durationMin',
      code: 'invalid',
      message: 'How many minutes? A whole number above zero.',
    });
  }
  if (missing.length > 0) {
    return failure('That proposed time is not complete.', {
      fieldErrors: missing,
      code: 'validation_failed',
    });
  }

  const start = instantOf(date, time, timezone);
  if (start === undefined) {
    return failure('That is not a date and time this calendar recognises.', {
      fieldErrors: [{ path: 'date', code: 'invalid', message: 'Check the date and time.' }],
      code: 'validation_failed',
    });
  }

  const note = String(form.get('notes') ?? '').trim();
  const parsed = VenueBookingProposeTimeSchema.safeParse({
    slot: {
      start: start.toISOString(),
      end: new Date(start.getTime() + duration * 60_000).toISOString(),
    },
    ...(note.length === 0 ? {} : { notes: note }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That proposed time could not be sent.');
  return success(parsed.data);
}

/**
 * A wall-clock date and time in a named zone, as an instant.
 *
 * `Intl.DateTimeFormat` gives the zone's offset at a candidate instant, and two
 * passes settle it — the same solve `instantOfZoned` does in `@jeiger/contracts`.
 * It is repeated here rather than imported because that helper takes numeric
 * parts and this takes two strings off a form; the arithmetic is one call.
 */
function instantOf(date: string, time: string, timezone: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  const clock = /^(\d{2}):(\d{2})$/u.exec(time);
  if (match === null || clock === null) return undefined;
  if (timezone.length === 0) return undefined;

  const [, year, month, day] = match.map(Number) as [number, number, number, number];
  const [, hour, minute] = clock.map(Number) as [number, number, number];

  /*
   * Wrapped, because `Intl.DateTimeFormat` throws a `RangeError` on a zone it
   * does not know — and a throw out of a Server Action reaches the browser as
   * an opaque "an error occurred", which is the one failure a console must not
   * have.
   */
  try {
    const instant = instantOfZoned(timezone, { year, month, day, hour, minute });
    return Number.isNaN(instant.getTime()) ? undefined : instant;
  } catch {
    return undefined;
  }
}

/** The API's refusals, in the venue's own words. */
function bookingFailure(error: unknown): ActionResult<never> {
  if (error instanceof ApiError) {
    const details = error.envelope.details ?? {};
    const reason = typeof details['reason'] === 'string' ? details['reason'] : undefined;

    if (reason === 'capacity') {
      const capacity = numberOf(details['capacity']);
      const held = numberOf(details['held']);
      const party = numberOf(details['partySize']);
      if (capacity !== undefined && held !== undefined && party !== undefined) {
        return failure(
          `Accepting this would put ${held + party} people in a venue for ${capacity}: ` +
            `${held} places are already held for an overlapping booking and this party is ${party}. ` +
            `Decline it, or propose a time when the room is free.`,
          { code: 'capacity' },
        );
      }
      return failure(error.envelope.message, { code: 'capacity' });
    }

    if (reason === 'illegal_transition') {
      return failure(
        'This request has already been answered — by a colleague, or by the event changing. ' +
          'Reload the page to see where it stands.',
        { code: 'illegal_transition' },
      );
    }

    if (reason === 'not_bookable') {
      return failure(
        'This listing is not a bookable venue at the moment, so nothing can be accepted. ' +
          'Check the Venue section.',
        { code: 'not_bookable' },
      );
    }
  }
  return apiFailure(error);
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/*
 * --------------------------------------- outings and parties (TASK-243e, RST-4)
 */

/**
 * Quote a request: lines, deposit, dates and a cancellation schedule. Prices
 * are read in the currency and dates in the zone re-read from the API, never a
 * hidden field the browser could change. A new quote replaces one already sent.
 */
export async function sendQuoteAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const bookingId = String(form.get('bookingId') ?? '');
  const allowed = await authorise(form, businessId, DECIDE);
  if (!allowed.ok) return allowed;
  try {
    const detail = await apiFetch<{
      venuePricing?: { currency?: unknown } | null;
      timezone?: string | null;
    }>({
      method: 'GET',
      path: `/businesses/${encodeURIComponent(businessId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const currency = detail.venuePricing?.currency;
    if (typeof currency !== 'string' || currency.length !== 3) {
      return failure('Set the venue’s pricing currency on the Venue page before sending a quote.');
    }
    if (typeof detail.timezone !== 'string') {
      return failure('Set the listing’s time zone on the Hours page before sending a quote.');
    }
    const read = parseVenueQuoteForm(form, currency, detail.timezone);
    if (!read.ok) {
      return failure('Some of the quote needs attention.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    await apiFetch<unknown>({
      method: 'POST',
      path:
        `/businesses/${encodeURIComponent(businessId)}` +
        `/venue-bookings/${encodeURIComponent(bookingId)}/quote`,
      body: read.write,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return bookingFailure(error);
  }
  revalidatePath(businessPath(businessId, `bookings/${bookingId}`));
  refresh();
  return success(null);
}

/*
 * ------------------------------- rain checks and lost time (TASK-243f, RST-7)
 */

/** The venue's currency and zone, re-read from the API: never a hidden field. */
async function venueTerms(
  businessId: string,
  token: string,
): Promise<{ currency: string | null; timezone: string | null }> {
  const detail = await apiFetch<{
    venuePricing?: { currency?: unknown } | null;
    timezone?: string | null;
  }>({
    method: 'GET',
    path: `/businesses/${encodeURIComponent(businessId)}`,
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
  const currency = detail.venuePricing?.currency;
  return {
    currency: typeof currency === 'string' && currency.length === 3 ? currency : null,
    timezone: typeof detail.timezone === 'string' ? detail.timezone : null,
  };
}

const NO_ZONE = 'Set the listing’s time zone on the Hours page before issuing rain checks.';

/** Issue a rain check or a lost-time credit for this booking. */
export async function issueRainCheckAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const bookingId = String(form.get('bookingId') ?? '');
  const allowed = await authorise(form, businessId, DECIDE);
  if (!allowed.ok) return allowed;
  try {
    const terms = await venueTerms(businessId, allowed.auth.token);
    if (terms.timezone === null) return failure(NO_ZONE);
    const read = parseRainCheckIssueForm(form, terms.currency, terms.timezone);
    if (!read.ok) {
      return failure('Some of the rain check needs attention.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    await apiFetch<unknown>({
      method: 'POST',
      path:
        `/businesses/${encodeURIComponent(businessId)}` +
        `/venue-bookings/${encodeURIComponent(bookingId)}/rain-check`,
      body: read.write,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return bookingFailure(error);
  }
  revalidatePath(businessPath(businessId, `bookings/${bookingId}`));
  refresh();
  return success(null);
}

/** Spend some of a check on this booking; its unit and currency are re-read from the API. */
export async function redeemRainCheckAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const bookingId = String(form.get('bookingId') ?? '');
  const rainCheckId = String(form.get('rainCheckId') ?? '');
  const allowed = await authorise(form, businessId, DECIDE);
  if (!allowed.ok) return allowed;
  try {
    const checks = VenueRainCheckSchema.array().parse(
      await apiFetch<unknown>({
        method: 'GET',
        path:
          `/businesses/${encodeURIComponent(businessId)}/venue-rain-checks` +
          `?bookingId=${encodeURIComponent(bookingId)}`,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    const check = checks.find((one) => one.id === rainCheckId);
    if (check === undefined) return failure('That rain check is not one this booking can use.');
    const read = parseRainCheckRedeemForm(form, bookingId, check.unit, check.currency);
    if (!read.ok) {
      return failure('Say how much to use.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    await apiFetch<unknown>({
      method: 'POST',
      path:
        `/businesses/${encodeURIComponent(businessId)}` +
        `/venue-rain-checks/${encodeURIComponent(rainCheckId)}/redeem`,
      body: read.write,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return bookingFailure(error);
  }
  revalidatePath(businessPath(businessId, `bookings/${bookingId}`));
  refresh();
  return success(null);
}

/** A closure: a rain check for every booking standing in the window. */
export async function closureRainChecksAction(
  _previous: ActionResult<VenueRainCheckClosureResult> | undefined,
  form: FormData,
): Promise<ActionResult<VenueRainCheckClosureResult>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, DECIDE);
  if (!allowed.ok) return allowed;
  let result: VenueRainCheckClosureResult;
  try {
    const terms = await venueTerms(businessId, allowed.auth.token);
    if (terms.timezone === null) return failure(NO_ZONE);
    const read = parseRainCheckClosureForm(form, terms.timezone);
    if (!read.ok) {
      return failure('Some of the closure needs attention.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    result = VenueRainCheckClosureResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/businesses/${encodeURIComponent(businessId)}/venue-rain-checks/closure`,
        body: read.write,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return bookingFailure(error);
  }
  revalidatePath(businessPath(businessId, 'bookings'));
  return success(result);
}

/*
 * ------------------------------------------ session extensions (TASK-243o, RST-6)
 */

/**
 * Extend an accepted lane or court booking by the minutes typed. The API
 * decides whether the same units are free for the extra time, turnaround
 * included; each refusal comes back as its `reason` code for the panel to
 * word (`extension.refusal.*`), never the API's English.
 */
export async function extendBookingAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const bookingId = String(form.get('bookingId') ?? '');
  const allowed = await authorise(form, businessId, DECIDE);
  if (!allowed.ok) return allowed;

  const raw = String(form.get('minutes') ?? '').trim();
  const parsed = VenueBookingExtendWriteSchema.safeParse({
    minutes: raw.length === 0 ? Number.NaN : Number(raw),
  });
  if (!parsed.success) {
    return failure('How many minutes? Five to 240, in steps of five.', {
      fieldErrors: [
        { path: 'minutes', code: 'invalid', message: 'Five to 240 minutes, in steps of five.' },
      ],
      code: 'validation_failed',
    });
  }
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path:
        `/businesses/${encodeURIComponent(businessId)}` +
        `/venue-bookings/${encodeURIComponent(bookingId)}/extensions`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      const reason = error.envelope.details?.['reason'];
      if (typeof reason === 'string' && isExtensionRefusal(reason)) {
        return failure(error.envelope.message, { code: reason });
      }
    }
    return bookingFailure(error);
  }
  revalidatePath(businessPath(businessId, 'bookings'));
  revalidatePath(businessPath(businessId, `bookings/${bookingId}`));
  refresh();
  return success(null);
}

function isExtensionRefusal(reason: string): reason is VenueExtensionRefusal {
  return (VENUE_EXTENSION_REFUSALS as readonly string[]).includes(reason);
}
