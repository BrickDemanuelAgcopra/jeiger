'use server';

/**
 * The official-events console's writes (P88f · `SOC-4`, feature map §19 "Staff
 * permissions, events CMS", §40 Events ▸ Community/Elite; ADR-114).
 *
 * | Action | Route |
 * | --- | --- |
 * | `createOfficialEventAction` | `POST /admin/community/events` |
 * | `updateOfficialEventAction` | `PATCH /admin/community/events/:id` |
 * | `transitionOfficialEventAction` | `POST …/:id/{publish,cancel,archive,restore}`, `DELETE …/:id` |
 *
 * Every one asks `permission.community.manage`, which is what those routes ask
 * — never `permission.community.read`, which is what the page is drawn with, so
 * a Read-only Auditor sees the console and no control on it.
 *
 * ## Why this is the one Events screen that writes
 *
 * P55 built the Events consoles read-only because an event has an owner with a
 * lock and an audit trail, and a console acting for them would be a transition
 * with no honest actor. An **official** event's owner *is* the community team
 * (P88c): the console is its door, `EventService` refuses the kind through
 * every other one, and each write is audited in its own transaction there.
 *
 * ## A refusal is the API's sentence
 *
 * The two refusals that matter most are worded by the API already: 403
 * `capability` with `reason: 'flag'` is `community_events` being off for the
 * event's country (a switch, not a plan — the staff member's plan is never
 * asked), and 409 `not_cancellable` names the cut-off in minutes. So the
 * envelope's message is shown as it is, with its field errors bound to the
 * controls that sent them.
 *
 * ## Every success navigates
 *
 * A create lands on the new event's page; a transition changes which controls
 * the page draws (a published event has no Publish button); an edit returns to
 * the URL it is already on. P85e's rule: on a dynamic page returning to its own
 * URL, `revalidatePath` and `redirect` each do nothing alone, so both are
 * called, with a closed-list outcome the page reads back.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  OFFICIAL_EVENTS_MANAGE,
  OFFICIAL_EVENTS_PATH,
  OFFICIAL_EVENT_OUTCOME_OF,
  OFFICIAL_EVENT_TRANSITIONS,
  officialEventBodyOf,
  officialEventPath,
  type OfficialEventOutcome,
} from '@/lib/official-events';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const ROUTE = '/admin/community/events';

export interface OfficialEventWriteResult {
  readonly eventId: string;
}

type Result = ActionResult<OfficialEventWriteResult>;

export async function createOfficialEventAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, OFFICIAL_EVENTS_MANAGE);
  if (!guard.ok) return guard;

  const read = officialEventBodyOf(form, 'create');
  if (!read.ok) {
    return failure('Some of that needs another look.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  let eventId: string;
  try {
    const created = await apiFetch<{ id: string }>({
      method: 'POST',
      path: ROUTE,
      body: read.body,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    eventId = created.id;
  } catch (error) {
    return apiFailure(error, 'The event could not be created.');
  }

  revalidatePath(OFFICIAL_EVENTS_PATH);
  // Outside the `try`: `redirect()` throws.
  redirect(done(officialEventPath(eventId), 'created'));
}

export async function updateOfficialEventAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, OFFICIAL_EVENTS_MANAGE);
  if (!guard.ok) return guard;

  const id = z.uuid().safeParse(form.get('eventId'));
  if (!id.success) return failure('That event could not be identified.');

  const read = officialEventBodyOf(form, 'update');
  if (!read.ok) {
    return failure('Some of that needs another look.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch({
      method: 'PATCH',
      path: `${ROUTE}/${id.data}`,
      body: read.body,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The event could not be saved.');
  }

  revalidatePath(officialEventPath(id.data));
  redirect(done(officialEventPath(id.data), 'saved'));
}

const TransitionSchema = z.object({
  eventId: z.uuid(),
  transition: z.enum(OFFICIAL_EVENT_TRANSITIONS),
  reason: z.string().trim().max(2_000).optional(),
});

export async function transitionOfficialEventAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, OFFICIAL_EVENTS_MANAGE);
  if (!guard.ok) return guard;

  const reason = form.get('reason');
  const parsed = TransitionSchema.safeParse({
    eventId: form.get('eventId'),
    transition: form.get('transition'),
    ...(typeof reason === 'string' ? { reason } : {}),
  });
  if (!parsed.success) return failure('That change could not be read.');
  const { eventId, transition } = parsed.data;

  if (transition === 'cancel' && (parsed.data.reason ?? '').length === 0) {
    return failure('A cancellation needs a reason — it is what the people coming will read.', {
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Say why it is off.' }],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch({
      method: transition === 'delete' ? 'DELETE' : 'POST',
      path: transition === 'delete' ? `${ROUTE}/${eventId}` : `${ROUTE}/${eventId}/${transition}`,
      // `PublishEventDto.announce` is left out: a standalone event has no
      // members to announce it to (the route's own description).
      ...(transition === 'cancel'
        ? { body: { reason: parsed.data.reason } }
        : transition === 'delete'
          ? {}
          : { body: {} }),
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That change could not be made.');
  }

  revalidatePath(OFFICIAL_EVENTS_PATH);
  const outcome = OFFICIAL_EVENT_OUTCOME_OF[transition];
  // A deleted draft has no page to come back to.
  redirect(
    transition === 'delete'
      ? done(OFFICIAL_EVENTS_PATH, outcome)
      : done(officialEventPath(eventId), outcome),
  );
}

function done(path: string, outcome: OfficialEventOutcome): string {
  return `${path}?done=${outcome}`;
}

/** The API's own message and field errors, so a 403 or a 409 says what actually happened. */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
