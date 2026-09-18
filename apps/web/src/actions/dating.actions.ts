'use server';

/**
 * The dating writes — `DATE-1`…`DATE-7`, feature map §15 (P72 · TASK-072).
 *
 * ## The four steps every action here takes
 *
 * Same origin, CSRF, a session, then the contracts schema — exactly
 * `messaging.actions.ts`'s order. A Server Action is a public POST endpoint, and
 * the fact that its only caller sits on a signed-in page protects nothing.
 *
 * ## No `can()` check before a write
 *
 * Every gated route here (`backtrack`, `extend`, `rematch`, `incognito`,
 * `travel`, `filters/advanced`) carries `@Requires()` on the API, and the
 * spending routes (SuperSwipe, Note, Spotlight) ask the wallet, which asks
 * `can()`. Asking first would be a second request that could only agree or be
 * stale. The page uses the peeked decision to draw an upgrade prompt *instead*
 * of the control; the action reports the pipeline's refusal when it happens
 * anyway, with the step as its `code` (`plan`, `mode`, `quota`…) so a form
 * branches on the reason and never on the wording.
 *
 * ## Suggest a Date navigates itself
 *
 * Its success changes what the viewer should be looking at (the Date Event
 * form), and the P52 rule is that such an action calls `redirect()` rather than
 * leaving a client effect to wait for an answer the re-render would unmount.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  DatingAdvancedFiltersSchema,
  DatingBasicFiltersSchema,
  DatingNoteRequestSchema,
  DatingSuperSwipeRequestSchema,
  DatingSwipeRequestSchema,
  DatingUnmatchRequestSchema,
  DateShareWriteSchema,
  EventDraftWriteSchema,
  SnoozeInputSchema,
  TravelSetSchema,
  type DatingAdvancedFilters,
  type DatingBacktrackResult,
  type DatingBasicFilters,
  type DatingMatch,
  type DatingSignalResult,
  type DatingSpotlightResult,
  type DatingSwipeResult,
  type DatingUnmatchResult,
  type DatingVisibility,
  type DateShareCreated,
  type EventDraft,
  type MyTravel,
} from '@jeiger/contracts';

import { ApiError, apiFetch, type ApiRequest } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { resetsAtOf } from '@/lib/dating-view';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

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
 * An API refusal as a failure. The `code` is `can()`'s step or the dating rule's
 * own reason when the envelope names one (`details.reason`), otherwise the
 * envelope's code — so `quota`, `plan` and `already_swiped` reach the form as
 * themselves. A quota's `resetsAt` rides along in `details`.
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  const resetsAt = resetsAtOf(error.envelope.details);
  return failure(error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.denyReason ?? error.code,
    ...(resetsAt === undefined ? {} : { details: { resetsAt } }),
  });
}

/** One authenticated call, with the edge headers forwarded (the region decides rules here). */
async function call<T>(token: string, request: Omit<ApiRequest, 'accessToken'>): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

function revalidateDating(): void {
  revalidatePath('/dating', 'layout');
}

/* ------------------------------------------------------------------ deck */

/** `POST /me/dating/swipes` — like (right) or pass (left). */
export async function swipe(
  _previous: ActionResult<DatingSwipeResult> | undefined,
  form: FormData,
): Promise<ActionResult<DatingSwipeResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = DatingSwipeRequestSchema.safeParse({
    targetId: field(form, 'targetId'),
    action: field(form, 'action'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That could not be sent.');

  try {
    const result = await call<DatingSwipeResult>(guarded.token, {
      method: 'POST',
      path: '/me/dating/swipes',
      body: parsed.data,
    });
    revalidateDating();
    return success(result);
  } catch (error) {
    return fromApi(error, 'That could not be sent.');
  }
}

/** `POST /me/dating/swipes/backtrack` — undo the last pass. */
export async function backtrack(
  _previous: ActionResult<DatingBacktrackResult> | undefined,
  form: FormData,
): Promise<ActionResult<DatingBacktrackResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const result = await call<DatingBacktrackResult>(guarded.token, {
      method: 'POST',
      path: '/me/dating/swipes/backtrack',
      body: {},
    });
    revalidateDating();
    return success(result);
  } catch (error) {
    return fromApi(error, 'Nothing could be undone.');
  }
}

/** `POST /me/dating/superswipes` — a like carrying a SuperSwipe, spent from the wallet. */
export async function superSwipe(
  _previous: ActionResult<DatingSignalResult> | undefined,
  form: FormData,
): Promise<ActionResult<DatingSignalResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = DatingSuperSwipeRequestSchema.safeParse({ targetId: field(form, 'targetId') });
  if (!parsed.success) return fromZod(parsed.error, 'That SuperSwipe could not be sent.');

  try {
    const result = await call<DatingSignalResult>(guarded.token, {
      method: 'POST',
      path: '/me/dating/superswipes',
      body: parsed.data,
    });
    revalidateDating();
    return success(result);
  } catch (error) {
    return fromApi(error, 'That SuperSwipe could not be sent.');
  }
}

/** `POST /me/dating/notes` — a like carrying a Note, spent from the wallet. */
export async function sendNote(
  _previous: ActionResult<DatingSignalResult> | undefined,
  form: FormData,
): Promise<ActionResult<DatingSignalResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = DatingNoteRequestSchema.safeParse({
    targetId: field(form, 'targetId'),
    text: field(form, 'text'),
    anchor: null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That Note could not be sent.');

  try {
    const result = await call<DatingSignalResult>(guarded.token, {
      method: 'POST',
      path: '/me/dating/notes',
      body: parsed.data,
    });
    revalidateDating();
    return success(result);
  } catch (error) {
    return fromApi(error, 'That Note could not be sent.');
  }
}

/** `POST /me/dating/spotlight` — one credit, one window (queued behind a running one). */
export async function startSpotlight(
  _previous: ActionResult<DatingSpotlightResult> | undefined,
  form: FormData,
): Promise<ActionResult<DatingSpotlightResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const result = await call<DatingSpotlightResult>(guarded.token, {
      method: 'POST',
      path: '/me/dating/spotlight',
      body: {},
    });
    revalidateDating();
    return success(result);
  } catch (error) {
    return fromApi(error, 'Spotlight could not be started.');
  }
}

/* --------------------------------------------------------------- filters */

function numberOrNull(form: FormData, name: string): number | null {
  const value = field(form, name);
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/** `PUT /me/dating/filters` — the basic filters, never gated. */
export async function saveBasicFilters(
  _previous: ActionResult<DatingBasicFilters> | undefined,
  form: FormData,
): Promise<ActionResult<DatingBasicFilters>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = DatingBasicFiltersSchema.safeParse({
    ageMin: numberOrNull(form, 'ageMin'),
    ageMax: numberOrNull(form, 'ageMax'),
    distanceKm: numberOrNull(form, 'distanceKm'),
    verifiedOnly: form.get('verifiedOnly') === 'on',
    languages: form.getAll('languages').filter((value) => typeof value === 'string'),
    similarInterests: form.get('similarInterests') === 'on',
    showOthersWhenExhausted: form.get('showOthersWhenExhausted') === 'on',
  });
  if (!parsed.success) return fromZod(parsed.error, 'Those filters could not be saved.');

  try {
    await call<unknown>(guarded.token, {
      method: 'PUT',
      path: '/me/dating/filters',
      body: parsed.data,
    });
    revalidateDating();
    return success(parsed.data);
  } catch (error) {
    return fromApi(error, 'Those filters could not be saved.');
  }
}

/**
 * `PUT /me/dating/filters/advanced` — `@Requires('filters.advanced')`.
 *
 * The form names each control `adv.<fieldKey>` (options) or `adv.<fieldKey>.min`
 * / `.max` (a number field). Which shape a key takes is the field's type, and
 * the API resolves it against the catalogue again — this only assembles.
 */
export async function saveAdvancedFilters(
  _previous: ActionResult<DatingAdvancedFilters> | undefined,
  form: FormData,
): Promise<ActionResult<DatingAdvancedFilters>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const assembled: Record<string, unknown> = {};
  const ranges = new Map<string, { min?: number; max?: number }>();
  for (const [name, value] of form.entries()) {
    if (typeof value !== 'string' || value.length === 0 || !name.startsWith('adv.')) continue;
    const rest = name.slice(4);
    const bound = /^(.+)\.(min|max)$/u.exec(rest);
    if (bound !== null) {
      const key = bound[1] ?? '';
      const range = ranges.get(key) ?? {};
      range[bound[2] as 'min' | 'max'] = Number(value);
      ranges.set(key, range);
      continue;
    }
    const list = (assembled[rest] as string[] | undefined) ?? [];
    list.push(value);
    assembled[rest] = list;
  }
  for (const [key, range] of ranges) assembled[key] = range;

  const parsed = DatingAdvancedFiltersSchema.safeParse(assembled);
  if (!parsed.success) return fromZod(parsed.error, 'Those filters could not be saved.');

  try {
    await call<unknown>(guarded.token, {
      method: 'PUT',
      path: '/me/dating/filters/advanced',
      body: { filters: parsed.data },
    });
    revalidateDating();
    return success(parsed.data);
  } catch (error) {
    return fromApi(error, 'Those filters could not be saved.');
  }
}

/* --------------------------------------------------------------- matches */

async function matchWrite<T>(
  form: FormData,
  segment: 'extend' | 'rematch' | 'unmatch' | 'verification-request',
  body: unknown,
  fallback: string,
): Promise<ActionResult<T>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const matchId = field(form, 'matchId');
  if (matchId === undefined) return failure(fallback);

  try {
    const result = await call<T>(guarded.token, {
      method: 'POST',
      path: `/me/dating/matches/${encodeURIComponent(matchId)}/${segment}`,
      body,
    });
    revalidateDating();
    revalidatePath('/messages', 'layout');
    return success(result);
  } catch (error) {
    return fromApi(error, fallback);
  }
}

/** `POST /me/dating/matches/:id/extend` — `@Requires('dating.extend')`. */
export async function extendMatch(
  _previous: ActionResult<DatingMatch> | undefined,
  form: FormData,
): Promise<ActionResult<DatingMatch>> {
  return matchWrite(form, 'extend', {}, 'That match could not be extended.');
}

/** `POST /me/dating/matches/:id/rematch` — `@Requires('dating.rematch')`. */
export async function rematch(
  _previous: ActionResult<DatingMatch> | undefined,
  form: FormData,
): Promise<ActionResult<DatingMatch>> {
  return matchWrite(form, 'rematch', {}, 'That match could not be reopened.');
}

/** `POST /me/dating/matches/:id/unmatch`, optionally filing a report in the same act. */
export async function unmatch(
  _previous: ActionResult<DatingUnmatchResult> | undefined,
  form: FormData,
): Promise<ActionResult<DatingUnmatchResult>> {
  const reason = field(form, 'reportReason');
  const note = field(form, 'reportNote');
  const parsed = DatingUnmatchRequestSchema.safeParse(
    reason === undefined ? {} : { report: { reason, ...(note === undefined ? {} : { note }) } },
  );
  if (!parsed.success) return fromZod(parsed.error, 'That could not be done.');
  return matchWrite(form, 'unmatch', parsed.data, 'That could not be done.');
}

/** `POST /me/dating/matches/:id/verification-request` — "ask to verify" (P70, once per match). */
export async function askToVerify(
  _previous: ActionResult<unknown> | undefined,
  form: FormData,
): Promise<ActionResult<unknown>> {
  return matchWrite(form, 'verification-request', {}, 'That request could not be sent.');
}

/**
 * Suggest a Date (P69 · `DATE-6`): `POST /events/drafts { type: 'date', matchId }`,
 * then straight into the Date Event form on the draft.
 */
export async function suggestDate(
  _previous: ActionResult<EventDraft> | undefined,
  form: FormData,
): Promise<ActionResult<EventDraft>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = EventDraftWriteSchema.safeParse({ type: 'date', matchId: field(form, 'matchId') });
  if (!parsed.success) return fromZod(parsed.error, 'A date could not be suggested.');

  let draft: EventDraft;
  try {
    draft = await call<EventDraft>(guarded.token, {
      method: 'POST',
      path: '/events/drafts',
      body: parsed.data,
    });
  } catch (error) {
    return fromApi(error, 'A date could not be suggested.');
  }
  redirect(`/events/new?draft=${encodeURIComponent(draft.id)}`);
}

/* ------------------------------------------------ snooze, incognito, travel */

/** `PUT /me/dating/snooze` — one of the offered durations; empty means indefinite. */
export async function snooze(
  _previous: ActionResult<DatingVisibility> | undefined,
  form: FormData,
): Promise<ActionResult<DatingVisibility>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const hours = field(form, 'durationHours');
  const statusKey = field(form, 'statusKey');
  const parsed = SnoozeInputSchema.safeParse({
    durationHours: hours === undefined || hours === 'indefinite' ? null : Number(hours),
    ...(statusKey === undefined ? {} : { statusKey }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Snooze could not be turned on.');

  return visibilityWrite(
    guarded.token,
    'PUT',
    '/me/dating/snooze',
    parsed.data,
    'Snooze could not be turned on.',
  );
}

/** `DELETE /me/dating/snooze` — waking is never gated. */
export async function wake(
  _previous: ActionResult<DatingVisibility> | undefined,
  form: FormData,
): Promise<ActionResult<DatingVisibility>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  return visibilityWrite(
    guarded.token,
    'DELETE',
    '/me/dating/snooze',
    undefined,
    'Snooze could not be turned off.',
  );
}

/** `PUT`/`DELETE /me/dating/incognito` — on is `@Requires('dating.incognito')`, off never gated. */
export async function setIncognito(
  _previous: ActionResult<DatingVisibility> | undefined,
  form: FormData,
): Promise<ActionResult<DatingVisibility>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const on = form.get('enabled') === 'on';
  return visibilityWrite(
    guarded.token,
    on ? 'PUT' : 'DELETE',
    '/me/dating/incognito',
    on ? {} : undefined,
    'Incognito could not be changed.',
  );
}

async function visibilityWrite(
  token: string,
  method: 'PUT' | 'DELETE',
  path: string,
  body: unknown,
  fallback: string,
): Promise<ActionResult<DatingVisibility>> {
  try {
    const result = await call<DatingVisibility>(token, {
      method,
      path,
      ...(body === undefined ? {} : { body }),
    });
    revalidateDating();
    return success(result);
  } catch (error) {
    return fromApi(error, fallback);
  }
}

/** `PUT /me/dating/travel` — `@Requires('geo.travel_mode')`. */
export async function startTravel(
  _previous: ActionResult<MyTravel> | undefined,
  form: FormData,
): Promise<ActionResult<MyTravel>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = TravelSetSchema.safeParse({ locationId: field(form, 'locationId') });
  if (!parsed.success) return fromZod(parsed.error, 'Choose a city first.');

  try {
    const result = await call<MyTravel>(guarded.token, {
      method: 'PUT',
      path: '/me/dating/travel',
      body: parsed.data,
    });
    revalidateDating();
    return success(result);
  } catch (error) {
    return fromApi(error, 'Travel Mode could not be turned on.');
  }
}

/** `DELETE /me/dating/travel` — coming home is never gated. */
export async function endTravel(
  _previous: ActionResult<{ home: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ home: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    await call<unknown>(guarded.token, { method: 'DELETE', path: '/me/dating/travel' });
    revalidateDating();
    return success({ home: true });
  } catch (error) {
    return fromApi(error, 'Travel Mode could not be turned off.');
  }
}

/* ------------------------------------------------------------ share date */

/**
 * `POST /events/:eventId/share-date` — the one time the link is returned.
 *
 * Contacts arrive as parallel `contactName`/`contactValue` rows; a value with
 * an `@` is an address, anything else a number (the schema checks both).
 */
export async function shareDate(
  _previous: ActionResult<DateShareCreated> | undefined,
  form: FormData,
): Promise<ActionResult<DateShareCreated>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const eventId = field(form, 'eventId');
  if (eventId === undefined) return failure('That date could not be shared.');

  const names = form.getAll('contactName');
  const values = form.getAll('contactValue');
  const contacts = names
    .map((name, index) => ({
      name: typeof name === 'string' ? name.trim() : '',
      value: typeof values[index] === 'string' ? (values[index] as string).trim() : '',
    }))
    .filter((row) => row.name.length > 0 || row.value.length > 0)
    .map((row) =>
      row.value.includes('@')
        ? { name: row.name, email: row.value }
        : { name: row.name, phone: row.value },
    );

  const parsed = DateShareWriteSchema.safeParse(contacts.length === 0 ? {} : { contacts });
  if (!parsed.success) return fromZod(parsed.error, 'Check the contacts and try again.');

  try {
    const created = await call<DateShareCreated>(guarded.token, {
      method: 'POST',
      path: `/events/${encodeURIComponent(eventId)}/share-date`,
      body: parsed.data,
    });
    // No revalidate: the page must keep showing the link it was just handed,
    // and a re-render would read the share back without it.
    return success(created);
  } catch (error) {
    return fromApi(error, 'That date could not be shared.');
  }
}

/** `DELETE /events/:eventId/share-date` — off at once; idempotent. */
export async function revokeDateShare(
  _previous: ActionResult<{ revoked: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ revoked: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const eventId = field(form, 'eventId');
  if (eventId === undefined) return failure('That link could not be turned off.');

  try {
    await call<unknown>(guarded.token, {
      method: 'DELETE',
      path: `/events/${encodeURIComponent(eventId)}/share-date`,
    });
    revalidatePath(`/events/${eventId}`);
    return success({ revoked: true });
  } catch (error) {
    return fromApi(error, 'That link could not be turned off.');
  }
}
