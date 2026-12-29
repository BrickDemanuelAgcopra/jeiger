'use server';

/**
 * Buying and holding a merchant voucher (TASK-338 · `PAY-4`).
 *
 * Four acts, each its own action: start the purchase (which answers what the
 * browser confirms the card with), tell the API the payment is done so the
 * voucher becomes active, show a code for the counter, and ask for a refund
 * of what is unspent. Nothing here decides a price or a refund: the API copies
 * the offer's terms onto the voucher, and an administrator answers a request.
 */

import { refresh, revalidatePath } from 'next/cache';
import {
  IdSchema,
  VoucherCodeSchema,
  VoucherPurchaseSchema,
  VoucherSchema,
  VoucherStandingSchema,
  type Voucher,
  type VoucherPurchase,
  type VoucherStanding,
} from '@jeiger/contracts';

import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { MY_VOUCHERS_PATH } from '@/lib/voucher-view';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) return failure('Please sign in first.', { code: 'unauthenticated' });
  return { token };
}

const isFailure = (value: ActionFailure | { token: string }): value is ActionFailure =>
  'ok' in value;

function refusalFrom(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  if (error.status === 503) return failure(fallback, { code: 'unavailable' });
  if (error.status >= 500) return failure(fallback, { code: 'server_error' });
  return failure(error.envelope.message || fallback, { code: error.denyReason ?? error.code });
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(form.get(name));
  return parsed.success ? parsed.data : null;
}

/** Start buying an offer: answers the voucher and the Stripe Elements client secret. */
export async function buyVoucher(
  _previous: ActionResult<VoucherPurchase> | undefined,
  form: FormData,
): Promise<ActionResult<VoucherPurchase>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const offerId = idOf(form, 'offerId');
  if (offerId === null) return failure('That offer could not be found.', { code: 'not_found' });
  const idempotencyKey = form.get('idempotencyKey');
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length === 0) {
    return failure('Reload the page and try again.');
  }
  try {
    return success(
      VoucherPurchaseSchema.loose().parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `/voucher-offers/${encodeURIComponent(offerId)}/purchase`,
          accessToken: guarded.token,
          forward: await forwardedFromHeaders(),
          idempotencyKey,
        }),
      ),
    );
  } catch (error) {
    return refusalFrom(error, 'That voucher could not be bought. Nothing was charged.');
  }
}

/** After the card is confirmed: have the API read the payment and activate the voucher. */
export async function confirmVoucher(
  _previous: ActionResult<Voucher> | undefined,
  form: FormData,
): Promise<ActionResult<Voucher>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const voucherId = idOf(form, 'voucherId');
  if (voucherId === null) return failure('That voucher could not be found.', { code: 'not_found' });
  try {
    const voucher = VoucherSchema.loose().parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/me/vouchers/${encodeURIComponent(voucherId)}/confirm`,
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    revalidatePath(MY_VOUCHERS_PATH);
    return success(voucher);
  } catch (error) {
    return refusalFrom(
      error,
      'Your payment could not be checked yet. Open your vouchers in a moment.',
    );
  }
}

/** Show a code for the counter. Each call makes a new one; the one before stops working. */
export async function revealVoucherCode(
  _previous: ActionResult<{ code: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ code: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const voucherId = idOf(form, 'voucherId');
  if (voucherId === null) return failure('That voucher could not be found.', { code: 'not_found' });
  try {
    return success(
      VoucherCodeSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `/me/vouchers/${encodeURIComponent(voucherId)}/code`,
          accessToken: guarded.token,
          forward: await forwardedFromHeaders(),
        }),
      ),
    );
  } catch (error) {
    return refusalFrom(error, 'The code could not be shown. Try again.');
  }
}

/**
 * Ask for a refund of the paid value not yet spent. Nothing is refunded by
 * asking: the request waits for an administrator. Whether one may be asked
 * for is the API's rule, so this sends only the voucher.
 */
export async function requestVoucherRefund(
  _previous: ActionResult<VoucherStanding> | undefined,
  form: FormData,
): Promise<ActionResult<VoucherStanding>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const voucherId = idOf(form, 'voucherId');
  if (voucherId === null) return failure('That voucher could not be found.', { code: 'not_found' });
  try {
    const standing = VoucherStandingSchema.loose().parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/me/vouchers/${encodeURIComponent(voucherId)}/refund-request`,
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    // The same page shows the request: expire it and re-render it (P85e).
    revalidatePath(MY_VOUCHERS_PATH);
    refresh();
    return success(standing);
  } catch (error) {
    return refusalFrom(error, 'Your request could not be sent. Nothing changed; try again.');
  }
}
