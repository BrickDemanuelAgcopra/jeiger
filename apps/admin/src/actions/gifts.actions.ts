'use server';

/**
 * Money ▸ Gifts' two decisions (P76 · TASK-076b · `HOME-5`; ADR-084 §4, §6).
 *
 * - **Refund** — `permission.refund.issue`: an active gift is closed and
 *   refunded in full; a closed gift whose refund never went through is
 *   retried. The API audits it in the decision's own transaction.
 * - **Retry payout** — `permission.finance.manage`: a redeemed gift whose
 *   Connect transfer failed. The transfer reuses its idempotency key, so a
 *   retry can never pay twice (and a transfer Stripe refused stays refused for
 *   the day Stripe keeps the key — ADR-084's consequences).
 *
 * Each checks its permission here as well as at the API: a control is offered
 * only to those who hold it, and the action refuses anyone who crafted the post.
 */

import { revalidatePath } from 'next/cache';
import { IdSchema } from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const GIFTS_PATH = '/money/gifts';

async function decide(
  form: FormData,
  permission: 'permission.refund.issue' | 'permission.finance.manage',
  path: 'refund' | 'payout',
  fallback: string,
): Promise<ActionResult<{ id: string }>> {
  const guard = await authorise(form, permission);
  if (!guard.ok) return guard;

  const giftId = IdSchema.safeParse(form.get('giftId'));
  if (!giftId.success) return failure('That gift could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/gifts/${encodeURIComponent(giftId.data)}/${path}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { code: error.code });
    }
    return failure(fallback);
  }
  revalidatePath(GIFTS_PATH);
  return success({ id: giftId.data });
}

export async function refundGiftAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return decide(form, 'permission.refund.issue', 'refund', 'That gift could not be refunded.');
}

export async function retryGiftPayoutAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return decide(form, 'permission.finance.manage', 'payout', 'The payout could not be retried.');
}
