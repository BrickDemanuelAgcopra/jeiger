'use server';

/**
 * Save an event's Invitation Style (TASK-172 · `EVT-15`; PRD §12 q1272).
 *
 * One form, one call: `PUT /events/:eventId/invitation-style`. The fields are
 * read into the contracts' own `InvitationStyleWriteSchema` first, so "a
 * preset or a custom hue, never both" is refused here with the same sentence
 * the API would give, and a custom poster or hue the plan does not include
 * comes back as the API's named denial.
 */

import { revalidatePath } from 'next/cache';
import { InvitationStyleWriteSchema } from '@jeiger/contracts';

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
import { accessToken } from '@/lib/server/session';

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

/** A blank field is "none", so an unpicked template or poster reads as null. */
function nullable(form: FormData, name: string): string | null {
  const value = form.get(name);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export async function saveInvitationStyle(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  const eventId = nullable(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.');

  const hue = nullable(form, 'customHue');
  const parsed = InvitationStyleWriteSchema.safeParse({
    templateId: nullable(form, 'templateId'),
    posterMediaId: nullable(form, 'posterMediaId'),
    palette: nullable(form, 'palette'),
    customHue: hue === null ? null : Number(hue),
    font: nullable(form, 'font'),
    effect: nullable(form, 'effect'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That style could not be saved.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `/events/${encodeURIComponent(eventId)}/invitation-style`,
      body: parsed.data,
      accessToken: guarded.token,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message || 'That style could not be saved.', {
        code: error.denyReason === undefined ? error.code : `denied:${error.denyReason}`,
        fieldErrors: error.fieldErrors,
      });
    }
    return failure('That style could not be saved.');
  }
  revalidatePath(eventHref(eventId));
  revalidatePath(eventEditHref(eventId));
  return success(null);
}
