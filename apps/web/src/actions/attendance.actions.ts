'use server';

/**
 * The queue and the door — feature map §14 rows 2 and 4, both columns (P86c ·
 * TASK-086c; `RSVP-2`, `RSVP-3`; ADR-103).
 *
 * | Action | API route | Who |
 * |---|---|---|
 * | `joinEventWaitlist` | `POST /events/:id/waitlist` | anybody who may see the event |
 * | `leaveEventWaitlist` | `DELETE /events/:id/waitlist` | the person in it |
 * | `mintAttendeeCode` | `POST /events/:id/rsvp/qr` | the attendee, and it **replaces** the last |
 * | `offerWaitlistPlace` | `POST …/waitlist/:entryId/offer` | an editor; audited; past capacity |
 * | `moveWaitlistEntry` | `PATCH …/waitlist/:entryId` | an editor; audited |
 * | `removeWaitlistEntry` | `DELETE …/waitlist/:entryId` | an editor; audited |
 * | `scanAttendeeCode` | `POST /events/:id/check-ins` | an editor **or a host** |
 * | `markAttendance` | `POST /events/:id/attendance` | an editor or a host; manual *and* bulk |
 * | `saveRsvpSettings` | `PUT /events/:id/rsvp-settings` | an editor; `@Requires('attendees.max')` |
 *
 * ## `saveRsvpSettings` is the one exception, and it had no caller at all
 *
 * `PUT …/rsvp-settings` carries `@Requires('attendees.max')` — a plan limit
 * that **bounds a setting** rather than a count, so it is asked where the
 * organizer sets capacity and not as people answer (P48). Nothing in any app
 * had ever called it: `waitlist_enabled` ships `false` and the only switch
 * that turns it on was on no screen, which made the queue P86a built
 * unreachable from a browser. Fixed here, because a feature nobody can turn on
 * is a feature nobody has.
 *
 * ## The rest of it carries no capability, and that is the API's decision repeated
 *
 * §29 sells no tier of "may queue" or "may be checked in", so every one of
 * these routes is waived `universal` and gated by a **flag** the service asks
 * (`event_waitlist`, `qr_checkin`). A refusal therefore arrives as the
 * module's own reason at `details.reason`, not as a `can()` step, and
 * {@link refusalFrom} keeps it whatever the status was — unlike
 * `event.actions.ts`'s `fromApi`, which reads a reason only off a 403 because
 * on those routes a 409 never carries one.
 *
 * ## Claiming a place is answering Yes
 *
 * There is no claim route. `ResponseService` claims the offer inside the same
 * transaction as the RSVP (ADR-103 §4), so the "Claim your place" control is
 * `respondToEvent` with the entry's own party — which is also why a claim
 * cannot be refused for capacity: the place is already held for them.
 *
 * ## Nothing here decides what the door may do
 *
 * The scanner window is the API's (`checkInWindow`, measured from the event's
 * **end**), and a scan outside it is refused there whatever this app drew. The
 * console reads `scannerOpen` and says so; it does not compute one.
 */

import { revalidatePath } from 'next/cache';
import {
  AttendanceListSchema,
  AttendanceRowSchema,
  AttendanceStatusSchema,
  AttendeeQrSchema,
  EventWaitlistEntryViewSchema,
  IdSchema,
  RsvpQuestionSchema,
  RsvpSettingsViewSchema,
  RsvpSettingsWriteSchema,
  looksLikeAttendeeToken,
  type AttendanceList,
  type AttendanceRow,
  type AttendeeQr,
  type EventWaitlistEntryView,
  type FieldError,
  type RsvpSettingsView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { RSVP_SETTINGS_SENTENCES } from '@/lib/event-form-sentences';
import {
  failure,
  fromZod,
  fromZodWorded,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { eventDoorHref, eventWaitlistHref, myTicketHref } from '@/lib/attendance-view';
import { eventHref } from '@/lib/event-form';
import { questionPathOf } from '@/lib/registration-form-builder';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/* ----------------------------------------------------------------- helpers */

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

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : null;
}

/**
 * The module's own reason, whatever the status.
 *
 * A 404 here carries no `details` at all — the RSVP module throws a bare
 * `NotFoundException` — so `code` falls back to the envelope's `not_found`,
 * which is what the screens switch on for "that is gone".
 */
function refusalFrom(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.denyReason ?? error.code,
  });
}

function revalidateEvent(eventId: string): void {
  revalidatePath(eventHref(eventId));
  revalidatePath(myTicketHref(eventId));
}

/* ------------------------------------------------------- the person queuing */

/**
 * Join the queue (`POST /events/:id/waitlist`).
 *
 * Answers **200 with the entry**, including the position in it, so nothing has
 * to be re-read to tell somebody where they are. `waitlist_not_full` is the
 * ordinary answer while the event still has room — that refusal *is* what
 * "auto, capacity trigger" means (PRD §12 q642), and the panel words it as
 * "there is still room, just say Yes" rather than as a failure.
 */
export async function joinEventWaitlist(
  _previous: ActionResult<EventWaitlistEntryView> | undefined,
  form: FormData,
): Promise<ActionResult<EventWaitlistEntryView>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const guests = Number(field(form, 'guests') ?? '0');
  if (!Number.isInteger(guests) || guests < 0) return failure('Choose how many are coming.');

  try {
    const entry = EventWaitlistEntryViewSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${apiEventPath(eventId)}/waitlist`,
        body: { guests },
        accessToken: guarded.token,
      }),
    );
    revalidateEvent(eventId);
    return success(entry);
  } catch (error) {
    return refusalFrom(error, 'You could not be added to the queue.');
  }
}

/** Leave it. Never gated: nobody is kept in a queue because a plan lapsed. */
export async function leaveEventWaitlist(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `${apiEventPath(eventId)}/waitlist`,
      accessToken: guarded.token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return refusalFrom(error, 'You could not be taken out of the queue.');
  }
}

/* --------------------------------------------------------- the attendee's code */

/**
 * Mint the code to show at the door (`POST /events/:id/rsvp/qr`).
 *
 * **Every ask replaces the last one** (ADR-054, ADR-103 §6): showing your own
 * code again is what kills the copy somebody else was forwarded. So this is a
 * button and not a page load — a page that minted on render would invalidate
 * the code in somebody's hand every time they refreshed — and the token is
 * handed back **in the action's own result**, never revalidated into a cache,
 * put in a redirect query or logged. The kiosk token's rule (P81b), for the
 * same reason: only its SHA-256 is stored, so this result is the one chance
 * to render it.
 */
export async function mintAttendeeCode(
  _previous: ActionResult<AttendeeQr> | undefined,
  form: FormData,
): Promise<ActionResult<AttendeeQr>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  try {
    return success(
      AttendeeQrSchema.parse(
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'POST',
          path: `${apiEventPath(eventId)}/rsvp/qr`,
          accessToken: guarded.token,
        }),
      ),
    );
  } catch (error) {
    return refusalFrom(error, 'Your code could not be made.');
  }
}

/* --------------------------------------------------------- the organizer's queue */

/** Offer a place past capacity (`POST …/:entryId/offer`). Audited on the API. */
export async function offerWaitlistPlace(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  return entryWrite(form, 'POST', 'offer', undefined, 'That place could not be offered.');
}

/** Move an entry, or clear the override with an empty box (`PATCH …/:entryId`). */
export async function moveWaitlistEntry(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const raw = field(form, 'position');
  let position: number | null = null;
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return failure('A place in the queue is a whole number from 1.');
    }
    position = parsed;
  }
  return entryWrite(form, 'PATCH', '', { position }, 'That entry could not be moved.');
}

/** Take somebody off the queue (`DELETE …/:entryId`). Terminal: they cannot re-join. */
export async function removeWaitlistEntry(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  return entryWrite(form, 'DELETE', '', undefined, 'That entry could not be removed.');
}

async function entryWrite(
  form: FormData,
  method: 'POST' | 'PATCH' | 'DELETE',
  suffix: string,
  body: unknown,
  fallback: string,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const entryId = idOf(form, 'entryId');
  if (eventId === null || entryId === null) {
    return failure('That entry could not be found.', { code: 'not_found' });
  }

  const path = `${apiEventPath(eventId)}/waitlist/${encodeURIComponent(entryId)}${
    suffix === '' ? '' : `/${suffix}`
  }`;
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method,
      path,
      ...(body === undefined ? {} : { body }),
      accessToken: guarded.token,
    });
    revalidatePath(eventWaitlistHref(eventId));
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return refusalFrom(error, fallback);
  }
}

/* ------------------------------------------------------------------ the door */

/**
 * A scan (`POST /events/:id/check-ins`).
 *
 * The token is refused **here** when it is not the shape the API mints, so a
 * loyalty-card barcode held up to the camera costs no round trip and writes no
 * audit line. Everything else — the window, whether the code is current,
 * whether that person is even coming — is the API's, and its sentence is what
 * the console shows: this app must not say which of "no such code", "not yet"
 * and "not on the list" it was beyond what the API chose to say.
 */
export async function scanAttendeeCode(
  _previous: ActionResult<AttendanceRow> | undefined,
  form: FormData,
): Promise<ActionResult<AttendanceRow>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const token = field(form, 'token') ?? '';
  if (!looksLikeAttendeeToken(token)) {
    return failure('That is not a JEIGER code.', { code: 'checkin_unknown_token' });
  }

  try {
    const row = AttendanceRowSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${apiEventPath(eventId)}/check-ins`,
        body: { token },
        accessToken: guarded.token,
      }),
    );
    revalidatePath(eventDoorHref(eventId));
    return success(row);
  } catch (error) {
    return refusalFrom(error, 'That code could not be checked in.');
  }
}

/**
 * Manual and bulk marking (`POST /events/:id/attendance`) — one route, because
 * they are the same decision about a different number of people.
 *
 * `status` may be empty, which is `null`: an organizer clearing a mistake. It
 * is **not** a third status — nothing turns an unscanned attendee into a
 * no-show, here or anywhere (PRD §12 q643).
 */
export async function markAttendance(
  _previous: ActionResult<AttendanceList> | undefined,
  form: FormData,
): Promise<ActionResult<AttendanceList>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const userIds = form
    .getAll('userId')
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => IdSchema.safeParse(value).success);
  if (userIds.length === 0) return failure('Choose at least one person.');

  const raw = field(form, 'status');
  if (raw !== undefined && !AttendanceStatusSchema.safeParse(raw).success) {
    return failure('Choose checked in, no-show, or clear it.');
  }

  try {
    const list = AttendanceListSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${apiEventPath(eventId)}/attendance`,
        body: { userIds, status: raw ?? null },
        accessToken: guarded.token,
      }),
    );
    revalidatePath(eventDoorHref(eventId));
    return success(list);
  } catch (error) {
    return refusalFrom(error, 'That could not be recorded.');
  }
}

function apiEventPath(eventId: string): string {
  return `/events/${encodeURIComponent(eventId)}`;
}

/* --------------------------------------------------- the organizer's limits */

/**
 * Capacity, the RSVP window, the plus-one limit and the waitlist toggle
 * (`PUT /events/:id/rsvp-settings`).
 *
 * The questions ride through **untouched**, read off a hidden field the form
 * renders from the current settings: `RsvpSettingsWriteSchema` takes the whole
 * object, so a form that left them out would silently delete an organizer's
 * registration form.
 *
 * An empty capacity box is `null` — "no limit" — and not `0`, which would be
 * an event nobody may come to.
 */
export async function saveRsvpSettings(
  _previous: ActionResult<RsvpSettingsView> | undefined,
  form: FormData,
): Promise<ActionResult<RsvpSettingsView>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const capacity = field(form, 'capacity');
  const parsed = RsvpSettingsWriteSchema.safeParse({
    capacity: capacity === undefined ? null : Number(capacity),
    maxGuests: Number(field(form, 'maxGuests') ?? '0'),
    opensAt: isoOf(form, 'opensAt'),
    closesAt: isoOf(form, 'closesAt'),
    questions: questionsOf(form),
    waitlistEnabled: field(form, 'waitlistEnabled') === 'true',
  });
  if (!parsed.success)
    return fromZodWorded(parsed.error, 'Those limits could not be saved.', RSVP_SETTINGS_SENTENCES);

  try {
    const settings = RsvpSettingsViewSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'PUT',
        path: `${apiEventPath(eventId)}/rsvp-settings`,
        body: parsed.data,
        accessToken: guarded.token,
      }),
    );
    revalidateEvent(eventId);
    revalidatePath(eventWaitlistHref(eventId));
    return success(settings);
  } catch (error) {
    return refusalFrom(error, 'Those limits could not be saved.');
  }
}

/**
 * The questions the form is carrying, or none.
 *
 * Parsed rather than trusted: the field is a JSON string in a form body, so a
 * shape the API would refuse is dropped here instead of turning into a 400
 * about a control the organizer never saw.
 */
function questionsOf(form: FormData): unknown {
  const raw = form.get('questions');
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const parsed = z.array(RsvpQuestionSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** A `datetime-local` box as an instant, or `undefined` for an empty one. */
function isoOf(form: FormData, name: string): string | undefined {
  const raw = field(form, name);
  if (raw === undefined) return undefined;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? raw : at.toISOString();
}

/* ------------------------------------------- the registration form (P100j) */

/**
 * The registration form builder's save (`NET-1`, `RSVP-1`; P100j ·
 * TASK-100j): the questions, and nothing else the organizer can see.
 *
 * `PUT …/rsvp-settings` takes the whole object, so the limits go with the
 * questions — and they are **read from the API here**, not carried in hidden
 * fields by the builder: a hidden copy would be whatever the limits were when
 * the page was drawn, and saving a form would silently undo a capacity changed
 * in another tab. A form is saved onto RSVPs that are already open; the limits
 * form is what opens them.
 *
 * A refusal keeps its questions: the API sends **every** problem in
 * `details.problems`, each naming its question, and they ride on
 * `fieldErrors` as `questions.<id>` (`questions` for the form as a whole) for
 * the builder to put beside each one. A `registration.forms` refusal keeps the
 * API's own sentence, which names the plan.
 */
export async function saveRegistrationForm(
  _previous: ActionResult<RsvpSettingsView> | undefined,
  form: FormData,
): Promise<ActionResult<RsvpSettingsView>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get('questions') ?? '[]'));
  } catch {
    raw = undefined;
  }
  const questions = z.array(RsvpQuestionSchema).safeParse(raw);
  if (!questions.success) return fromZod(questions.error, 'Those questions could not be saved.');

  try {
    const current = RsvpSettingsViewSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: `${apiEventPath(eventId)}/rsvp-settings`,
        accessToken: guarded.token,
      }),
    );
    const settings = RsvpSettingsViewSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'PUT',
        path: `${apiEventPath(eventId)}/rsvp-settings`,
        body: {
          capacity: current.capacity,
          maxGuests: current.maxGuests,
          opensAt: current.opensAt,
          closesAt: current.closesAt,
          waitlistEnabled: current.waitlistEnabled,
          questions: questions.data,
        },
        accessToken: guarded.token,
      }),
    );
    revalidateEvent(eventId);
    return success(settings);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return failure('Open RSVPs before adding questions.', { code: 'rsvp_not_open' });
    }
    const problems = error instanceof ApiError ? formProblemsOf(error.envelope.details) : [];
    if (problems.length > 0) {
      return failure('Some questions need changing.', {
        code: 'validation_failed',
        fieldErrors: problems,
      });
    }
    return refusalFrom(error, 'Those questions could not be saved.');
  }
}

/** `details.problems` as field errors on `questions.<id>` — see {@link saveRegistrationForm}. */
function formProblemsOf(details: Readonly<Record<string, unknown>> | undefined): FieldError[] {
  const list = details?.['problems'];
  if (!Array.isArray(list)) return [];
  return (list as unknown[]).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { fieldId, code, message } = entry as Record<string, unknown>;
    if (typeof code !== 'string' || typeof message !== 'string') return [];
    return [{ path: questionPathOf(typeof fieldId === 'string' ? fieldId : null), code, message }];
  });
}
