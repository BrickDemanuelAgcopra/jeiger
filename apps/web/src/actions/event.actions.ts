'use server';

/**
 * Creating, negotiating and taking part in events — feature map §11 and §12,
 * Consumer column (P52 · `EVT-1`..`EVT-9`, `CS-1`..`CS-3`, `HOME-4`, `BIZ-5`).
 *
 * ## The capability checks are the API's, and each route names its own
 *
 * | action | API route | gate on the API |
 * |---|---|---|
 * | `createEvent`, `copyEvent` | `POST /events`, `POST /events/:id/copy` | `@Requires(event.create.<type>)` |
 * | `saveEventDetails`, `setEventVenue`, `setEventThemes`, `setEventCover` | `PATCH /events/:id` | editor; online/hybrid asked in the service |
 * | `setEventVenueSetup` | `PUT /events/:id/venue-setup` | editor; flag `venue_types` asked in the service |
 * | `payEventVenue` | `POST /events/:id/venue-payment` | organizer; `Idempotency-Key`; flag `venue_facility_payment` decided whether anything is owed |
 * | `changeVenueLeague` | `POST /events/:id/venue-league`, `…/venue-league/cancel` | organizer; `Idempotency-Key`; flag `venue_leagues` asked in the service |
 * | `holdEventVenue`, `releaseEventVenueHold` | `POST`/`DELETE /events/:id/venue-hold` | organizer; flag `venue_instant_book` and the venue's offer asked in the service |
 * | `setRecurrence` | `PUT /events/:id/recurrence` | `@Requires('event.recurring')` |
 * | `setCostShare` | `PUT /events/:id/cost-share` | `@Requires` `rps.challenge` or `event.create.<type>` |
 * | `sendInvitations` | `POST …/participants/publish-and-send` (a draft) or `POST …/participants/send` | `events.per_month` + `event.create.<type>`, or the kind alone; `Idempotency-Key` |
 * | `generateDescription` | `POST /events/ai-generate` | `@Requires('event.ai_generate')` |
 *
 * The form hides what `can()` denies — the same decision the guard makes — but
 * a Server Action never trusts that it was hidden: the refusal comes back as a
 * failure carrying the pipeline's reason.
 *
 * ## Every write is CSRF-checked, same-origin and session-bound
 *
 * `guard()` below, the arrangement `group.actions.ts` has. The event id comes
 * from the form, which is safe because the API authorises every write on it
 * (`EventAccess.canEdit`, the participant rules), never on anything this app
 * says.
 *
 * ## Row errors keep their row
 *
 * PDD §8.3: "Validation errors are returned as structured field errors so the
 * form can highlight rows." A 400 from `PUT …/cost-share` carries
 * `details.errors`, each with a `party`; `costShareFailure` turns them into
 * field errors whose path is `shares.<party>` so the table puts each message
 * in the row it is about, and a total that does not add up — which names no
 * party — under the table.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  CostShareFieldErrorSchema,
  EventAiDraftSchema,
  EventCommentWriteSchema,
  EventParticipantWriteSchema,
  EventPlanSuggestionSchema,
  EventTypeSchema,
  EventVenueSetupWriteSchema,
  EventOccasionSchema,
  EventOccasionWriteSchema,
  EventVisibilitySchema,
  DEFAULT_VISIBILITY,
  GameResultWriteSchema,
  DatePollWriteSchema,
  DATE_POLL_OPTIONS_MAX,
  gameGuestSettings,
  partyGuestSettings,
  type EventOccasionWrite,
  MeetupRsvpSettingsViewSchema,
  currencyDigits,
  fieldErrorsFromZod,
  IdSchema,
  OrganizerEventSchema,
  PLANNED_HEADCOUNT_MIN,
  RecurrenceRuleWriteSchema,
  RsvpAnswerSchema,
  RsvpResponseSchema,
  THEME_QUANTITY_MAX,
  ThemeQuantitySchema,
  VenueHoldRefusalSchema,
  VenueWaitlistClaimRefusalSchema,
  VenueWaitlistJoinRefusalSchema,
  VenueBookingExtendWriteSchema,
  VenueExtensionRefusalSchema,
  VenueHoldWriteSchema,
  VenueFacilityPaymentSchema,
  answerRefusalOf,
  costShareSchemeSchema,
  resetsAtOf,
  venueDetailsFromForm,
  venueDetailsProblems,
  type RsvpAnswer,
  type EventPlanSuggestion,
  type FieldError,
  type VenueFacilityPayment,
} from '@jeiger/contracts';

import { eventEditHref, eventHref, parseMajorToMinor, zonedLocalToIso } from '@/lib/event-form';
import { participantFieldErrors, participantPhoneOf } from '@/lib/participant-form';
import { occasionDetailsFromForm, occasionFieldPath, formValues } from '@/lib/occasion-form';
import { answerPathOf } from '@/lib/registration-answers';
import { eventDraft, eventParticipants, eventSchemes, eventView } from '@/lib/server/events';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { rememberPhoneCountry } from '@/lib/server/phone-countries';
import { accessToken } from '@/lib/server/session';
import { venueTypes } from '@/lib/server/taxonomy';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

/* ------------------------------------------------------------------ helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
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

function fields(form: FormData, name: string): string[] {
  return form
    .getAll(name)
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/**
 * An API refusal as a form failure. A `can()` denial is named, so the form can
 * say "your plan does not include this" rather than a bare 403; a spent quota's
 * `resetsAt` rides along, so `EventFormError` can say when the allowance comes
 * back (publishing spends `events.per_month`, PRD §12 q224).
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    const reason = error.denyReason;
    if (error.status === 403 && reason !== undefined) {
      const resetsAt = resetsAtOf(error.envelope.details);
      return failure(error.envelope.message || fallback, {
        code: `denied:${reason}`,
        ...(resetsAt === undefined ? {} : { details: { resetsAt } }),
      });
    }
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}

/** The event this form is about. `null` when the id is malformed. */
function eventIdOf(form: FormData): string | null {
  const parsed = IdSchema.safeParse(field(form, 'eventId'));
  return parsed.success ? parsed.data : null;
}

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

function revalidateEvent(eventId: string): void {
  revalidatePath(eventHref(eventId));
  revalidatePath(eventEditHref(eventId));
}

async function patchEvent(
  token: string,
  eventId: string,
  body: Record<string, unknown>,
): Promise<void> {
  await apiFetch<unknown>({
    forward: await forwardedFromHeaders(),
    method: 'PATCH',
    path: eventPath(eventId),
    body,
    accessToken: token,
  });
}

/* ------------------------------------------------------------------ create */

const CreateInputSchema = z
  .object({
    type: EventTypeSchema,
    title: z.string().trim().min(1).max(500),
    draftId: IdSchema.optional(),
    venueBusinessId: IdSchema.optional(),
  })
  .strict();

/**
 * `POST /events` — a draft event (`EVT-3`), converting a product-card draft
 * when there is one (`HOME-4`: the product becomes the Theme, its business the
 * candidate venue, its currency the event's). Answers the id for the redirect to
 * the full form: the scheme list and the participant rows need an event to hang
 * off, which is why the form is two steps.
 */
export async function createEvent(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = CreateInputSchema.safeParse({
    type: field(form, 'type'),
    title: field(form, 'title') ?? '',
    draftId: field(form, 'draftId'),
    venueBusinessId: field(form, 'venueBusinessId'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Give the event a kind and a title.');

  let createdId: string;
  try {
    const created = OrganizerEventSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/events',
        body: {
          type: parsed.data.type,
          title: parsed.data.title,
          ...(parsed.data.draftId === undefined ? {} : { draftId: parsed.data.draftId }),
          ...(parsed.data.venueBusinessId === undefined
            ? {}
            : { venueBusinessId: parsed.data.venueBusinessId }),
        },
        accessToken: guarded.token,
      }),
    );
    createdId = created.id;
  } catch (error) {
    return fromApi(error, 'The event could not be created.');
  }
  revalidatePath('/events');
  // Navigated from the action, as `sendInvitations` explains: `redirect` throws.
  redirect(eventEditHref(createdId));
}

/* ----------------------------------------------------------------- details */

const HostValueSchema = z
  .string()
  .regex(/^[0-9a-f-]{36}\|.{1,120}$/iu)
  .transform((value) => {
    const [userId, ...name] = value.split('|');
    return { userId: userId ?? '', name: name.join('|'), role: 'host' as const };
  })
  .pipe(z.object({ userId: IdSchema, name: z.string().min(1), role: z.literal('host') }));

const DetailsInputSchema = z
  .object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(100_000).nullable(),
    startsAt: z.string().optional(),
    durationMin: z.coerce.number().int().min(1).max(525_600).optional(),
    timezone: z.string().min(1).max(64).optional(),
    topicIds: z.array(IdSchema).max(100),
    hosts: z.array(HostValueSchema).max(100),
    speakers: z.array(z.string().trim().min(1).max(120)).max(100),
    format: z.enum(['in_person', 'online', 'hybrid']),
    onlineUrl: z.url().max(2_000).nullable(),
    onlinePassword: z.string().max(64).nullable(),
    onlineInstructions: z.string().max(10_000).nullable(),
    onlineLinkHidden: z.boolean(),
    address: z.string().max(500).nullable(),
    directions: z.string().max(4_000).nullable(),
  })
  .strict();

/**
 * `PATCH /events/:id` — the details half of `EVT-3`: title, rich description,
 * date, start, duration, time zone, topics, hosts and speakers, format and the
 * online bundle, address and "how to find us".
 *
 * The description is stored as written; it is sanitised where it is rendered
 * (`RichText`, DOMPurify), because the API is shared with mobile and the policy
 * of what may render belongs to the surface that renders it.
 */
export async function saveEventDetails(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const date = field(form, 'date');
  const time = field(form, 'time');
  const timezone = field(form, 'timezone');
  let startsAt: string | undefined;
  if (date !== undefined || time !== undefined) {
    if (date === undefined || time === undefined || timezone === undefined) {
      return failure('A start needs a date, a time and a time zone.', {
        fieldErrors: [{ path: 'date', code: 'incomplete', message: 'Pick a date and a time.' }],
      });
    }
    startsAt = zonedLocalToIso({ date, time }, timezone);
    if (startsAt === undefined) {
      return failure('That date and time could not be read.', {
        fieldErrors: [
          { path: 'date', code: 'invalid', message: 'That date and time is not valid.' },
        ],
      });
    }
  }

  const format = field(form, 'format') ?? 'in_person';
  const parsed = DetailsInputSchema.safeParse({
    title: field(form, 'title') ?? '',
    description: field(form, 'description') ?? null,
    startsAt,
    durationMin: field(form, 'durationMin'),
    timezone,
    topicIds: fields(form, 'topicIds'),
    hosts: fields(form, 'hosts'),
    speakers: fields(form, 'speakers'),
    format,
    onlineUrl: format === 'in_person' ? null : (field(form, 'onlineUrl') ?? null),
    onlinePassword: format === 'in_person' ? null : (field(form, 'onlinePassword') ?? null),
    onlineInstructions: format === 'in_person' ? null : (field(form, 'onlineInstructions') ?? null),
    onlineLinkHidden: form.get('onlineLinkHidden') === 'on',
    address: field(form, 'address') ?? null,
    directions: field(form, 'directions') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted details.');

  const input = parsed.data;
  try {
    await patchEvent(guarded.token, eventId, {
      title: input.title,
      description: input.description,
      ...(input.startsAt === undefined ? {} : { startsAt: input.startsAt }),
      ...(input.durationMin === undefined ? {} : { durationMin: input.durationMin }),
      ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
      topicIds: input.topicIds,
      hosts: [...input.hosts, ...input.speakers.map((name) => ({ name, role: 'speaker' }))],
      format: input.format,
      onlineUrl: input.onlineUrl,
      onlinePassword: input.onlinePassword,
      onlineInstructions: input.onlineInstructions,
      onlineLinkHidden: input.onlineLinkHidden,
      address: input.address,
      directions: input.directions,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The details could not be saved.');
  }
}

/** `PATCH /events/:id { venueBusinessId }` — `EVT-4`. An empty value clears the venue. */
export async function setEventVenue(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const raw = field(form, 'venueBusinessId');
  const venue = raw === undefined ? null : IdSchema.safeParse(raw);
  if (venue !== null && !venue.success) return failure('That venue could not be found.');

  try {
    await patchEvent(guarded.token, eventId, {
      venueBusinessId: venue === null ? null : venue.data,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The venue could not be saved.');
  }
}

/** `PATCH /events/:id { themeProductIds }` — `EVT-5`. The API applies the Theme cap. */
export async function setEventThemes(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const parsed = z.array(IdSchema).max(100).safeParse(fields(form, 'themeProductIds'));
  if (!parsed.success) return fromZod(parsed.error, 'That Theme could not be read.');

  try {
    await patchEvent(guarded.token, eventId, { themeProductIds: [...new Set(parsed.data)] });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The Theme could not be saved.');
  }
}

/**
 * TASK-230 (`CS-3`, PRD §12 q1343): `PATCH /events/:id { themeQuantities }`
 * for one Theme product, so the estimate counts it that many times.
 */
export async function setEventThemeQuantity(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const parsed = ThemeQuantitySchema.safeParse({
    productId: field(form, 'productId'),
    quantity: Number(field(form, 'quantity') ?? ''),
  });
  if (!parsed.success) {
    return failure(`Enter a whole number from 1 to ${THEME_QUANTITY_MAX}.`, {
      fieldErrors: [
        {
          path: 'quantity',
          code: 'invalid',
          message: `Enter a whole number from 1 to ${THEME_QUANTITY_MAX}.`,
        },
      ],
    });
  }

  try {
    await patchEvent(guarded.token, eventId, { themeQuantities: [parsed.data] });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The quantity could not be saved.');
  }
}

/**
 * TASK-240 (PRD §12 q1347): `PUT /events/:id/venue-setup` — the venue type the
 * event is held as and the details it asks (courts, singles or doubles, a
 * banquet layout). An empty type clears it.
 *
 * The fields are read against the type the **API** lists, never a description
 * the browser sent, with the contracts' own reader and checker, so a refusal
 * lands beside its box before a request; the API judges again (the venue must
 * offer the type) and its `details.<key>` problems come back the same way.
 */
export async function setEventVenueSetup(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const rawType = field(form, 'venueTypeId');
  let body: { venueTypeId: string | null; details: Record<string, unknown> };
  if (rawType === undefined) {
    body = { venueTypeId: null, details: {} };
  } else {
    const type = (await venueTypes()).find((item) => item.id === rawType);
    if (type === undefined) {
      return failure('That venue type is not offered.', {
        fieldErrors: [
          { path: 'venueTypeId', code: 'unknown', message: 'Choose a venue type from the list.' },
        ],
      });
    }
    const details = venueDetailsFromForm(type.eventFields, (name) =>
      form.getAll(name).filter((value): value is string => typeof value === 'string'),
    );
    const problems = venueDetailsProblems(type.eventFields, details);
    if (problems.length > 0) {
      return failure('Check the highlighted venue details.', {
        fieldErrors: problems.map((problem) => ({
          path: problem.path,
          code: problem.code,
          message: problem.message,
        })),
      });
    }
    body = { venueTypeId: type.id, details };
  }

  const parsed = EventVenueSetupWriteSchema.safeParse(body);
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted venue details.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `${eventPath(eventId)}/venue-setup`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The venue details could not be saved.');
  }
}

/**
 * TASK-241c (`EVT-22`, PRD §12 q1348): hold the venue's free courts for the
 * event's slot until Send confirms them. The courts ticked are sent as chosen;
 * none ticked is "the first free ones". A refusal carries its reason
 * (`VenueHoldRefusal`) as `code: hold:<reason>`, which the panel words — the
 * form then falls back to a request, unchanged.
 */
export async function holdEventVenue(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const unitIds = form
    .getAll('unitId')
    .filter((value): value is string => typeof value === 'string');
  // TASK-243c: a golf course's places, a whole tee time and the round.
  const places = field(form, 'places');
  const holes = field(form, 'holes');
  const promoCode = field(form, 'promoCode');
  // TASK-243d: each extra's box (`extra.<id>`) carries how many; an empty or zero box asks none.
  const extras = [...form.entries()].flatMap(([name, value]) => {
    if (!name.startsWith('extra.') || typeof value !== 'string' || value.trim() === '') return [];
    const quantity = Number(value);
    return quantity === 0 ? [] : [{ extraId: name.slice('extra.'.length), quantity }];
  });
  const parsed = VenueHoldWriteSchema.safeParse({
    ...(unitIds.length === 0 ? {} : { unitIds }),
    ...(places === undefined ? {} : { places: Number(places) }),
    ...(form.get('exclusive') === 'on' ? { exclusive: true } : {}),
    ...(holes === undefined ? {} : { holes: Number(holes) }),
    // TASK-243j: a 9-hole round from the 10th tee, where the course has a turn.
    ...(form.get('backNine') === 'on' ? { nine: 'back' } : {}),
    ...(extras.length === 0 ? {} : { extras }),
    // TASK-286: the venue's court rules, agreed to with the hold.
    ...(form.get('acceptRules') === 'on' ? { acceptRules: true } : {}),
    // TASK-287: a promo code, as typed (an empty box is none).
    ...(promoCode === undefined || promoCode.trim() === '' ? {} : { promoCode }),
  });
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.path[0] === 'extras')) {
      return failure('Write how many of each extra as a whole number, from 0 to 99.');
    }
    if (parsed.error.issues.some((issue) => issue.path[0] === 'promoCode')) {
      return failure('A promo code is 3 to 24 letters, digits and dashes.', {
        code: 'hold:promo',
        fieldErrors: [
          {
            path: 'promoCode',
            code: 'invalid',
            message: 'A promo code is 3 to 24 letters, digits and dashes.',
          },
        ],
      });
    }
    return failure(
      places === undefined
        ? 'Choose the courts from the list.'
        : 'Choose how many places, from 1 to 8.',
    );
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/venue-hold`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const reason = VenueHoldRefusalSchema.safeParse(error.envelope.details?.['reason']);
      if (reason.success) {
        // TASK-287: why a code did not apply rides beside the reason, for the panel to word.
        const promo = error.envelope.details?.['promoRefusal'];
        return failure(error.envelope.message, {
          code: `hold:${reason.data}`,
          ...(typeof promo === 'string' ? { details: { promoRefusal: promo } } : {}),
        });
      }
    }
    return fromApi(
      error,
      places === undefined ? 'The courts could not be held.' : 'The places could not be held.',
    );
  }
}

/**
 * TASK-241d (`EVT-22`): start paying the venue for the courts. Answers the
 * payment with the client secret Stripe Elements confirms; the key is minted by
 * the panel when the organizer commits and reused on a retry.
 */
export async function payEventVenue(
  _previous: ActionResult<VenueFacilityPayment> | undefined,
  form: FormData,
): Promise<ActionResult<VenueFacilityPayment>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  try {
    const raw = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/venue-payment`,
      accessToken: guarded.token,
      idempotencyKey,
    });
    const parsed = VenueFacilityPaymentSchema.safeParse(raw);
    if (!parsed.success) return failure('The payment could not be read. Please try again.');
    return success(parsed.data);
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      return failure('Payments are not available right now. Nothing was charged.', {
        code: 'payments_unavailable',
      });
    }
    return fromApi(error, 'The payment could not be started. Nothing was charged.');
  }
}

/**
 * TASK-282 (`EVT-26`): send the venue the proof of a QR payment — the reference
 * on the receipt, the amount and the receipt photo already uploaded against the
 * payment (`venue_payment` media). The amount box is read in the payment's own
 * currency exponent, re-read from the API rather than taken from the form.
 */
export async function sendVenuePaymentProof(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  const reference = field(form, 'reference') ?? '';
  const receiptMediaId = field(form, 'receiptMediaId') ?? '';
  const amountText = (field(form, 'amount') ?? '').replaceAll(',', '').trim();
  let digits = 2;
  try {
    const raw = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `${eventPath(eventId)}/venue-payment`,
      accessToken: guarded.token,
    });
    const owed = VenueFacilityPaymentSchema.safeParse(raw);
    if (!owed.success) return failure('The payment could not be read. Please try again.');
    digits = currencyDigits(owed.data.currency);
  } catch (error) {
    return fromApi(error, 'The payment could not be read. Please try again.');
  }
  const amountMinor = parseMajorToMinor(amountText, digits);
  if (amountMinor === undefined || amountMinor < 1) {
    return failure('Type the amount you paid.', {
      fieldErrors: [{ path: 'amountMinor', code: 'invalid', message: 'Type the amount you paid.' }],
    });
  }
  if (receiptMediaId === '') {
    return failure('Attach a photo of the receipt.', {
      fieldErrors: [
        { path: 'receiptMediaId', code: 'required', message: 'Attach a photo of the receipt.' },
      ],
    });
  }
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/venue-payment/proof`,
      accessToken: guarded.token,
      idempotencyKey,
      body: { reference, amountMinor, receiptMediaId },
    });
  } catch (error) {
    return fromApi(error, 'The proof could not be sent. Please try again.');
  }
  refresh();
  return success(null);
}

/**
 * TASK-243e (`RST-4`): answer the venue's quote. Accepting accepts the booking
 * (the venue's own acceptance runs, so a venue now full refuses) and the
 * deposit falls due; declining leaves the request open for another quote.
 */
export async function answerVenueQuote(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const answer = field(form, 'answer');
  if (answer !== 'accept' && answer !== 'decline') return failure('Choose Accept or Decline.');
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/venue-quote/${answer}`,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(
      error,
      answer === 'accept' ? 'The quote could not be accepted.' : 'The quote could not be declined.',
    );
  }
}

/**
 * TASK-243m (`RST-6`): turn the event's weekly series into a league (every week
 * booked, each charged on the saved card before it starts), or stop it. The key
 * is minted by the card when the organizer presses and reused on a retry.
 */
export async function changeVenueLeague(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const move = field(form, 'move');
  if (move !== 'start' && move !== 'cancel') return failure('Choose Start or Cancel.');
  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) return failure('Reload the page and try again.');
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/venue-league${move === 'cancel' ? '/cancel' : ''}`,
      accessToken: guarded.token,
      idempotencyKey,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(
      error,
      move === 'start'
        ? 'The league could not be started. Nothing was charged.'
        : 'The league could not be cancelled.',
    );
  }
}

/**
 * TASK-243n (`RST-6`, PRD §12 q1460): join the venue's lane waitlist for the
 * event's slot, leave it, or claim the lanes it offered. A refusal carries its
 * reason (`VenueWaitlistJoinRefusal`, or `no_offer`) as `code: waitlist:<reason>`,
 * which the card words.
 */
export async function changeVenueWaitlist(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const move = field(form, 'move');
  if (move !== 'join' && move !== 'leave' && move !== 'claim') {
    return failure('Choose Join, Leave or Claim.');
  }
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: move === 'leave' ? 'DELETE' : 'POST',
      path: `${eventPath(eventId)}/venue-waitlist${move === 'claim' ? '/claim' : ''}`,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 409 || error.status === 403)) {
      const raw = error.envelope.details?.['reason'];
      const join = VenueWaitlistJoinRefusalSchema.safeParse(raw);
      const claim = VenueWaitlistClaimRefusalSchema.safeParse(raw);
      const reason = join.success ? join.data : claim.success ? claim.data : null;
      if (reason !== null) return failure(error.envelope.message, { code: `waitlist:${reason}` });
    }
    return fromApi(
      error,
      move === 'join'
        ? 'The event could not join the waitlist.'
        : move === 'claim'
          ? 'The lanes could not be claimed.'
          : 'The event could not leave the waitlist.',
    );
  }
}

/**
 * TASK-243r (`RST-6`): extend the event's accepted lane or court booking by the
 * minutes typed (`POST …/venue-booking/extensions`). The API decides whether
 * the same units are free for the extra time, turnaround included; a refusal
 * carries its reason (`VenueExtensionRefusal`) as `code: extension:<reason>`,
 * which the panel words — never the API's English.
 */
export async function extendEventVenueSession(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const raw = field(form, 'minutes');
  const parsed = VenueBookingExtendWriteSchema.safeParse({
    minutes: raw === undefined ? Number.NaN : Number(raw),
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
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/venue-booking/extensions`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 409 || error.status === 403)) {
      const reason = VenueExtensionRefusalSchema.safeParse(error.envelope.details?.['reason']);
      if (reason.success) {
        return failure(error.envelope.message, { code: `extension:${reason.data}` });
      }
    }
    return fromApi(error, 'The session could not be extended.');
  }
}

/** TASK-241c: give the hold back. */
export async function releaseEventVenueHold(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `${eventPath(eventId)}/venue-hold`,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The hold could not be released.');
  }
}

/** `PATCH /events/:id { coverMediaId }` after the upload through `/api/media`. */
export async function setEventCover(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const raw = field(form, 'coverMediaId');
  const media = raw === undefined ? null : IdSchema.safeParse(raw);
  if (media !== null && !media.success) return failure('That photo could not be found.');

  try {
    await patchEvent(guarded.token, eventId, { coverMediaId: media === null ? null : media.data });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The photo could not be saved.');
  }
}

/* -------------------------------------------------------------- recurrence */

/**
 * `PUT /events/:id/recurrence` — `EVT-8`, "daily/weekly/monthly". Offered only
 * where `can('event.recurring')` allows; the route asks again.
 */
export async function setRecurrence(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const frequency = field(form, 'frequency');
  try {
    if (frequency === undefined || frequency === 'none') {
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'DELETE',
        path: `${eventPath(eventId)}/recurrence`,
        accessToken: guarded.token,
      });
    } else {
      const count = field(form, 'count');
      const parsed = RecurrenceRuleWriteSchema.safeParse({
        frequency,
        interval: Number(field(form, 'interval') ?? '1'),
        ...(count === undefined ? {} : { count: Number(count) }),
      });
      if (!parsed.success) return fromZod(parsed.error, 'That repeat rule could not be read.');
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'PUT',
        path: `${eventPath(eventId)}/recurrence`,
        body: parsed.data,
        accessToken: guarded.token,
      });
    }
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The repeat rule could not be saved.');
  }
}

/* -------------------------------------------------------------------- AI */

/**
 * `POST /events/ai-generate` — `EVT-3`'s AI generation, live since P84a.
 * Offered only where `can('event.ai_generate')` allows, and every way a model
 * can fail to help is one 503 with one message: none of them is a thing the
 * organizer could do differently, and the generation was handed back.
 */
export async function generateDescription(
  _previous: ActionResult<{ description: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ description: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const prompt = field(form, 'prompt');
  if (prompt === undefined || prompt.length > 2_000) {
    return failure('Say in a sentence what the event is.');
  }

  try {
    const drafted = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/events/ai-generate',
      body: { prompt },
      accessToken: guarded.token,
    });
    const description = EventAiDraftSchema.safeParse(drafted);
    if (!description.success) return failure('No description came back.');
    return success({ description: description.data.description });
  } catch (error) {
    /*
     * P84a: the route answers 503 `ai_unavailable` for every way a model can
     * fail to help — switched off, no registered prompt, refused, too slow,
     * an unusable answer. One message, because none of them is a thing the
     * organizer could do differently, and the generation they spent has
     * already been handed back.
     */
    if (error instanceof ApiError && error.status === 503) {
      return failure('A description could not be written just now. Please try again.', {
        code: 'ai_unavailable',
      });
    }
    return fromApi(error, 'A description could not be written.');
  }
}

/**
 * `POST /events/:eventId/ai-plan` — §33's planner, live since P84a and drawn
 * by nothing until now.
 *
 * **It suggests and writes nothing** (ADR-096 §6, PRD §12 q587). What comes
 * back is three read-only sections the organizer applies themselves through
 * the Venue, Theme and Cost sharing forms below it, each of which keeps its
 * own row lock, its own `can()` check and its own refusal. An "apply this"
 * button here would be a second path into three modules' rules, and the first
 * thing to go wrong would be a venue bound with no `assertMayBookVenue`
 * behind it.
 *
 * The refusal is `generateDescription`'s, for the same reason: this route is
 * gated on the same quota key, so the guard has already spent a generation and
 * only a throw gives it back.
 */
export async function suggestEventPlan(
  _previous: ActionResult<EventPlanSuggestion> | undefined,
  form: FormData,
): Promise<ActionResult<EventPlanSuggestion>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const eventId = IdSchema.safeParse(field(form, 'eventId'));
  if (!eventId.success) return failure('That event could not be found.');

  const prompt = field(form, 'prompt');
  if (prompt !== undefined && prompt.length > 2_000) {
    return failure('That is longer than the planner accepts.');
  }

  try {
    const planned = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId.data)}/ai-plan`,
      // An empty box is no extra instruction rather than an empty one: the DTO
      // takes `prompt` as optional and the event itself is the whole input.
      body: prompt === undefined || prompt.length === 0 ? {} : { prompt },
      accessToken: guarded.token,
    });
    const plan = EventPlanSuggestionSchema.safeParse(planned);
    if (!plan.success) return failure('No plan came back.');
    return success(plan.data);
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      return failure(
        'No plan could be suggested just now. You can still choose a venue, products and a split yourself.',
        { code: 'ai_unavailable' },
      );
    }
    return fromApi(error, 'No plan could be suggested.');
  }
}

/* ------------------------------------------------------------ participants */

/**
 * `POST /events/:id/participants` — `EVT-6`. Nothing is sent until the send.
 * A row typed for somebody outside JEIGER carries a name and an address or a
 * number; a row picked from JEIGER people carries the account's `userId` and
 * its display name (TASK-170).
 */
export async function addParticipant(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  // TASK-133: the host's pick starts the next row's picker, kept or refused.
  await rememberPhoneCountry(field(form, 'phoneCountry'));
  const parsed = EventParticipantWriteSchema.safeParse({
    // TASK-170 · `EVT-11`: somebody picked from JEIGER people is invited by
    // account, so the in-app invitation finds them (PRD §12 q1266).
    userId: field(form, 'userId'),
    name: field(form, 'name') ?? '',
    email: field(form, 'email'),
    // TASK-133: read for the country picked beside the box.
    phone: participantPhoneOf(field(form, 'phone'), field(form, 'phoneCountry')),
  });
  if (!parsed.success) {
    return failure('That person could not be added. Check the highlighted boxes.', {
      fieldErrors: participantFieldErrors(parsed.error),
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/participants`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'That participant could not be added.');
  }
}

export async function removeParticipant(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  const participantId = IdSchema.safeParse(field(form, 'participantId'));
  if (eventId === null || !participantId.success)
    return failure('That participant could not be found.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `${eventPath(eventId)}/participants/${encodeURIComponent(participantId.data)}`,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'That participant could not be removed.');
  }
}

/* -------------------------------------------------------------- cost share */

const CostShareEventTypeInput = z.enum(['meetup', 'date']);

/** A structured cost-share refusal (PDD §8.3) as field errors the table can place. */
function costShareFailure(error: ApiError): ActionFailure {
  const errors = z.array(CostShareFieldErrorSchema).safeParse(error.envelope.details?.['errors']);
  if (!errors.success) return fromApi(error, 'The cost share could not be saved.');
  const fieldErrors: FieldError[] = errors.data.map((entry) => ({
    path: entry.party === undefined ? entry.field : `shares.${entry.party}`,
    code: entry.code,
    message: entry.message,
  }));
  return failure(error.envelope.message || 'The cost share could not be saved.', {
    fieldErrors,
    code: 'cost_share_invalid',
  });
}

/**
 * `PUT /events/:id/cost-share` — `EVT-7`'s selector (`CS-1`, `CS-2`, `CS-3`).
 *
 * The body carries only what the scheme takes: percentages under CUSTOM, an
 * override under anything but the RPS Challenge (which "hides other cost
 * inputs" — the server refuses either under it rather than ignoring them).
 * Percentages arrive as `pct:<party>` fields, one per row of the table.
 */
export async function setCostShare(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const eventType = CostShareEventTypeInput.safeParse(field(form, 'eventType'));
  const scheme = costShareSchemeSchema.safeParse(field(form, 'scheme'));
  if (!eventType.success || !scheme.success) {
    return failure('Choose how the cost is shared.', {
      fieldErrors: [{ path: 'scheme', code: 'required', message: 'Choose a scheme.' }],
    });
  }

  const shares: { party: string; pct: number }[] = [];
  if (scheme.data === 'CUSTOM') {
    for (const [name, value] of form.entries()) {
      if (!name.startsWith('pct:') || typeof value !== 'string') continue;
      const pct = Number(value);
      shares.push({ party: name.slice(4), pct: Number.isInteger(pct) ? pct : -1 });
    }
    const bad = shares.find((share) => share.pct < 0 || share.pct > 100);
    if (bad !== undefined) {
      return failure('A share must be a whole percentage.', {
        fieldErrors: [
          { path: `shares.${bad.party}`, code: 'invalid', message: 'Enter a whole percentage.' },
        ],
      });
    }
  }

  /*
   * TASK-230 (PRD §12 q1343): the organizer's other costs, added to the venue
   * and the Theme products. An empty box clears them. The override from before
   * TASK-230 replaced the whole total; the form no longer offers it, so a save
   * clears one left on the event and the total is the sum the form shows.
   */
  let otherCost: number | null | undefined;
  if (scheme.data !== 'RPS_CHALLENGE' && form.has('otherCost')) {
    const raw = field(form, 'otherCost');
    const digits = Number(field(form, 'currencyDigits') ?? '2');
    otherCost =
      raw === undefined ? null : parseMajorToMinor(raw, Number.isInteger(digits) ? digits : 2);
    if (otherCost === undefined) {
      return failure('The other costs could not be read.', {
        fieldErrors: [
          {
            path: 'otherCostMinor',
            code: 'invalid',
            message: 'Enter an amount, like 25 or 25.50, or leave it empty.',
          },
        ],
      });
    }
  }

  // TASK-143: the planned headcount, from the box the form draws for the
  // schemes that save before anybody is invited. An empty box clears it.
  let plannedHeadcount: number | null | undefined;
  if (form.has('plannedHeadcount')) {
    const raw = field(form, 'plannedHeadcount');
    plannedHeadcount = raw === undefined ? null : Number(raw);
    if (
      plannedHeadcount !== null &&
      (!Number.isInteger(plannedHeadcount) || plannedHeadcount < PLANNED_HEADCOUNT_MIN)
    ) {
      return failure('The number of people could not be read.', {
        fieldErrors: [
          {
            path: 'plannedHeadcount',
            code: 'invalid',
            message: 'Enter how many people you expect, 2 or more, counting yourself.',
          },
        ],
      });
    }
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `${eventPath(eventId)}/cost-share`,
      body: {
        eventType: eventType.data,
        scheme: scheme.data,
        ...(scheme.data === 'CUSTOM' ? { shares } : {}),
        ...(otherCost === undefined
          ? {}
          : { otherCostMinor: otherCost, estimatedCostOverrideMinor: null }),
        ...(plannedHeadcount === undefined ? {} : { plannedHeadcount }),
      },
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) return costShareFailure(error);
    return fromApi(error, 'The cost share could not be saved.');
  }
}

/* -------------------------------------------------------------------- send */

/**
 * Send the invitations — Draft → Sent (`CS-4`, `CS-7`, PDD §8.1 "submit").
 *
 * A **draft** goes through `POST …/participants/publish-and-send`, which
 * publishes it only if the invitations go out (TASK-170 · `EVT-12`, PRD §12
 * q1263): a refused send leaves it a draft and spends no `events.per_month`.
 * An event that is already published keeps `POST …/participants/send`, which
 * spends nothing. One request either way, so no failure can leave the half
 * state the old publish-then-send pair did.
 *
 * `Idempotency-Key` is required on both (they mint single-use links and email
 * them). The key is minted when the page renders and travels in the form, so
 * a double submit of the same form replays one send instead of making two; a
 * later visit to the page is a new decision and a new key.
 */
export async function sendInvitations(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const eventType = CostShareEventTypeInput.safeParse(field(form, 'eventType'));
  const key = z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{8,255}$/u)
    .safeParse(field(form, 'idempotencyKey'));
  if (!eventType.success || !key.success) return failure('That send could not be read.');

  let draft: boolean;
  try {
    const event = OrganizerEventSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: eventPath(eventId),
        accessToken: guarded.token,
      }),
    );
    draft = event.status === 'draft';
  } catch (error) {
    if (error instanceof ApiError && error.status === 404)
      return failure('That event could not be found.');
    return fromApi(error, 'The invitations could not be sent.');
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/participants/${draft ? 'publish-and-send' : 'send'}`,
      body: { eventType: eventType.data },
      accessToken: guarded.token,
      idempotencyKey: key.data,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      // TASK-240: too few Theme products — named so the panel can point at the section.
      if (error.envelope.details?.['field'] === 'themeProductIds') {
        return failure(error.envelope.message || 'Add a Theme product before sending.', {
          code: 'themes_required',
        });
      }
      return costShareFailure(error);
    }
    return fromApi(error, 'The invitations could not be sent.');
  }

  revalidateEvent(eventId);
  revalidatePath('/events');
  /*
   * Navigate from here, not from the form. A sent event's form no longer draws
   * the Send section, so a client effect waiting for this answer is unmounted
   * by the very re-render the answer causes — and the organizer would stay on
   * a form that has nothing left to send. `redirect` throws, so it sits outside
   * the `try`.
   */
  redirect(eventHref(eventId));
}

/* ------------------------------------------------------ copy, delete, cancel */

/** `POST /events/:id/copy` — feature map §11 "copy": a new draft of the same kind. */
export async function copyEvent(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  const type = EventTypeSchema.safeParse(field(form, 'type'));
  if (eventId === null || !type.success) return failure('That event could not be found.');

  let copyId: string;
  try {
    const copy = OrganizerEventSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${eventPath(eventId)}/copy`,
        body: { type: type.data },
        accessToken: guarded.token,
      }),
    );
    copyId = copy.id;
  } catch (error) {
    return fromApi(error, 'The event could not be copied.');
  }
  revalidatePath('/events');
  redirect(eventEditHref(copyId));
}

/** `DELETE /events/:id` — a draft only (PDD §8.1 "delete ▶ removed"). */
export async function deleteDraft(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: eventPath(eventId),
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'The draft could not be deleted.');
  }
  revalidatePath('/events');
  // The deleted draft's page would re-render as a 404 under the form that asked.
  redirect('/events');
}

/**
 * `POST /events/:id/publish` — a draft, made visible (P86c).
 *
 * The kinds with a cost share publish as the first half of `sendInvitations`,
 * because for them being visible and asking people to answer are one act. Every
 * **other** kind — `standard`, `community`, `network`, `fundraising`,
 * `elite_only` — has no participant list to send to, and until P86c had **no
 * way to be published at all**: a draft could be created and edited for ever,
 * and nothing that only exists on a published event (RSVPs, the queue, the
 * door, tickets) was reachable from any browser.
 *
 * Gating is the API's: `@Requires(event.create.<type>)` and the
 * `events.per_month` quota, which is spent here rather than at creation.
 */
export async function publishEvent(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/publish`,
      body: {},
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'The event could not be published.');
  }
  revalidateEvent(eventId);
  revalidatePath('/events');
  redirect(eventHref(eventId));
}

/** `POST /events/:id/cancel` — a published event, with the reason attendees read. */
export async function cancelEvent(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const reason = field(form, 'reason');
  if (reason === undefined || reason.length > 2_000) {
    return failure('Say why, so the people coming know.', {
      fieldErrors: [{ path: 'reason', code: 'required', message: 'A reason is required.' }],
    });
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/cancel`,
      body: { reason },
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'The event could not be cancelled.');
  }
}

/* --------------------------------------------------------- the event page */

/**
 * The registration answers the form is carrying (P100j): a JSON list the
 * questions keep in a hidden field, because they are drawn once and answered
 * for both Going and a waitlist claim. `null` for a list that is not one — a
 * tampered field is refused here rather than sent on as somebody's answers.
 */
function answersOf(form: FormData): RsvpAnswer[] | null {
  const raw = form.get('answers');
  if (raw === null || raw === '') return [];
  try {
    const parsed = z
      .array(RsvpAnswerSchema)
      .max(100)
      .safeParse(JSON.parse(String(raw)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * `PUT /events/:id/rsvp` (Going / Maybe) or `DELETE` (not going).
 *
 * P100j: Going and Maybe carry the registration answers. A refusal that names
 * a question (`answer_required`, or `invalid` with `questionId` and `problem`)
 * comes back on `answers.<questionId>` with the problem as its code, for the
 * questions to word beside that control; every other refusal is unchanged.
 */
export async function respondToEvent(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const answer = field(form, 'response');
  try {
    if (answer === 'not_going') {
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'DELETE',
        path: `${eventPath(eventId)}/rsvp`,
        accessToken: guarded.token,
      });
    } else {
      const response = RsvpResponseSchema.safeParse(answer);
      const guests = Number(field(form, 'guests') ?? '0');
      if (!response.success || !Number.isInteger(guests) || guests < 0) {
        return failure('Choose Going or Maybe.');
      }
      const answers = answersOf(form);
      if (answers === null) return failure('Your answers could not be read. Please try again.');
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'PUT',
        path: `${eventPath(eventId)}/rsvp`,
        body: { response: response.data, guests, answers },
        accessToken: guarded.token,
      });
    }
    revalidateEvent(eventId);
    revalidatePath('/events');
    return success(null);
  } catch (error) {
    const named = error instanceof ApiError ? answerRefusalOf(error.envelope.details) : null;
    if (error instanceof ApiError && named !== null) {
      return failure(error.envelope.message || 'Please check your answers.', {
        code: error.denyReason ?? error.code,
        fieldErrors: [
          { path: answerPathOf(named.fieldId), code: named.code, message: error.envelope.message },
        ],
      });
    }
    return fromApi(error, 'Your RSVP could not be saved.');
  }
}

/** `PUT` / `DELETE /events/:id/save` — feature map §11 "Save event". */
export async function setEventSaved(
  _previous: ActionResult<{ saved: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: boolean }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const saved = field(form, 'saved') === 'true';
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: saved ? 'PUT' : 'DELETE',
      path: `${eventPath(eventId)}/save`,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    revalidatePath('/events');
    return success({ saved });
  } catch (error) {
    return fromApi(error, 'The event could not be saved.');
  }
}

/** `POST /events/:id/comments` — a comment or, with `parentId`, a reply (`EVT-9`). */
export async function postEventComment(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  const parsed = EventCommentWriteSchema.safeParse({
    body: field(form, 'body') ?? '',
    parentId: field(form, 'parentId'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Write something first.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/comments`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidatePath(eventHref(eventId));
    return success(null);
  } catch (error) {
    return fromApi(error, 'Your comment could not be posted.');
  }
}

/** `POST /events/:id/chat` — join, then open the conversation in Messages. */
export async function joinEventChat(
  _previous: ActionResult<{ conversationId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ conversationId: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');

  try {
    const joined = z
      .object({ conversationId: IdSchema, created: z.boolean() })
      .strict()
      .parse(
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'POST',
          path: `${eventPath(eventId)}/chat`,
          accessToken: guarded.token,
        }),
      );
    return success({ conversationId: joined.conversationId });
  } catch (error) {
    return fromApi(error, 'The event chat could not be opened.');
  }
}

/* ----------------------------------------------------------- the calendar */

/** `POST /me/calendar/feed` — a new subscription URL; the old one stops working. */
export async function issueCalendarFeed(
  _previous: ActionResult<{ url: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ url: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const issued = z
      .object({ url: z.url() })
      .strict()
      .parse(
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'POST',
          path: '/me/calendar/feed',
          accessToken: guarded.token,
        }),
      );
    revalidatePath('/events/calendar');
    return success({ url: issued.url });
  } catch (error) {
    return fromApi(error, 'A calendar link could not be made.');
  }
}

/** `DELETE /me/calendar/feed`. */
export async function revokeCalendarFeed(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: '/me/calendar/feed',
      accessToken: guarded.token,
    });
    revalidatePath('/events/calendar');
    return success(null);
  } catch (error) {
    return fromApi(error, 'The calendar link could not be turned off.');
  }
}

/**
 * `POST /me/integrations/google_calendar/start` — answers the provider's
 * consent URL; the browser goes there and comes back to
 * `/settings/integrations/google_calendar/callback`.
 */
export async function startGoogleCalendar(
  _previous: ActionResult<{ authorizationUrl: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ authorizationUrl: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const started = z
      .object({ authorizationUrl: z.url(), expiresAt: z.string() })
      .strict()
      .parse(
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'POST',
          path: '/me/integrations/google_calendar/start',
          accessToken: guarded.token,
        }),
      );
    return success({ authorizationUrl: started.authorizationUrl });
  } catch (error) {
    return fromApi(error, 'Google Calendar could not be connected.');
  }
}

/* --------------------------------------------------------------- occasions */

/** TASK-251 · an occasion form's zod refusal, each error on the box it belongs to. */
function occasionFailure(error: z.ZodError, message: string): ActionFailure {
  return failure(message, {
    code: 'validation_failed',
    fieldErrors: fieldErrorsFromZod(error).map((issue) => ({
      path: occasionFieldPath(issue.path),
      code: issue.code,
      message: issue.message,
    })),
  });
}

const OccasionStartSchema = z
  .object({
    occasion: EventOccasionSchema,
    draftId: IdSchema,
    title: z.string().trim().min(1).max(500),
    durationMin: z.coerce.number().int().min(15).max(10_080),
    description: z.string().max(100_000).optional(),
  })
  .strict();

/**
 * Host a Party / Get a Friendly Game Going — TASK-251 (PRD §12 q1479). One
 * form makes the Meetup from the card's draft, sets its start and length, and
 * saves the occasion's details, then opens the full form to invite people.
 *
 * Every box is judged **before** anything is created, so a refusal never
 * leaves a half-made event behind. The amounts are read in the draft's own
 * currency, re-read from the API rather than taken from the form.
 */
export async function createOccasionEvent(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const start = OccasionStartSchema.safeParse({
    occasion: field(form, 'occasion'),
    draftId: field(form, 'draftId'),
    title: field(form, 'title') ?? '',
    durationMin: field(form, 'durationMin'),
    description: field(form, 'description'),
  });
  if (!start.success) return fromZod(start.error, 'Check the highlighted details.');

  const date = field(form, 'date');
  const time = field(form, 'time');
  const timezone = field(form, 'timezone');
  const startsAt =
    date === undefined || time === undefined || timezone === undefined
      ? undefined
      : zonedLocalToIso({ date, time }, timezone);
  if (startsAt === undefined) {
    return failure('Pick a date and a start time.', {
      fieldErrors: [{ path: 'date', code: 'invalid', message: 'Pick a date and a start time.' }],
    });
  }

  const draft = await eventDraft(start.data.draftId);
  if (draft === null) return failure('That draft could not be found. Start again from the card.');
  const digits = currencyDigits(draft.currency);

  const occasion = EventOccasionWriteSchema.safeParse({
    occasion: start.data.occasion,
    details: occasionDetailsFromForm(start.data.occasion, formValues(form), digits),
  });
  if (!occasion.success) return occasionFailure(occasion.error, 'Check the highlighted details.');

  // TASK-260 (q1486, Partiful): a party not sure of its date polls its guests.
  const extraDates: string[] = [];
  for (let index = 1; index < DATE_POLL_OPTIONS_MAX; index += 1) {
    const day = field(form, `pollDate${String(index)}`);
    if (day === undefined) continue;
    const at = zonedLocalToIso(
      { date: day, time: field(form, `pollTime${String(index)}`) ?? time ?? '19:00' },
      timezone ?? 'UTC',
    );
    if (at === undefined) {
      const message = 'Pick a date and a time for each option, or leave it empty.';
      return failure(message, {
        fieldErrors: [{ path: `pollDate${String(index)}`, code: 'invalid', message }],
      });
    }
    extraDates.push(at);
  }
  const poll =
    extraDates.length === 0
      ? null
      : DatePollWriteSchema.safeParse({ options: [startsAt, ...extraDates] });
  if (poll !== null && !poll.success) {
    return failure('Offer each date once.', {
      fieldErrors: [{ path: 'pollDate1', code: 'invalid', message: 'Offer each date once.' }],
    });
  }

  let createdId: string;
  try {
    const created = OrganizerEventSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/events',
        body: { type: 'meetup', title: start.data.title, draftId: start.data.draftId },
        accessToken: guarded.token,
      }),
    );
    createdId = created.id;
  } catch (error) {
    return fromApi(error, 'The event could not be created.');
  }

  try {
    await patchEvent(guarded.token, createdId, {
      startsAt,
      durationMin: start.data.durationMin,
      timezone,
      ...(start.data.description === undefined ? {} : { description: start.data.description }),
    });
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `${eventPath(createdId)}/occasion`,
      body: occasion.data,
      accessToken: guarded.token,
    });
    // TASK-258b · q1486: a party starts private (`DEFAULT_VISIBILITY`); a game public.
    const visibility = DEFAULT_VISIBILITY[occasion.data.occasion];
    if (visibility !== 'public') await putVisibility(guarded.token, createdId, visibility);
    await applyOccasionGuestSettings(guarded.token, createdId, occasion.data, startsAt);
    if (poll !== null && poll.success) {
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'PUT',
        path: `${eventPath(createdId)}/date-poll`,
        body: poll.data,
        accessToken: guarded.token,
      });
    }
  } catch (error) {
    // The Meetup exists: say so, and send the organizer to finish it.
    revalidatePath('/events');
    return fromApi(
      error,
      'The event was created, but some details were not saved. Open it from My events to finish.',
    );
  }
  revalidatePath('/events');
  // TASK-262 (q1486): a game's next step is booking its court, lane or tee time.
  // TASK-284 (q1498 (5)): the courts picked on the calendar ride there, ticked.
  const picked = venueUnitIdsOf(form);
  redirect(
    start.data.occasion === 'game'
      ? `${eventEditHref(createdId)}${picked.length === 0 ? '' : `?units=${picked.join(',')}`}#venue`
      : eventEditHref(createdId),
  );
}

/** TASK-284: the courts the calendar picked, as ids (anything else is dropped), at most 50. */
function venueUnitIdsOf(form: FormData): string[] {
  const ids = form
    .getAll('venueUnitId')
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => IdSchema.safeParse(value).success);
  return [...new Set(ids)].slice(0, 50);
}

/** TASK-251 · the occasion's details changed from its own page. */
export async function saveEventOccasion(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const kind = EventOccasionSchema.safeParse(field(form, 'occasion'));
  if (!kind.success) return failure('That is not a party or a game.');

  const event = await eventView(eventId);
  if (event === null) return failure('That event could not be found.');
  const occasion = EventOccasionWriteSchema.safeParse({
    occasion: kind.data,
    details: occasionDetailsFromForm(kind.data, formValues(form), currencyDigits(event.currency)),
  });
  if (!occasion.success) return occasionFailure(occasion.error, 'Check the highlighted details.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `${eventPath(eventId)}/occasion`,
      body: occasion.data,
      accessToken: guarded.token,
    });
    await applyOccasionGuestSettings(guarded.token, eventId, occasion.data, event.startsAt);
  } catch (error) {
    return fromApi(error, 'The details could not be saved.');
  }
  revalidateEvent(eventId);
  redirect(eventHref(eventId));
}

/**
 * TASK-260 / TASK-261 (q1486): a party's or a game's answers written into the
 * Meetup's guest settings, which enforce them under the event's lock. Nothing
 * while Meetup RSVPs are closed here (`open: false`): there is no guest list to
 * enforce them on.
 */
async function applyOccasionGuestSettings(
  token: string,
  eventId: string,
  occasion: EventOccasionWrite,
  startsAt: string | null,
): Promise<void> {
  const current = MeetupRsvpSettingsViewSchema.parse(
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `${eventPath(eventId)}/guests/settings`,
      accessToken: token,
    }),
  );
  if (!current.open) return;
  const body =
    occasion.occasion === 'party'
      ? partyGuestSettings(occasion.details, startsAt, current)
      : gameGuestSettings(occasion.details, current);
  await apiFetch<unknown>({
    forward: await forwardedFromHeaders(),
    method: 'PUT',
    path: `${eventPath(eventId)}/guests/settings`,
    body,
    accessToken: token,
  });
}

/* -------------------------------------------------------------- visibility */

/** TASK-258b: `PUT …/visibility`. */
async function putVisibility(
  token: string,
  eventId: string,
  visibility: z.infer<typeof EventVisibilitySchema>,
): Promise<void> {
  await apiFetch<unknown>({
    forward: await forwardedFromHeaders(),
    method: 'PUT',
    path: `${eventPath(eventId)}/visibility`,
    body: { visibility },
    accessToken: token,
  });
}

/** TASK-258b · `EVT-24`: public, unlisted or private, from the edit page. */
export async function saveEventVisibility(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const visibility = EventVisibilitySchema.safeParse(field(form, 'visibility'));
  if (!visibility.success) {
    return failure('Choose who can find it.', {
      fieldErrors: [{ path: 'visibility', code: 'required', message: 'Choose one.' }],
    });
  }
  try {
    await putVisibility(guarded.token, eventId, visibility.data);
  } catch (error) {
    return fromApi(error, 'Who can find it could not be saved.');
  }
  revalidateEvent(eventId);
  return success(null);
}

/* ---------------------------------------------------------- Meetup create */

const MeetupStartSchema = z
  .object({
    draftId: IdSchema,
    title: z.string().trim().min(1).max(500),
    durationMin: z.coerce.number().int().min(15).max(10_080),
    description: z.string().max(100_000).optional(),
    topicIds: z.array(IdSchema).max(100),
    visibility: EventVisibilitySchema,
  })
  .strict();

/** The "who can come" boxes, read only when the page drew them (`rsvp=on`). */
const MeetupRsvpStartSchema = z
  .object({
    capacity: z.int().min(1).max(100_000).nullable(),
    /** `null`: the box was left empty, keep the default. */
    maxGuests: z.int().min(0).max(20).nullable(),
    allowMaybe: z.boolean(),
    approvalRequired: z.boolean(),
  })
  .strict();

function wholeOrText(value: string | undefined): number | string | null {
  if (value === undefined) return null;
  return /^\d+$/u.test(value) ? Number(value) : value;
}

/**
 * Create Meetup Event's own first screen — TASK-258 (`EVT-24`, `EVT-3`,
 * `RSVP-1`; PRD §12 q1486). One form makes the Meetup from the card's draft
 * with its start, length, description and topics, and — where Meetup RSVPs are
 * open — who can come (a cap, guests per answer, a deadline, Maybe, approval),
 * then opens the full form. Every box is judged before anything is created,
 * the `createOccasionEvent` rule; a follow-up write that fails says the Meetup
 * exists and where to finish it.
 */
export async function createMeetupEvent(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const start = MeetupStartSchema.safeParse({
    draftId: field(form, 'draftId'),
    title: field(form, 'title') ?? '',
    durationMin: field(form, 'durationMin'),
    description: field(form, 'description'),
    topicIds: fields(form, 'topicIds'),
    visibility: field(form, 'visibility') ?? 'public',
  });
  if (!start.success) return fromZod(start.error, 'Check the highlighted details.');

  const date = field(form, 'date');
  const time = field(form, 'time');
  const timezone = field(form, 'timezone');
  const startsAt =
    date === undefined || time === undefined || timezone === undefined
      ? undefined
      : zonedLocalToIso({ date, time }, timezone);
  if (startsAt === undefined || timezone === undefined) {
    return failure('Pick a date and a start time.', {
      fieldErrors: [{ path: 'date', code: 'invalid', message: 'Pick a date and a start time.' }],
    });
  }

  const wantsRsvp = form.get('rsvp') === 'on';
  const rsvp = wantsRsvp
    ? MeetupRsvpStartSchema.safeParse({
        capacity: wholeOrText(field(form, 'capacity')),
        maxGuests: wholeOrText(field(form, 'maxGuests')),
        allowMaybe: form.get('allowMaybe') === 'on',
        approvalRequired: form.get('approvalRequired') === 'on',
      })
    : null;
  if (rsvp !== null && !rsvp.success) return fromZod(rsvp.error, 'Check the highlighted details.');

  const closesDate = field(form, 'closesDate');
  const closesTime = field(form, 'closesTime') ?? '23:59';
  const closesAt =
    !wantsRsvp || closesDate === undefined
      ? undefined
      : zonedLocalToIso({ date: closesDate, time: closesTime }, timezone);
  if (wantsRsvp && closesDate !== undefined) {
    if (closesAt === undefined || Date.parse(closesAt) > Date.parse(startsAt)) {
      const message = 'RSVPs close on or before the start.';
      return failure(message, {
        fieldErrors: [{ path: 'closesDate', code: 'invalid', message }],
      });
    }
  }

  let createdId: string;
  try {
    const created = OrganizerEventSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/events',
        // TASK-258c: a paid Meetup sells tickets (the API asks `event.ticketing`).
        body: {
          type: 'meetup',
          title: start.data.title,
          draftId: start.data.draftId,
          ...(wantsRsvp && form.get('paid') === 'on' ? { isPaid: true } : {}),
        },
        accessToken: guarded.token,
      }),
    );
    createdId = created.id;
  } catch (error) {
    return fromApi(error, 'The event could not be created.');
  }

  try {
    await patchEvent(guarded.token, createdId, {
      startsAt,
      durationMin: start.data.durationMin,
      timezone,
      topicIds: start.data.topicIds,
      ...(start.data.description === undefined ? {} : { description: start.data.description }),
    });
    // TASK-258b: no row reads as public, so only a narrower choice is written.
    if (start.data.visibility !== 'public') {
      await putVisibility(guarded.token, createdId, start.data.visibility);
    }
    if (rsvp !== null && rsvp.success) {
      // The stored options the boxes do not draw are sent back as they are.
      const current = MeetupRsvpSettingsViewSchema.parse(
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          path: `${eventPath(createdId)}/guests/settings`,
          accessToken: guarded.token,
        }),
      );
      const maxGuests =
        rsvp.data.maxGuests === null
          ? current.maxGuests
          : Math.min(rsvp.data.maxGuests, current.maxGuestsCeiling);
      // Nothing changed from the defaults: write nothing, so the deadline keeps
      // following the start until somebody sets one (TASK-258, CI).
      const unchanged =
        rsvp.data.capacity === current.capacity &&
        closesAt === undefined &&
        maxGuests === current.maxGuests &&
        rsvp.data.allowMaybe === current.options.allowMaybe &&
        rsvp.data.approvalRequired === current.options.approvalRequired;
      if (!unchanged)
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'PUT',
          path: `${eventPath(createdId)}/guests/settings`,
          body: {
            capacity: rsvp.data.capacity,
            ...(closesAt === undefined ? {} : { closesAt }),
            maxGuests,
            questions: current.questions,
            options: {
              ...current.options,
              allowMaybe: rsvp.data.allowMaybe,
              approvalRequired: rsvp.data.approvalRequired,
            },
          },
          accessToken: guarded.token,
        });
    }
  } catch (error) {
    revalidatePath('/events');
    return fromApi(
      error,
      'The event was created, but some details were not saved. Open it from My events to finish.',
    );
  }
  revalidatePath('/events');
  redirect(eventEditHref(createdId));
}

/* ------------------------------------------------------------ Date create */

const DATE_PAYERS = ['split', 'host', 'game', 'later'] as const;

const DateStartSchema = z
  .object({
    draftId: IdSchema,
    title: z.string().trim().min(1).max(500),
    durationMin: z.coerce.number().int().min(15).max(10_080),
    description: z.string().max(100_000).optional(),
    payer: z.enum(DATE_PAYERS),
  })
  .strict();

const DateInviteeSchema = z
  .object({ name: z.string().trim().min(1).max(120), email: z.email().max(254) })
  .strict();

/** The scheme each "who pays" answer asks for; `later` sets none. */
const DATE_PAYER_SCHEMES = {
  split: 'FIFTY_FIFTY',
  host: 'ORGANIZER_ALL',
  game: 'RPS_CHALLENGE',
} as const;

/**
 * Set Up a Date's own first screen — TASK-259 (`EVT-24`, `EVT-2`, `DATE-6`;
 * PRD §12 q1486). One form makes the Date Event from the card's draft (the
 * match it was suggested for becomes its participant on the API), gives it a
 * start, a length and a note, adds the person it is with when no match was
 * named, and — once there are two people — applies who pays: split evenly
 * (`FIFTY_FIFTY`), I'll pay (`ORGANIZER_ALL`) or let the game decide
 * (`RPS_CHALLENGE`), each only when
 * `GET …/cost-share/schemes` offers it to this organizer. Every box is judged
 * before anything is created.
 */
export async function createDateEvent(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const start = DateStartSchema.safeParse({
    draftId: field(form, 'draftId'),
    title: field(form, 'title') ?? '',
    durationMin: field(form, 'durationMin'),
    description: field(form, 'description'),
    payer: field(form, 'payer') ?? 'later',
  });
  if (!start.success) return fromZod(start.error, 'Check the highlighted details.');

  const date = field(form, 'date');
  const time = field(form, 'time');
  const timezone = field(form, 'timezone');
  const startsAt =
    date === undefined || time === undefined || timezone === undefined
      ? undefined
      : zonedLocalToIso({ date, time }, timezone);
  if (startsAt === undefined || timezone === undefined) {
    return failure('Pick a date and a start time.', {
      fieldErrors: [{ path: 'date', code: 'invalid', message: 'Pick a date and a start time.' }],
    });
  }

  // The person it is with, when the draft names no match: both boxes or neither.
  const inviteeName = field(form, 'inviteeName');
  const inviteeEmail = field(form, 'inviteeEmail');
  let invitee: z.infer<typeof DateInviteeSchema> | null = null;
  if (inviteeName !== undefined || inviteeEmail !== undefined) {
    const parsed = DateInviteeSchema.safeParse({
      name: inviteeName ?? '',
      email: inviteeEmail ?? '',
    });
    if (!parsed.success) {
      const path = inviteeName === undefined ? 'inviteeName' : 'inviteeEmail';
      const message =
        path === 'inviteeName' ? 'Say who the date is with.' : 'Enter their email address.';
      return failure(message, { fieldErrors: [{ path, code: 'invalid', message }] });
    }
    invitee = parsed.data;
  }

  let createdId: string;
  try {
    const created = OrganizerEventSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/events',
        body: { type: 'date', title: start.data.title, draftId: start.data.draftId },
        accessToken: guarded.token,
      }),
    );
    createdId = created.id;
  } catch (error) {
    return fromApi(error, 'The date could not be created.');
  }

  try {
    await patchEvent(guarded.token, createdId, {
      startsAt,
      durationMin: start.data.durationMin,
      timezone,
      ...(start.data.description === undefined ? {} : { description: start.data.description }),
    });
    if (invitee !== null) {
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${eventPath(createdId)}/participants`,
        body: invitee,
        accessToken: guarded.token,
      });
    }
    const payer = start.data.payer;
    if (payer !== 'later') {
      const scheme = DATE_PAYER_SCHEMES[payer];
      const offered = await eventSchemes(createdId);
      const people = await eventParticipants(createdId);
      if (people.length > 0 && offered.some((option) => option.code === scheme)) {
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'PUT',
          path: `${eventPath(createdId)}/cost-share`,
          body: { eventType: 'date', scheme },
          accessToken: guarded.token,
        });
      }
    }
  } catch (error) {
    revalidatePath('/events');
    return fromApi(
      error,
      'The date was created, but some details were not saved. Open it from My events to finish.',
    );
  }
  revalidatePath('/events');
  redirect(eventEditHref(createdId));
}

/* ------------------------------------------------------------ game results */

/**
 * TASK-262 (`EVT-24`, q1486): somebody playing enters a result — two sides and
 * a score. The API refuses before the start and anybody not playing.
 */
export async function enterGameResult(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const whole = (name: string): number | string => {
    const value = field(form, name) ?? '';
    return /^\d+$/u.test(value) ? Number(value) : value;
  };
  const parsed = GameResultWriteSchema.safeParse({
    round: whole('round'),
    // TASK-262b: the accounts each side names, for a competitive game's rating.
    sides: [
      { label: field(form, 'sideA') ?? '', userIds: fields(form, 'sideAUser') },
      { label: field(form, 'sideB') ?? '', userIds: fields(form, 'sideBUser') },
    ],
    score: [whole('scoreA'), whole('scoreB')],
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the sides and the score.');
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/results`,
      body: parsed.data,
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'The result could not be saved.');
  }
  revalidateEvent(eventId);
  return success(null);
}

/** TASK-262: confirm somebody else's result. */
export async function confirmGameResult(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  const resultId = IdSchema.safeParse(field(form, 'resultId'));
  if (eventId === null || !resultId.success) return failure('That result could not be found.');
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/results/${encodeURIComponent(resultId.data)}/confirm`,
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'The result could not be confirmed.');
  }
  revalidateEvent(eventId);
  return success(null);
}

/* --------------------------------------------------------------- date poll */

/** TASK-260: which of the poll's dates this person can make. */
export async function voteDatePoll(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const options = fields(form, 'option')
    .map(Number)
    .filter((value) => Number.isInteger(value) && value >= 0 && value < DATE_POLL_OPTIONS_MAX);
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/date-poll/vote`,
      body: { options },
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'Your answer could not be saved.');
  }
  revalidateEvent(eventId);
  return success(null);
}

/** TASK-260: the host picks the date; it becomes the start. */
export async function pickDatePoll(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = eventIdOf(form);
  const option = Number(field(form, 'option'));
  if (eventId === null || !Number.isInteger(option)) return failure('Pick one of the dates.');
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(eventId)}/date-poll/pick`,
      body: { option },
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'The date could not be picked.');
  }
  revalidateEvent(eventId);
  return success(null);
}
