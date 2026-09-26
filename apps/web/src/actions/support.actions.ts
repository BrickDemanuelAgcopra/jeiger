'use server';

/**
 * Filing a support request (TASK-092i over TASK-092g's
 * `POST /me/support-requests`; feature map §39 "support-tier routing (priority
 * queue SLA)", §38).
 *
 * P28's four steps: same-origin + CSRF, the contracts schema, the session, then
 * the API. The member does not choose a queue — their plan's
 * `support.priority` does, when the request is filed — so the body is words
 * only.
 *
 * Success **redirects** to the list with `?filed=1`: the new row is what the
 * page must show, and on a dynamic page a revalidation alone refreshes nothing
 * (P83d). A refusal keeps the words — the form holds them in state and
 * dispatches outside React's post-action reset (P88e) — and names why: the
 * feature switched off here (403 `flag`) or too many requests already open
 * (409 `too_many_open`).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { CreateSupportRequestSchema } from '@jeiger/contracts';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

const SUPPORT_PATH = '/settings/support';

export async function fileSupportRequest(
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

  const parsed = CreateSupportRequestSchema.safeParse({
    subject: typeof form.get('subject') === 'string' ? form.get('subject') : '',
    body: typeof form.get('body') === 'string' ? form.get('body') : '',
  });
  if (!parsed.success) return fromZod(parsed.error, 'Please check your request.');

  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/me/support-requests',
      body: parsed.data,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message || 'Your request could not be sent.', {
        fieldErrors: error.fieldErrors,
        code: error.denyReason ?? error.code,
      });
    }
    return failure('Your request could not be sent.');
  }
  revalidatePath(SUPPORT_PATH);
  redirect(`${SUPPORT_PATH}?filed=1`);
}
