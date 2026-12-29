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
import { IdSchema, VoucherRefundDecisionSchema } from '@jeiger/contracts';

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

/**
 * TASK-338 · the money controls of a sold voucher.
 *
 * - **Refund** — `permission.refund.issue`: closes the voucher and returns the
 *   paid value not yet redeemed; on a voucher already closed whose refund did
 *   not go through, it retries that refund. Audited by the API.
 * - **Retry payouts** — `permission.finance.manage`: sends the transfers of
 *   its redemptions that did not go out; each reuses its own key.
 * - **A buyer's refund request** — `permission.refund.issue`: approving is the
 *   refund above; declining needs the reason the buyer reads and moves no
 *   money. Each answer is its own action.
 */
async function voucherMoney(
  form: FormData,
  permission: 'permission.refund.issue' | 'permission.finance.manage',
  path: 'refund' | 'payouts',
  fallback: string,
): Promise<ActionResult<{ id: string }>> {
  const guard = await authorise(form, permission);
  if (!guard.ok) return guard;

  const voucherId = IdSchema.safeParse(form.get('voucherId'));
  if (!voucherId.success) return failure('That voucher could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/vouchers/${encodeURIComponent(voucherId.data)}/${path}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      // A deliberate 503 arrives without its reason (q680): word the status.
      if (error.status >= 500) return failure(fallback, { code: error.code });
      return failure(error.envelope.message, { code: error.code });
    }
    return failure(fallback);
  }
  revalidatePath(GIFTS_PATH);
  return success({ id: voucherId.data });
}

export async function refundVoucherAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return voucherMoney(
    form,
    'permission.refund.issue',
    'refund',
    'The refund did not go through. If the voucher now reads refunded, press Refund again to retry it.',
  );
}

export async function retryVoucherPayoutsAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return voucherMoney(
    form,
    'permission.finance.manage',
    'payouts',
    'The payouts could not be retried.',
  );
}

async function decideVoucherRefundRequest(
  form: FormData,
  approve: boolean,
): Promise<ActionResult<{ id: string }>> {
  const guard = await authorise(form, 'permission.refund.issue');
  if (!guard.ok) return guard;

  const requestId = IdSchema.safeParse(form.get('requestId'));
  if (!requestId.success) return failure('That request could not be identified.');
  const decision = VoucherRefundDecisionSchema.safeParse({
    approve,
    ...(approve ? {} : { note: String(form.get('note') ?? '') }),
  });
  if (!decision.success) {
    return failure('Say why, so the buyer knows.', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'note', code: 'required', message: 'Required.' }],
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/vouchers/refund-requests/${encodeURIComponent(requestId.data)}/decision`,
      body: decision.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status >= 500) {
        return failure(
          approve
            ? 'The request was approved, but the refund did not go through. Find the voucher under “money owed” and press Refund to retry it.'
            : 'That answer could not be recorded.',
          { code: error.code },
        );
      }
      return failure(error.envelope.message, { code: error.code });
    }
    return failure('That answer could not be recorded.');
  }
  revalidatePath(GIFTS_PATH);
  return success({ id: requestId.data });
}

export async function approveVoucherRefundRequestAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return decideVoucherRefundRequest(form, true);
}

export async function declineVoucherRefundRequestAction(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return decideVoucherRefundRequest(form, false);
}
