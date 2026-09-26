'use server';

/**
 * The support queue's one write (TASK-092i over TASK-092g's
 * `POST /admin/support/requests/:id/status`; feature map §39 "support-tier
 * routing", §38).
 *
 * An agent takes a request, returns it to the queue or closes it — along
 * `SUPPORT_REQUEST_TRANSITIONS`, which the service applies under its row lock
 * and audits. The move is `permission.support.manage` (Customer Support), a
 * different key from the queue's read (`permission.user.read`), so a role that
 * can see the queue but not work it is shown the rows and no control.
 *
 * A move changes what the current page draws — the row leaves the open queue —
 * so success revalidates **and** redirects with a closed-list outcome (P85e:
 * on a dynamic page either alone leaves the list stale).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { SupportRequestStatusSchema } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  SUPPORT_CONSOLE_PATH,
  supportConsoleHref,
  supportStatusFilterOf,
} from '@/lib/value-driver-consoles';

export async function moveSupportRequestAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.support.manage');
  if (!guard.ok) return guard;

  const requestId = z.uuid().safeParse(form.get('requestId'));
  const status = SupportRequestStatusSchema.safeParse(form.get('status'));
  if (!requestId.success || !status.success) return failure('That move could not be read.');
  const note = form.get('note');
  const filter = supportStatusFilterOf(form.get('filter'));

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/support/requests/${requestId.data}/status`,
      body: {
        status: status.data,
        ...(typeof note === 'string' && note.trim().length > 0 ? { note: note.trim() } : {}),
      },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That request could not be moved.');
  }
  revalidatePath(SUPPORT_CONSOLE_PATH);
  redirect(supportConsoleHref(status.data, filter) as Route);
}
