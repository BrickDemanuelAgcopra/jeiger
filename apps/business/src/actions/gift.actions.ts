'use server';

/**
 * Redeem a gift at the counter (P76 · TASK-076b · `HOME-5` "business
 * fulfils/redeems"; ADR-084 §3–4).
 *
 * `authorise` re-reads `/me/businesses` and checks `permission.gift.redeem` **at
 * this business** before anything is sent (P51's rule); the API asks the same
 * question under its own guard. A redemption marks the gift redeemed and pays
 * this business by Connect transfer — the answer's `payoutStatus` says whether
 * the transfer went through, and a failed one is still a redeemed gift (the
 * finance console retries it).
 *
 * Every refusal is a sentence, never the API's code: "that code isn't one of
 * ours" is the same 404 for a typo, a forgery and another business's gift, and
 * the counter should not be able to tell them apart either.
 */

import { revalidatePath } from 'next/cache';
import {
  BusinessGiftSchema,
  GiftRedeemRequestSchema,
  VoucherAtCounterSchema,
  VoucherCheckRequestSchema,
  VoucherRedeemRequestSchema,
  VoucherRedemptionSchema,
  type BusinessGift,
  type VoucherAtCounter,
  type VoucherRedemption,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { minorFromBox } from '@/lib/reservation-fee-form';
import { businessPath } from '@/lib/routes';
import { VOUCHER_OFFER_MOVE_TARGET, readVoucherOfferForm } from '@/lib/voucher-offer-form';
import { apiFetch, ApiError } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const REDEEM = 'permission.gift.redeem';

const REFUSALS: Readonly<Record<string, string>> = {
  not_found: 'That code isn’t for a gift at this business. Check it with the customer.',
  already_redeemed: 'That gift has already been redeemed.',
  expired: 'That gift has expired and can no longer be redeemed.',
  on_hold: 'That gift is on hold while its payment is reviewed. Don’t hand anything over yet.',
  not_redeemable: 'That gift can no longer be redeemed.',
};

export async function redeemGiftAction(
  _previous: ActionResult<BusinessGift> | undefined,
  form: FormData,
): Promise<ActionResult<BusinessGift>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, REDEEM);
  if (!allowed.ok) return allowed;

  const parsed = GiftRedeemRequestSchema.safeParse({ code: String(form.get('code') ?? '').trim() });
  if (!parsed.success) return fromZod(parsed.error, 'Enter the code the customer shows you.');

  let redeemed: BusinessGift;
  try {
    redeemed = BusinessGiftSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/businesses/${encodeURIComponent(businessId)}/gifts/redeem`,
        body: parsed.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      const reason = error.envelope.details?.['reason'];
      const code = typeof reason === 'string' ? reason : error.code;
      return failure(REFUSALS[code] ?? error.envelope.message, { code });
    }
    return failure('The gift could not be redeemed. Try again.');
  }

  revalidatePath(businessPath(businessId, 'gifts'));
  return success(redeemed);
}

/* ---------------------------------------------------- vouchers (TASK-338) */

const EDIT = 'permission.business.edit';
type Saved = ActionResult<{ saved: true }>;

function voucherRefusal(error: unknown, fallback: string): Saved {
  if (error instanceof ApiError) return failure(error.envelope.message, { code: error.code });
  return failure(fallback);
}

/** Write a new voucher offer, as a draft. Nothing is on sale until the platform approves it. */
export async function createVoucherOfferAction(
  _previous: Saved | undefined,
  form: FormData,
): Promise<Saved> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const read = readVoucherOfferForm(form);
  if (!read.ok) {
    return failure(read.fieldErrors[0]?.message ?? 'Check the offer.', {
      code: 'validation_failed',
      fieldErrors: read.fieldErrors,
    });
  }
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/voucher-offers`,
      body: read.offer,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return voucherRefusal(error, 'That offer could not be saved.');
  }
  revalidatePath(businessPath(businessId, 'gifts'));
  return success({ saved: true });
}

/** One move of an offer. Each button is its own action below, so none can be re-pointed. */
async function moveVoucherOffer(
  form: FormData,
  move: keyof typeof VOUCHER_OFFER_MOVE_TARGET,
): Promise<Saved> {
  const businessId = String(form.get('businessId') ?? '');
  const offerId = String(form.get('offerId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/voucher-offers/${encodeURIComponent(offerId)}/status`,
      body: { status: VOUCHER_OFFER_MOVE_TARGET[move] },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return voucherRefusal(error, 'That offer could not be changed.');
  }
  revalidatePath(businessPath(businessId, 'gifts'));
  return success({ saved: true });
}

export async function submitVoucherOfferAction(
  _previous: Saved | undefined,
  form: FormData,
): Promise<Saved> {
  return moveVoucherOffer(form, 'submit');
}

export async function withdrawVoucherOfferAction(
  _previous: Saved | undefined,
  form: FormData,
): Promise<Saved> {
  return moveVoucherOffer(form, 'withdraw');
}

export async function pauseVoucherOfferAction(
  _previous: Saved | undefined,
  form: FormData,
): Promise<Saved> {
  return moveVoucherOffer(form, 'pause');
}

export async function resumeVoucherOfferAction(
  _previous: Saved | undefined,
  form: FormData,
): Promise<Saved> {
  return moveVoucherOffer(form, 'resume');
}

export async function endVoucherOfferAction(
  _previous: Saved | undefined,
  form: FormData,
): Promise<Saved> {
  return moveVoucherOffer(form, 'end');
}

/* ------------------------------------------ vouchers at the counter (TASK-338) */

function counterFailure<T>(error: unknown, fallback: string): ActionResult<T> {
  if (error instanceof ApiError) return failure(error.envelope.message, { code: error.code });
  return failure(fallback);
}

/** What a customer's voucher code is worth here. Nothing is redeemed. */
export async function checkVoucherAction(
  _previous: ActionResult<VoucherAtCounter> | undefined,
  form: FormData,
): Promise<ActionResult<VoucherAtCounter>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, REDEEM);
  if (!allowed.ok) return allowed;
  const parsed = VoucherCheckRequestSchema.safeParse({ code: String(form.get('code') ?? '') });
  if (!parsed.success) return fromZod(parsed.error, 'Enter the code the customer shows you.');
  try {
    return success(
      VoucherAtCounterSchema.loose().parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `/businesses/${encodeURIComponent(businessId)}/vouchers/check`,
          body: parsed.data,
          accessToken: allowed.auth.token,
          forward: await forwardedFromHeaders(),
        }),
      ),
    );
  } catch (error) {
    return counterFailure(error, 'That code could not be checked. Try again.');
  }
}

/** Redeem part or all of a voucher. The amount is typed in the voucher's own currency. */
export async function redeemVoucherAction(
  _previous: ActionResult<VoucherRedemption> | undefined,
  form: FormData,
): Promise<ActionResult<VoucherRedemption>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, REDEEM);
  if (!allowed.ok) return allowed;
  const amountMinor = minorFromBox(
    String(form.get('amount') ?? ''),
    String(form.get('currency') ?? 'USD'),
  );
  const parsed = VoucherRedeemRequestSchema.safeParse({
    code: String(form.get('code') ?? ''),
    amountMinor: amountMinor ?? 0,
  });
  if (!parsed.success) {
    return failure('Enter the code, and an amount above zero.', { code: 'validation_failed' });
  }
  try {
    const redeemed = VoucherRedemptionSchema.loose().parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/businesses/${encodeURIComponent(businessId)}/vouchers/redeem`,
        body: parsed.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    revalidatePath(businessPath(businessId, 'gifts'));
    return success(redeemed);
  } catch (error) {
    return counterFailure(error, 'That voucher could not be redeemed. Try again.');
  }
}
