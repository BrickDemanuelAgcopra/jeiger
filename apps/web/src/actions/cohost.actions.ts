'use server';

/**
 * Co-hosts of a Meetup Event (TASK-171 · `EVT-14`; PRD §12 q1268, q1271).
 *
 * Five forms, each a thin hop to `/events/:eventId/cohosts…`, where the rules
 * live (`CohostService`): the creator invites, takes somebody off and hands
 * over; the invitee accepts or declines; a co-host leaves. Every one checks
 * the origin and the CSRF token, needs a session, and forwards the
 * `Idempotency-Key` the page minted for that decision where the API asks for
 * one — so a double-click is one invitation, and a later visit is a new key.
 */

import { revalidatePath } from 'next/cache';
import { IdSchema } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { eventEditHref, eventHref } from '@/lib/event-form';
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

function idOf(form: FormData, name: string): string | null {
  const value = form.get(name);
  const parsed = IdSchema.safeParse(typeof value === 'string' ? value.trim() : undefined);
  return parsed.success ? parsed.data : null;
}

const KeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

function keyOf(form: FormData): string | null {
  const parsed = KeySchema.safeParse(form.get('idempotencyKey'));
  return parsed.success ? parsed.data : null;
}

/** The API's own sentence and reason, so the form can say what to change. */
function refusalFrom(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message || fallback, {
    code: error.denyReason ?? error.code,
  });
}

const cohostsPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}/cohosts`;

function revalidateEvent(eventId: string): void {
  revalidatePath(eventHref(eventId));
  revalidatePath(eventEditHref(eventId));
}

async function call(
  token: string,
  request: { method: 'POST' | 'DELETE'; path: string; body?: unknown; idempotencyKey?: string },
): Promise<void> {
  await apiFetch<unknown>({
    forward: await forwardedFromHeaders(),
    method: request.method,
    path: request.path,
    ...(request.body === undefined ? {} : { body: request.body }),
    ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
    accessToken: token,
  });
}

/* ------------------------------------------------------------------ actions */

/** The creator asks `userId` (somebody the picker offered) to co-host. */
export async function inviteCohost(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const userId = idOf(form, 'userId');
  const key = keyOf(form);
  if (eventId === null || userId === null || key === null) {
    return failure('That invitation could not be read.');
  }
  try {
    await call(guarded.token, {
      method: 'POST',
      path: cohostsPath(eventId),
      body: { userId },
      idempotencyKey: key,
    });
  } catch (error) {
    return refusalFrom(error, 'They could not be asked to co-host.');
  }
  revalidateEvent(eventId);
  return success(null);
}

/** The creator takes `userId` off, or withdraws their invitation. */
export async function removeCohost(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const userId = idOf(form, 'userId');
  if (eventId === null || userId === null) return failure('That co-host could not be read.');
  try {
    await call(guarded.token, {
      method: 'DELETE',
      path: `${cohostsPath(eventId)}/${encodeURIComponent(userId)}`,
    });
  } catch (error) {
    return refusalFrom(error, 'They could not be taken off.');
  }
  revalidateEvent(eventId);
  return success(null);
}

/** The creator makes an accepted co-host the creator (before Send, q1271). */
export async function handOverToCohost(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const userId = idOf(form, 'userId');
  const key = keyOf(form);
  if (eventId === null || userId === null || key === null) {
    return failure('That hand-over could not be read.');
  }
  try {
    await call(guarded.token, {
      method: 'POST',
      path: `${cohostsPath(eventId)}/${encodeURIComponent(userId)}/creator`,
      idempotencyKey: key,
    });
  } catch (error) {
    return refusalFrom(error, 'The event could not be handed over.');
  }
  revalidateEvent(eventId);
  return success(null);
}

const AnswerSchema = z.enum(['accept', 'decline']);

/** The invitee's answer, from the event page. */
export async function answerCohostInvitation(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const answer = AnswerSchema.safeParse(form.get('answer'));
  const key = keyOf(form);
  if (eventId === null || !answer.success || key === null) {
    return failure('That answer could not be read.');
  }
  try {
    await call(guarded.token, {
      method: 'POST',
      path: `${cohostsPath(eventId)}/me/${answer.data}`,
      idempotencyKey: key,
    });
  } catch (error) {
    return refusalFrom(error, 'Your answer could not be saved.');
  }
  revalidateEvent(eventId);
  return success(null);
}

/** A co-host stops co-hosting. */
export async function leaveCohosting(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.');
  try {
    await call(guarded.token, { method: 'DELETE', path: `${cohostsPath(eventId)}/me` });
  } catch (error) {
    return refusalFrom(error, 'You could not be taken off.');
  }
  revalidateEvent(eventId);
  return success(null);
}
