'use server';

/**
 * A Meetup's RSVPs (TASK-173 · `RSVP-6`–`RSVP-9`; PRD §12 q1262, q1275).
 *
 * Six forms, each a thin hop to `/events/:eventId/guests…` where the rules
 * live (`MeetupGuestService`):
 *
 * - a signed-in person answers (`answerMeetup`);
 * - a visitor asks for a code (`requestMeetupCode`), enters it with their
 *   answer (`verifyMeetupCode`) — whose guest pass is kept in the event's
 *   `HttpOnly` cookie, never shown — and changes it later
 *   (`answerMeetupWithPass`), which sends the pass from that cookie;
 * - the hosts approve, decline or admit (`decideMeetupGuest`) and set the
 *   RSVP settings (`saveMeetupRsvpSettings`);
 * - TASK-223 (q1343), the door: a Going guest asks for their attendee code
 *   (`mintMeetupCode`, signed in or with the pass), and the hosts scan it
 *   (`scanMeetupCode`) or check a guest in or out by hand (`checkInMeetupGuest`).
 *   Like `mintAttendeeCode`, the code comes back only in the action's own
 *   result — never revalidated into a cache, redirected or logged.
 *
 * Every one checks the origin and the CSRF token. A refusal comes back as the
 * API's sentence, on the field it names.
 */

import { revalidatePath } from 'next/cache';
import {
  AttendeeQrSchema,
  CheckInScanSchema,
  FormAnswerSchema,
  IdSchema,
  MeetupAnswerSchema,
  MeetupCheckInSchema,
  MeetupGuestPassSchema,
  MeetupRsvpSettingsWriteSchema,
  zonedLocalToIso,
  type AttendeeQr,
  type MeetupAnswerWrite,
  type MeetupCheckIn,
  type MyMeetupGuest,
} from '@jeiger/contracts';
import { z } from 'zod';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { eventEditHref, eventHref } from '@/lib/event-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { guestPassFor, keepGuestPass } from '@/lib/server/meetup-guests';
import { accessToken } from '@/lib/server/session';

async function guardOrigin(form: FormData): Promise<ActionFailure | null> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
    return null;
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function eventIdOf(form: FormData): string | null {
  const parsed = IdSchema.safeParse(text(form, 'eventId'));
  return parsed.success ? parsed.data : null;
}

/** The answer fields every answer form carries. */
function answerOf(form: FormData): MeetupAnswerWrite | null {
  const answer = MeetupAnswerSchema.safeParse(text(form, 'answer'));
  if (!answer.success) return null;
  const plusOnes = Number(text(form, 'plusOnes') ?? '0');
  const names = form
    .getAll('plusOneName')
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  let answers: unknown = [];
  const raw = text(form, 'answers');
  if (raw !== undefined) {
    try {
      answers = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const parsedAnswers = z.array(FormAnswerSchema).max(100).safeParse(answers);
  if (!Number.isInteger(plusOnes) || plusOnes < 0 || !parsedAnswers.success) return null;
  return {
    answer: answer.data,
    plusOnes: answer.data === 'declined' ? 0 : plusOnes,
    plusOneNames: answer.data === 'declined' ? [] : names,
    answers: answer.data === 'declined' ? [] : parsedAnswers.data,
  };
}

/** The API's sentence, on the field it named (`answers.<id>` for a question). */
function refusalFrom(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  const details = error.envelope.details as { field?: unknown; questionId?: unknown } | undefined;
  const field =
    typeof details?.questionId === 'string'
      ? `answers.${details.questionId}`
      : typeof details?.field === 'string'
        ? details.field
        : undefined;
  return failure(error.envelope.message || fallback, {
    code: error.denyReason === undefined ? error.code : `denied:${error.denyReason}`,
    ...(field === undefined
      ? {}
      : { fieldErrors: [{ path: field, code: 'invalid', message: error.envelope.message }] }),
  });
}

/** A JSON field, or `fallback` when it is absent; malformed JSON is a value zod then refuses. */
function jsonOr(raw: string | undefined, fallback: unknown): unknown {
  if (raw === undefined) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return Symbol('malformed');
  }
}

const guestsPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}/guests`;

function revalidateEvent(eventId: string): void {
  revalidatePath(eventHref(eventId));
  revalidatePath(eventEditHref(eventId));
}

/* -------------------------------------------------------------- the guest */

export async function answerMeetup(
  _previous: ActionResult<MyMeetupGuest> | undefined,
  form: FormData,
): Promise<ActionResult<MyMeetupGuest>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  const eventId = eventIdOf(form);
  const write = answerOf(form);
  if (eventId === null || write === null) return failure('That answer could not be read.');
  try {
    const guest = await apiFetch<MyMeetupGuest>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${guestsPath(eventId)}/me`,
      body: write,
      accessToken: token,
    });
    revalidateEvent(eventId);
    return success(guest);
  } catch (error) {
    return refusalFrom(error, 'Your answer could not be saved.');
  }
}

const CodeRequestSchema = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(1).max(80),
});

export async function requestMeetupCode(
  _previous: ActionResult<{ email: string; name: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ email: string; name: string }>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const eventId = eventIdOf(form);
  const parsed = CodeRequestSchema.safeParse({
    email: text(form, 'email'),
    name: text(form, 'name'),
  });
  if (eventId === null) return failure('That event could not be found.');
  if (!parsed.success)
    return fromZod(parsed.error, 'Give your name and an email we can send a code to.');
  try {
    const answer = await apiFetch<{ sent?: true; retryAfterSeconds?: number }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${guestsPath(eventId)}/email-code`,
      body: parsed.data,
    });
    if (answer.retryAfterSeconds !== undefined) {
      return failure(`Please wait ${answer.retryAfterSeconds} seconds before asking again.`, {
        code: 'throttled',
      });
    }
    return success(parsed.data);
  } catch (error) {
    return refusalFrom(error, 'The code could not be sent.');
  }
}

export async function verifyMeetupCode(
  _previous: ActionResult<MyMeetupGuest> | undefined,
  form: FormData,
): Promise<ActionResult<MyMeetupGuest>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const eventId = eventIdOf(form);
  const write = answerOf(form);
  const who = CodeRequestSchema.safeParse({ email: text(form, 'email'), name: text(form, 'name') });
  const code = z
    .string()
    .regex(/^\d{6}$/u)
    .safeParse(text(form, 'code'));
  if (eventId === null || write === null || !who.success)
    return failure('That answer could not be read.');
  if (!code.success) {
    return failure('Enter the six-digit code from the email.', {
      fieldErrors: [
        { path: 'code', code: 'invalid', message: 'Enter the six-digit code from the email.' },
      ],
    });
  }
  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${guestsPath(eventId)}/email-code/verify`,
      body: { ...who.data, code: code.data, answer: write },
    });
    const pass = MeetupGuestPassSchema.parse(payload);
    await keepGuestPass(eventId, pass.pass, pass.expiresAt);
    revalidateEvent(eventId);
    return success(pass.guest);
  } catch (error) {
    return refusalFrom(error, 'Your answer could not be saved.');
  }
}

export async function answerMeetupWithPass(
  _previous: ActionResult<MyMeetupGuest> | undefined,
  form: FormData,
): Promise<ActionResult<MyMeetupGuest>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const eventId = eventIdOf(form);
  const write = answerOf(form);
  const pass = await guestPassFor();
  if (eventId === null || write === null) return failure('That answer could not be read.');
  if (pass === undefined)
    return failure('Prove your email again to change your answer.', { code: 'not_found' });
  try {
    const guest = await apiFetch<MyMeetupGuest>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${guestsPath(eventId)}/pass`,
      body: write,
      guestPass: pass,
    });
    revalidateEvent(eventId);
    return success(guest);
  } catch (error) {
    return refusalFrom(error, 'Your answer could not be saved.');
  }
}

/* -------------------------------------------------------------- the hosts */

const DecisionSchema = z.enum(['approve', 'decline', 'admit']);

export async function decideMeetupGuest(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  const eventId = eventIdOf(form);
  const guestId = IdSchema.safeParse(text(form, 'guestId'));
  const decision = DecisionSchema.safeParse(text(form, 'decision'));
  if (eventId === null || !guestId.success || !decision.success) {
    return failure('That decision could not be read.');
  }
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${guestsPath(eventId)}/${encodeURIComponent(guestId.data)}/${decision.data}`,
      accessToken: token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return refusalFrom(error, 'That decision could not be saved.');
  }
}

export async function saveMeetupRsvpSettings(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.');
  const capacity = text(form, 'capacity');
  // The deadline on the event's own clock (`MeetupGuestsPanel`), made an instant here.
  const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/u.exec(text(form, 'closesAtLocal') ?? '');
  const zone = text(form, 'timezone') ?? 'UTC';
  const closesAt =
    local === null
      ? undefined
      : zonedLocalToIso({ date: local[1] ?? '', time: local[2] ?? '' }, zone);
  const parsed = MeetupRsvpSettingsWriteSchema.safeParse({
    capacity: capacity === undefined ? null : Number(capacity),
    ...(closesAt === undefined ? {} : { closesAt }),
    maxGuests: Number(text(form, 'maxGuests') ?? '0'),
    questions: jsonOr(text(form, 'questions'), []),
    options: {
      allowMaybe: form.get('allowMaybe') === 'on',
      approvalRequired: form.get('approvalRequired') === 'on',
      plusOneNamesRequired: form.get('plusOneNamesRequired') === 'on',
      shareLinkRsvp: form.get('shareLinkRsvp') === 'on',
      hideGuestList: form.get('hideGuestList') === 'on',
      hideGuestCount: form.get('hideGuestCount') === 'on',
      // TASK-174 (q1280).
      remindersEnabled: form.get('remindersEnabled') === 'on',
      // TASK-175 (q1283).
      guestUploads: form.get('guestUploads') === 'on',
    },
  });
  if (!parsed.success) return fromZod(parsed.error, 'Those settings could not be saved.');
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `${guestsPath(eventId)}/settings`,
      body: parsed.data,
      accessToken: token,
    });
    revalidateEvent(eventId);
    return success(null);
  } catch (error) {
    return refusalFrom(error, 'Those settings could not be saved.');
  }
}

/* --------------------------------------------------------------- the door */

/**
 * A Going guest's attendee code (`POST …/guests/me/qr`), signed in or with the
 * guest pass this page's cookie holds. Every ask replaces the last code.
 */
export async function mintMeetupCode(
  _previous: ActionResult<AttendeeQr> | undefined,
  form: FormData,
): Promise<ActionResult<AttendeeQr>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const eventId = eventIdOf(form);
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });
  const [token, pass] = await Promise.all([accessToken(), guestPassFor()]);
  if (token === undefined && pass === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  try {
    return success(
      AttendeeQrSchema.parse(
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'POST',
          path: `${guestsPath(eventId)}/me/qr`,
          ...(token === undefined ? { guestPass: pass } : { accessToken: token }),
        }),
      ),
    );
  } catch (error) {
    return refusalFrom(error, 'Your code could not be made.');
  }
}

/** The hosts scan a guest's code (`POST …/guests/check-ins`). */
export async function scanMeetupCode(
  _previous: ActionResult<MeetupCheckIn> | undefined,
  form: FormData,
): Promise<ActionResult<MeetupCheckIn>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  const eventId = eventIdOf(form);
  const scan = CheckInScanSchema.safeParse({ token: text(form, 'token') });
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });
  if (!scan.success) {
    return failure('Scan or type the guest’s code.', {
      fieldErrors: [{ path: 'token', code: 'invalid', message: 'Scan or type the guest’s code.' }],
    });
  }
  try {
    const result = MeetupCheckInSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${guestsPath(eventId)}/check-ins`,
        body: scan.data,
        accessToken: token,
      }),
    );
    revalidateEvent(eventId);
    return success(result);
  } catch (error) {
    return refusalFrom(error, 'That code could not be checked in.');
  }
}

const CheckInModeSchema = z.enum(['in', 'undo']);

/** The hosts check a guest in by hand, or undo it (`POST`/`DELETE …/guests/:id/check-in`). */
export async function checkInMeetupGuest(
  _previous: ActionResult<MeetupCheckIn> | undefined,
  form: FormData,
): Promise<ActionResult<MeetupCheckIn>> {
  const refused = await guardOrigin(form);
  if (refused !== null) return refused;
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  const eventId = eventIdOf(form);
  const guestId = IdSchema.safeParse(text(form, 'guestId'));
  const mode = CheckInModeSchema.safeParse(text(form, 'mode'));
  if (eventId === null || !guestId.success || !mode.success) {
    return failure('That check-in could not be read.');
  }
  try {
    const result = MeetupCheckInSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: mode.data === 'in' ? 'POST' : 'DELETE',
        path: `${guestsPath(eventId)}/${encodeURIComponent(guestId.data)}/check-in`,
        accessToken: token,
      }),
    );
    revalidateEvent(eventId);
    return success(result);
  } catch (error) {
    return refusalFrom(error, 'That check-in could not be saved.');
  }
}
