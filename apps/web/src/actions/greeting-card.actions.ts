'use server';

/**
 * Greeting cards (TASK-176 · `EVT-17`; PRD §12 q1285): save (create or edit),
 * share, withdraw, delete — each one call to `/greeting-cards…`, the origin
 * and CSRF token checked first, a refusal given back as the API's sentence.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  GreetingCardSchema,
  GreetingCardShareSchema,
  GreetingCardWriteSchema,
  IdSchema,
  type GreetingCard,
  type GreetingCardShare,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

async function guard(form: FormData): Promise<string | ActionResult<never>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  return token === undefined
    ? failure('Please sign in to do that.', { code: 'unauthenticated' })
    : token;
}

function refused(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  const field = (error.envelope.details as { field?: unknown } | undefined)?.field;
  return failure(error.envelope.message || fallback, {
    code: error.denyReason === undefined ? error.code : `denied:${error.denyReason}`,
    ...(typeof field === 'string'
      ? { fieldErrors: [{ path: field, code: 'invalid', message: error.envelope.message }] }
      : {}),
  });
}

function text(form: FormData, name: string): string | null {
  const value = form.get(name);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Create (no `id`) or edit. A new card goes to its own page. */
export async function saveGreetingCard(
  _previous: ActionResult<GreetingCard> | undefined,
  form: FormData,
): Promise<ActionResult<GreetingCard>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const id = text(form, 'id');
  const hue = text(form, 'customHue');
  const usesHue = form.get('colourKind') === 'hue';
  const parsed = GreetingCardWriteSchema.safeParse({
    art: text(form, 'art') === 'none' ? null : text(form, 'art'),
    palette: usesHue ? null : text(form, 'palette'),
    customHue: usesHue && hue !== null ? Number(hue) : null,
    font: text(form, 'font'),
    effect: text(form, 'effect'),
    message: text(form, 'message') ?? '',
    toName: text(form, 'toName'),
    fromName: text(form, 'fromName'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That card could not be saved.');
  let card: GreetingCard;
  try {
    const payload = await apiFetch<unknown>({
      method: id === null ? 'POST' : 'PATCH',
      path: id === null ? '/greeting-cards' : `/greeting-cards/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    card = GreetingCardSchema.parse(payload);
  } catch (error) {
    return refused(error, 'That card could not be saved.');
  }
  revalidatePath('/cards');
  if (id === null) redirect(`/cards/${card.id}`);
  return success(card);
}

export async function shareGreetingCard(
  _previous: ActionResult<GreetingCardShare> | undefined,
  form: FormData,
): Promise<ActionResult<GreetingCardShare>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const id = IdSchema.safeParse(form.get('id'));
  if (!id.success) return failure('That card could not be found.');
  try {
    const payload = await apiFetch<unknown>({
      method: 'POST',
      path: `/greeting-cards/${encodeURIComponent(id.data)}/share`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(`/cards/${id.data}`);
    return success(GreetingCardShareSchema.parse(payload));
  } catch (error) {
    return refused(error, 'That card could not be shared.');
  }
}

export async function withdrawGreetingCard(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const id = IdSchema.safeParse(form.get('id'));
  if (!id.success) return failure('That card could not be found.');
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/greeting-cards/${encodeURIComponent(id.data)}/withdraw`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(`/cards/${id.data}`);
    return success(null);
  } catch (error) {
    return refused(error, 'That link could not be ended.');
  }
}

export async function deleteGreetingCard(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const token = await guard(form);
  if (typeof token !== 'string') return token;
  const id = IdSchema.safeParse(form.get('id'));
  if (!id.success) return failure('That card could not be found.');
  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/greeting-cards/${encodeURIComponent(id.data)}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error, 'That card could not be deleted.');
  }
  revalidatePath('/cards');
  redirect('/cards');
}
