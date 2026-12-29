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

/**
 * TASK-338 · approve a merchant voucher offer for sale, or reject it with the
 * reason (`permission.finance.manage`; audited by the API). Each answer is its
 * own action, so an Approve button cannot be re-pointed at a rejection.
 */
async function decideVoucherOffer(
  form: FormData,
  approve: boolean,
): Promise<ActionResult<{ id: string }>> {
  const guard = await authorise(form, 'permission.finance.manage');
  if (!guard.ok) return guard;

  const offerId = IdSchema.safeParse(form.get('offerId'));
  if (!offerId.success) return failure('That offer could not be identified.');
  const note = String(form.get('note') ?? '').trim();
  if (!approve && note.length === 0) {
    return failure('Say why, so the business can fix it.', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'note', code: 'required', message: 'Required.' }],
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/voucher-offers/${encodeURIComponent(offerId.data)}/decision`,
      body: { approve, ...(note.length === 0 ? {} : { note }) },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { code: error.code });
    }
    return failure('That decision could not be recorded.');
  }
  revalidatePath(GIFTS_PATH);
  return success({ id: offerId.data });
}

export async function approveVoucherOfferAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return decideVoucherOffer(form, true);
}

export async function rejectVoucherOfferAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return decideVoucherOffer(form, false);
}
