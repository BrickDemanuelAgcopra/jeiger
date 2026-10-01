'use server';

/**
 * Send an organizer broadcast about an event (`NOT-1`, `SOC-4`; P88d ·
 * TASK-088d over P88a's `POST /broadcasts`; ADR-112).
 *
 * P28's four steps: same-origin + CSRF, the shape, the session, then the API.
 *
 * ## What the browser may choose, and what it may not
 *
 * The **subject type** is not a form field: this app's composer is the
 * event's, so `subjectType` is `event` here and the id is the one in the page
 * the form was drawn on. The audience, the people ticked and the copy are the
 * organizer's to choose, and the API re-asks every one of them — whether this
 * account may address the event, whether each person picked is still in it,
 * the lengths, and the two throttle windows.
 *
 * ## Refusals keep what a person can act on
 *
 * - **429 `throttled`** keeps `scope`, `resetsAt`, `max` and `windowHours` in
 *   `details`, so the composer words "try again in 3 hours" rather than "too
 *   many requests".
 * - **422** field errors ride in `details.fieldErrors` (the platform
 *   convention) and are mapped to `FieldError` paths by the contracts' reader,
 *   so "title too long" lands under the title.
 * - **403 `flag`** is the switch turned off between drawing and sending.
 *
 * ## Success navigates
 *
 * The campaign list the page renders changes, so the action `redirect()`s with
 * the new id (P52), revalidating first — the destination differs from this
 * page by a query string alone, and the router would otherwise serve the list
 * it already had (P85e).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  BROADCAST_AUDIENCE_KINDS,
  BROADCAST_BODY_HARD_MAX,
  BROADCAST_CUSTOM_MAX,
  BROADCAST_TITLE_HARD_MAX,
  BroadcastViewSchema,
  IdSchema,
  broadcastFieldErrorsOf,
  broadcastThrottleOf,
} from '@jeiger/contracts';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { BROADCAST_FIELDS, BROADCAST_SENT_PARAM, eventBroadcastsHref } from '@/lib/broadcast-view';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

/**
 * The body as the form sends it. The hard ceilings, not the configured
 * lengths: those are the API's to apply and it answers them field by field.
 */
const SendFormSchema = z
  .object({
    subjectId: IdSchema,
    // An event's composer: a saved segment is a group's or a network's (P100e).
    audience: z.enum(BROADCAST_AUDIENCE_KINDS).exclude(['segment']),
    userIds: z.array(IdSchema).max(BROADCAST_CUSTOM_MAX),
    title: z.string().trim().min(1, 'Give the broadcast a title.').max(BROADCAST_TITLE_HARD_MAX),
    body: z.string().trim().min(1, 'Write the message.').max(BROADCAST_BODY_HARD_MAX),
  })
  .superRefine((value, context) => {
    if (value.audience === 'custom' && value.userIds.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['audience', 'userIds'],
        message: 'Pick at least one person.',
      });
    }
  });

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** Throttle facts as the strings `ActionFailure.details` carries. */
function throttleDetails(error: ApiError): Readonly<Record<string, string>> | undefined {
  const throttle = broadcastThrottleOf(error.envelope.details);
  if (throttle === undefined) return undefined;
  return {
    scope: throttle.scope,
    resetsAt: throttle.resetsAt,
    max: String(throttle.max),
    windowHours: String(throttle.windowHours),
  };
}

function fromApi(error: unknown): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure('This broadcast could not be sent.');
  const details = throttleDetails(error);
  const fieldErrors = [...error.fieldErrors, ...broadcastFieldErrorsOf(error.envelope.details)];
  return failure(error.envelope.message || 'This broadcast could not be sent.', {
    fieldErrors,
    code: error.denyReason ?? error.code,
    ...(details === undefined ? {} : { details }),
  });
}

/** `POST /broadcasts` about the event this form was drawn for. */
export async function sendEventBroadcast(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  }

  const key = IdempotencyKeySchema.safeParse(text(form, BROADCAST_FIELDS.idempotencyKey));
  if (!key.success) {
    return failure('This broadcast could not be sent. Reload the page and try again.');
  }

  const parsed = SendFormSchema.safeParse({
    subjectId: text(form, BROADCAST_FIELDS.subjectId),
    audience: text(form, BROADCAST_FIELDS.audience),
    userIds: form
      .getAll(BROADCAST_FIELDS.userIds)
      .filter((value): value is string => typeof value === 'string'),
    title: text(form, BROADCAST_FIELDS.title),
    body: text(form, BROADCAST_FIELDS.body),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the broadcast before sending it.');
  const { subjectId, audience, userIds, title, body } = parsed.data;

  let sentId: string;
  try {
    const sent = BroadcastViewSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/broadcasts',
        body: {
          subjectType: 'event',
          subjectId,
          audience: audience === 'custom' ? { kind: 'custom', userIds } : { kind: audience },
          title,
          body,
        },
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
    sentId = sent.id;
  } catch (error) {
    return fromApi(error);
  }

  // Outside the try: `redirect()` works by throwing.
  const href = eventBroadcastsHref(subjectId);
  revalidatePath(href);
  redirect(`${href}?${BROADCAST_SENT_PARAM}=${encodeURIComponent(sentId)}`);
}
