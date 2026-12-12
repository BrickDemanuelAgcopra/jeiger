'use server';

/**
 * The venue block (`BIZ-4`, feature map §7).
 *
 * ## Two gates, and they refuse different things
 *
 * `PUT /businesses/:id/venue` carries both
 * `@RequiresPermission('permission.business.edit', { scopeParam })` — *may this
 * person* — and `@Requires('venue.book')` — *may this listing*. The second runs
 * the `can()` pipeline, whose step 3 asks the category registry whether a
 * business of this kind can be a venue at all: a dentist marking itself a venue
 * is refused with `reason: 'mode'`, and no code in this app knows what a
 * dentist is.
 *
 * The screen renders the refusals differently because they have different
 * answers: a missing permission is "ask your owner", an ineligible category is
 * "this is not available for businesses like yours", and a plan denial is an
 * upgrade prompt.
 *
 * **They can only arrive here, not on the page.** `GET /me/can` has no
 * `categoryIds` — `BusinessCategoryContextGuard` puts them on the *write*
 * request and nowhere else — so a client-side `<Gate>` on `venue.book` would
 * resolve `mode` for every listing the moment any eligibility rule exists. The
 * venue page therefore always draws the form; see its header.
 *
 * ## Turning it off clears the numbers
 *
 * The API nulls capacity, pricing and availability when the capability goes
 * off, rather than leaving a stale price list that reappears the next time
 * somebody ticks the box. The form therefore does not need to send them, and
 * deliberately does not: a hidden field carrying last month's prices into an
 * "off" request is how they come back.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  fieldErrorsFromZod,
  VenueLayoutWriteSchema,
  VenueModeWriteSchema,
  VenueOffersViewSchema,
  VenueOffersWriteSchema,
  VenueTeeSheetViewSchema,
  type FieldError,
  type VenueOffersView,
  VenuePaymentDecisionWriteSchema,
  VenuePaymentProfileWriteSchema,
  instantOfZoned,
  parsePrintedPrice,
  venueBookingReferencePrefix,
  VenueBlockWriteSchema,
  VenueBookingLookupSchema,
  VenuePromoListSchema,
  VenuePromoWriteSchema,
  VenueUnitDetailsWriteSchema,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  parseVenueForm,
  parseVenueOffersForm,
  VenueFormSchema,
  venueOfferControlOf,
} from '@/lib/venue-form';
import { parseTeeBlockForm, parseTeeSheetForm } from '@/lib/tee-sheet-form';
import { parseVenueExtrasForm } from '@/lib/venue-extras-form';
import { parseVenuePricingForm } from '@/lib/venue-pricing-form';

const EDIT = 'permission.business.edit';

export async function setVenueAction(
  _previous: ActionResult<{ venueCapable: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ venueCapable: boolean }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = VenueFormSchema.safeParse(parseVenueForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That venue block could not be saved.');

  try {
    const updated = await apiFetch<{ venueCapable: boolean }>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(businessPath(businessId, 'venue'));
    // The overview's badge row and the header's both read this.
    revalidatePath(businessPath(businessId));
    return success({ venueCapable: updated.venueCapable });
  } catch (error) {
    return venueRefusal(error);
  }
}

/**
 * A `can()` refusal on the venue switch, worded by its step. The API's own
 * sentence is the same for every step ("You do not have access to this
 * capability."), which on prod told a new venue nothing (2026-11-22).
 */
function venueRefusal(error: unknown): ActionResult<never> {
  if (error instanceof ApiError && error.status === 403) {
    const reason = error.denyReason;
    if (reason === 'plan') {
      return failure(
        "Your business's plan does not include taking venue bookings. Choose a plan that does under Billing.",
        { code: 'forbidden' },
      );
    }
    if (reason === 'mode') {
      return failure('Businesses in this category cannot be listed as venues.', {
        code: 'forbidden',
      });
    }
    if (reason === 'flag' || reason === 'geo') {
      return failure('Venue bookings are not open where this business is yet.', {
        code: 'forbidden',
      });
    }
  }
  return apiFailure(error);
}

/**
 * What the venue offers (TASK-240, BIZ-8): the whole set of venue types, with
 * units and facility answers, replaced in one `PUT`.
 *
 * The field lists are re-read from the API here rather than trusted from the
 * page that drew the form, so a field an administrator added since is asked
 * for. Every refusal — this parser's, the schema's, the API's — comes back
 * named by **control** (`type.<id>.detail.surface`), because the API answers
 * by index and the form is a set of cards, not a list. The flag
 * (`venue_types`), an ineligible category (`reason: 'mode'`) and a listing
 * that is not yet a venue are the API's refusals, shown as its own sentence.
 */
export async function setVenueTypesAction(
  _previous: ActionResult<{ count: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ count: number }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const path = `/businesses/${encodeURIComponent(businessId)}/venue-types`;
  const forward = await forwardedFromHeaders();

  let available: VenueOffersView['available'];
  let currency: string | null = null;
  try {
    const [rawView, rawListing] = await Promise.all([
      apiFetch<unknown>({ path, accessToken: allowed.auth.token, forward }),
      // TASK-241d: a court price is read in the venue's own currency, re-read
      // here rather than trusted from the page.
      apiFetch<{ venuePricing?: { currency?: unknown } | null }>({
        path: `/businesses/${encodeURIComponent(businessId)}`,
        accessToken: allowed.auth.token,
        forward,
      }),
    ]);
    const view = VenueOffersViewSchema.safeParse(rawView);
    if (!view.success) return failure('The venue types could not be read. Please try again.');
    available = view.data.available;
    const found = rawListing.venuePricing?.currency;
    currency = typeof found === 'string' ? found : null;
  } catch (error) {
    return apiFailure(error);
  }

  const parsed = parseVenueOffersForm(form, available, currency);
  const controlOf = (error: FieldError): FieldError => ({
    ...error,
    path: venueOfferControlOf(error.path, parsed.order),
  });

  const body = VenueOffersWriteSchema.safeParse(parsed.body);
  if (!body.success || parsed.problems.length > 0) {
    const schemaErrors = body.success ? [] : fieldErrorsFromZod(body.error).map(controlOf);
    return failure('Some venue type details need attention.', {
      fieldErrors: [...parsed.problems, ...schemaErrors],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path,
      body: body.data,
      accessToken: allowed.auth.token,
      forward,
    });
  } catch (error) {
    const refused = apiFailure(error);
    return refused.ok
      ? refused
      : failure(refused.message, {
          fieldErrors: refused.fieldErrors.map(controlOf),
          ...(refused.code === undefined ? {} : { code: refused.code }),
        });
  }

  revalidatePath(businessPath(businessId, 'venue'));
  return success({ count: body.data.items.length });
}

/**
 * TASK-241b (`RST-5`, ADR-180 §1): the venue's spaces and units, replaced whole.
 *
 * The editor posts its tree as one JSON field (`layout`), parsed here with the
 * same contracts schema the API applies, so a cell outside its space or a unit on
 * a missing space is named before any request. The flag (`venue_shared_space`)
 * and the venue's own rows (a type it does not offer) are the API's refusals.
 */
export async function setVenueLayoutAction(
  _previous: ActionResult<{ units: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ units: number }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get('layout') ?? ''));
  } catch {
    return failure('The layout could not be read. Please try again.');
  }
  const body = VenueLayoutWriteSchema.safeParse(raw);
  if (!body.success) {
    return failure('Some courts or spaces need attention.', {
      fieldErrors: fieldErrorsFromZod(body.error),
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-spaces`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  // The editor is keyed on the units it holds, so the save's new ids remount
  // it; the outcome rides the URL (a closed value) instead of a "Saved." line
  // the remount would drop.
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=layout` as Route);
}

/**
 * TASK-241f (`BIZ-10`, ADR-180 §6): mark the listing a bookable venue or a
 * location-only place, which no request, hold or payment ever reaches. The
 * flag (`venue_location_only`) is the API's refusal.
 */
export async function setVenueModeAction(
  _previous: ActionResult<{ mode: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ mode: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  const body = VenueModeWriteSchema.safeParse({ mode: form.get('mode') });
  if (!body.success) return failure('Choose how the listing takes events.');
  try {
    const saved = await apiFetch<{ mode: string }>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-mode`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(businessPath(businessId, 'venue'));
    return success({ mode: saved.mode });
  } catch (error) {
    return apiFailure(error);
  }
}

/*
 * ------------------------------------------- golf tee sheets (TASK-243c, RST-7)
 */

/** What the action needs of the listing: the pricing currency the API owns. */
async function venueCurrencyOf(businessId: string, token: string): Promise<string | null> {
  const detail = await apiFetch<{ venuePricing?: { currency?: unknown } | null }>({
    method: 'GET',
    path: `/businesses/${encodeURIComponent(businessId)}`,
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
  const currency = detail.venuePricing?.currency;
  return typeof currency === 'string' && currency.length === 3 ? currency : null;
}

function teeSheetPath(businessId: string, venueTypeId: string): string {
  return `/businesses/${encodeURIComponent(businessId)}/tee-sheets/${encodeURIComponent(venueTypeId)}`;
}

/** Save a golf offer's tee sheet; prices are read in the currency re-read from the API. */
export async function setTeeSheetAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const venueTypeId = String(form.get('venueTypeId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  try {
    const currency = await venueCurrencyOf(businessId, allowed.auth.token);
    const read = parseTeeSheetForm(form, currency);
    if (!read.ok) {
      return failure('Some of the tee sheet needs attention.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    await apiFetch<unknown>({
      method: 'PUT',
      path: teeSheetPath(businessId, venueTypeId),
      body: read.sheet,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  return success(null);
}

/** Close the tee times in a span, written as the listing's wall clock (zone re-read from the API). */
export async function addTeeBlockAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const venueTypeId = String(form.get('venueTypeId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  try {
    const view = VenueTeeSheetViewSchema.parse(
      await apiFetch<unknown>({
        method: 'GET',
        path: teeSheetPath(businessId, venueTypeId),
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    if (view.timezone === null) {
      return failure('Set the listing’s time zone on the Hours page before adding a block.');
    }
    const read = parseTeeBlockForm(form, view.timezone);
    if (!read.ok) {
      return failure('The block needs attention.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    await apiFetch<unknown>({
      method: 'POST',
      path: `${teeSheetPath(businessId, venueTypeId)}/blocks`,
      body: read.block,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=teeBlock` as Route);
}

/** Reopen the tee times a block closed. */
export async function removeTeeBlockAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const venueTypeId = String(form.get('venueTypeId') ?? '');
  const blockId = String(form.get('blockId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `${teeSheetPath(businessId, venueTypeId)}/blocks/${encodeURIComponent(blockId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=teeBlock` as Route);
}

/*
 * ----------------------------------- priced extras with stock (TASK-243d, RST-6/7)
 */

/** Save an offer's extras; prices are read in the currency re-read from the API. */
export async function setVenueExtrasAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const venueTypeId = String(form.get('venueTypeId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  try {
    const currency = await venueCurrencyOf(businessId, allowed.auth.token);
    const read = parseVenueExtrasForm(form, currency);
    if (!read.ok) {
      return failure('Some of the extras need attention.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-extras/${encodeURIComponent(venueTypeId)}`,
      body: read.write,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=extras` as Route);
}

/*
 * ------------------------------------- dynamic venue pricing (TASK-243p, RST-6/7)
 */

/** Save an offer's rates and demand tiers; prices are read in the currency re-read from the API. */
export async function setVenuePricingAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const venueTypeId = String(form.get('venueTypeId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  try {
    const currency = await venueCurrencyOf(businessId, allowed.auth.token);
    const read = parseVenuePricingForm(form, currency);
    if (!read.ok) {
      return failure('Some of the rates need attention.', {
        fieldErrors: read.fieldErrors,
        code: 'validation_failed',
      });
    }
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-pricing/${encodeURIComponent(venueTypeId)}`,
      body: read.write,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=pricing` as Route);
}

/*
 * ------------------------------------------- payment by QR (TASK-282, EVT-26)
 */

const RESERVATIONS = 'permission.reservation.manage';

/** Save how organizers pay this venue by QR: the QR, the account name, the wallet, instructions. */
export async function setVenuePaymentProfileAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  const qr = String(form.get('qrMediaId') ?? '').trim();
  const instructions = String(form.get('instructions') ?? '').trim();
  const body = VenuePaymentProfileWriteSchema.safeParse({
    active: form.get('active') === 'on',
    qrMediaId: qr === '' ? null : qr,
    accountName: String(form.get('accountName') ?? ''),
    wallet: String(form.get('wallet') ?? ''),
    instructions: instructions === '' ? null : instructions,
  });
  if (!body.success) return fromZod(body.error, 'Check the payment details.');
  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-payment-profile`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(businessPath(businessId, 'venue'));
    return success(null);
  } catch (error) {
    return apiFailure(error);
  }
}

/** The venue's one answer to an organizer's QR payment proof. */
export async function decideVenuePaymentAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const bookingId = String(form.get('bookingId') ?? '');
  const allowed = await authorise(form, businessId, RESERVATIONS);
  if (!allowed.ok) return allowed;
  const body = VenuePaymentDecisionWriteSchema.safeParse({ outcome: form.get('outcome') });
  if (!body.success || !/^[0-9a-f-]{36}$/iu.test(bookingId)) {
    return failure('Choose received or not received.');
  }
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}/payment`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(`/b/${businessId}/bookings/${bookingId}`);
  redirect(`/b/${businessId}/bookings/${bookingId}?done=payment` as Route);
}

/* ---------------------------------------------- the venue's desk (TASK-284–289) */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** `YYYY-MM-DD` and `HH:mm` in the venue's own zone as an instant, or `null`. */
function zonedInstant(timezone: string, date: string, time: string): string | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  const clock = /^(\d{2}):(\d{2})$/u.exec(time);
  if (day === null || clock === null) return null;
  return instantOfZoned(timezone, {
    year: Number(day[1]),
    month: Number(day[2]),
    day: Number(day[3]),
    hour: Number(clock[1]),
    minute: Number(clock[2]),
  }).toISOString();
}

/** The listing's own zone, re-read from the API (never a zone the form sent). */
async function zoneOf(businessId: string, token: string): Promise<string | null> {
  try {
    const detail = await apiFetch<{ timezone?: unknown }>({
      method: 'GET',
      path: `/businesses/${encodeURIComponent(businessId)}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return typeof detail.timezone === 'string' ? detail.timezone : null;
  } catch {
    return null;
  }
}

/** TASK-285: describe one court — its sports, indoor or not, VIP or regular, its surface. */
export async function setVenueUnitDetailsAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const unitId = String(form.get('unitId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  if (!UUID.test(unitId)) return failure('Choose a court.');
  const indoor = String(form.get('indoor') ?? '');
  const surface = String(form.get('surface') ?? '').trim();
  const body = VenueUnitDetailsWriteSchema.safeParse({
    sports: String(form.get('sports') ?? '')
      .split(',')
      .map((sport) => sport.trim())
      .filter((sport) => sport !== ''),
    indoor: indoor === 'yes' ? true : indoor === 'no' ? false : null,
    tier: form.get('tier') === 'vip' ? 'vip' : 'regular',
    surface: surface === '' ? null : surface,
  });
  if (!body.success) return fromZod(body.error, 'Check the court’s details.');
  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-units/${encodeURIComponent(unitId)}/details`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(businessPath(businessId, 'venue'));
    return success(null);
  } catch (error) {
    return apiFailure(error);
  }
}

/** TASK-284: keep hours on courts for the venue (blocked, coaching, open play, tournament). */
export async function createVenueBlockAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, RESERVATIONS);
  if (!allowed.ok) return allowed;
  const timezone = await zoneOf(businessId, allowed.auth.token);
  if (timezone === null) return failure('Set the venue’s time zone on the Hours page first.');
  const date = String(form.get('date') ?? '');
  const start = zonedInstant(timezone, date, String(form.get('startTime') ?? ''));
  const end = zonedInstant(
    timezone,
    String(form.get('endDate') ?? '') || date,
    String(form.get('endTime') ?? ''),
  );
  if (start === null || end === null) {
    return failure('Choose the day and the start and end times.', {
      fieldErrors: [{ path: 'date', code: 'invalid', message: 'Choose the day and the times.' }],
    });
  }
  const note = String(form.get('note') ?? '').trim();
  const body = VenueBlockWriteSchema.safeParse({
    venueTypeId: String(form.get('venueTypeId') ?? ''),
    unitIds: form.getAll('unitId').filter((value): value is string => typeof value === 'string'),
    start,
    end,
    kind: String(form.get('kind') ?? ''),
    note: note === '' ? null : note,
  });
  if (!body.success) {
    const fields = fieldErrorsFromZod(body.error);
    return failure(
      fields.some((field) => field.path.startsWith('unitIds'))
        ? 'Tick at least one court.'
        : fields.some((field) => field.path === 'end')
          ? (fields.find((field) => field.path === 'end')?.message ?? 'End after the start.')
          : 'Check the block.',
      { fieldErrors: fields, code: 'validation_failed' },
    );
  }
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-blocks`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const reason = error.envelope.details?.['reason'];
      return failure(
        reason === 'unit_taken'
          ? 'A booking or another block already takes one of those courts then.'
          : reason === 'too_many'
            ? 'The venue keeps as many blocks as it can; remove some first.'
            : 'Those courts are not this offer’s.',
        { code: `block:${String(reason)}` },
      );
    }
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=block` as Route);
}

/** TASK-284: give the hours back. */
export async function deleteVenueBlockAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const blockId = String(form.get('blockId') ?? '');
  const allowed = await authorise(form, businessId, RESERVATIONS);
  if (!allowed.ok) return allowed;
  if (!UUID.test(blockId)) return failure('That block could not be found.');
  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-blocks/${encodeURIComponent(blockId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=unblock` as Route);
}

/** TASK-287: make a promo code — a percentage or an amount off the courts. */
export async function createVenuePromoAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  const kind = form.get('kind') === 'amount' ? 'amount' : 'percent';
  const percentText = String(form.get('percent') ?? '').trim();
  const amountText = String(form.get('amount') ?? '').trim();
  const usesText = String(form.get('maxUses') ?? '').trim();
  const typeId = String(form.get('venueTypeId') ?? '');
  let amountMinor: number | null = null;
  if (kind === 'amount') {
    // The venue's currency, re-read: an amount is in it, never in one the form sent.
    const list = await readVenuePromos(businessId, allowed.auth.token);
    const currency = list?.currency ?? null;
    if (currency === null) return failure('Set the venue’s pricing currency first.');
    amountMinor = parsePrintedPrice(amountText, currency);
    if (amountMinor === null || amountMinor <= 0) {
      return failure('Write the amount off as a price.', {
        fieldErrors: [{ path: 'amount', code: 'invalid', message: 'Write it as a price.' }],
      });
    }
  }
  const percent = Number(percentText);
  let startsAt: string | null = null;
  let endsAt: string | null = null;
  const from = String(form.get('startsOn') ?? '');
  const until = String(form.get('endsOn') ?? '');
  if (from !== '' || until !== '') {
    const timezone = await zoneOf(businessId, allowed.auth.token);
    if (timezone === null) return failure('Set the venue’s time zone on the Hours page first.');
    startsAt = from === '' ? null : zonedInstant(timezone, from, '00:00');
    // A code runs through its last day: it ends at the next midnight.
    const last = /^\d{4}-\d{2}-\d{2}$/u.test(until)
      ? new Date(Date.parse(`${until}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
      : '';
    endsAt = until === '' ? null : zonedInstant(timezone, last, '00:00');
  }
  const body = VenuePromoWriteSchema.safeParse({
    code: String(form.get('code') ?? ''),
    kind,
    percentBp:
      kind === 'percent' && percentText !== '' && Number.isFinite(percent)
        ? Math.round(percent * 100)
        : null,
    amountMinor,
    venueTypeId: UUID.test(typeId) ? typeId : null,
    startsAt,
    endsAt,
    maxUses: usesText === '' ? null : Number(usesText),
  });
  if (!body.success) return fromZod(body.error, 'Check the promo code.');
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-promos`,
      body: body.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const reason = error.envelope.details?.['reason'];
      if (reason === 'code_taken') {
        return failure('This venue already has that code.', {
          fieldErrors: [{ path: 'code', code: 'taken', message: 'Already in use here.' }],
        });
      }
    }
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=promo` as Route);
}

/** TASK-287: stop or restart a code; bookings that took it keep their discount. */
export async function setVenuePromoStatusAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const promoId = String(form.get('promoId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  if (!UUID.test(promoId)) return failure('That code could not be found.');
  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue-promos/${encodeURIComponent(promoId)}/status`,
      body: { active: form.get('active') === 'true' },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'venue'));
  redirect(`${businessPath(businessId, 'venue')}?done=promoStatus` as Route);
}

async function readVenuePromos(
  businessId: string,
  token: string,
): Promise<{ currency: string | null } | null> {
  try {
    const list = VenuePromoListSchema.safeParse(
      await apiFetch<unknown>({
        method: 'GET',
        path: `/businesses/${encodeURIComponent(businessId)}/venue-promos`,
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
    return list.success ? { currency: list.data.currency } : null;
  } catch {
    return null;
  }
}

/** TASK-288: find a booking by the reference the organizer reads out, and open it. */
export async function lookupVenueBookingAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, RESERVATIONS);
  if (!allowed.ok) return allowed;
  const reference = String(form.get('reference') ?? '').trim();
  if (venueBookingReferencePrefix(reference) === null) {
    return failure('A reference reads JB- and eight letters or digits.', {
      fieldErrors: [{ path: 'reference', code: 'invalid', message: 'Like JB-1A2B3C4D.' }],
    });
  }
  let ids: readonly string[] = [];
  try {
    const found = VenueBookingLookupSchema.safeParse(
      await apiFetch<unknown>({
        method: 'GET',
        path: `/businesses/${encodeURIComponent(businessId)}/venue-bookings/lookup?reference=${encodeURIComponent(reference)}`,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    ids = found.success ? found.data.bookingIds : [];
  } catch (error) {
    return apiFailure(error);
  }
  const first = ids[0];
  if (first === undefined) {
    return failure('No booking here has that reference.', {
      fieldErrors: [{ path: 'reference', code: 'not_found', message: 'No booking has it.' }],
    });
  }
  redirect(`/b/${businessId}/bookings/${first}` as Route);
}
