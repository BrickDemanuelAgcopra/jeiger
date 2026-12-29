'use server';

/**
 * Advertising ▸ Advertisers ▸ one advertiser — ad credits (`ADS-4`; TASK-318's
 * routes, TASK-320).
 *
 * Two writes, both `permission.ad.manage`, both audited by the API
 * (`ads.credit.grant`, `ads.credit.void`):
 *
 * - **grant** — `POST /admin/ads/advertisers/:businessId/credits`. The amount
 *   box is read in the chosen currency's own decimals; a box that cannot be
 *   read is named rather than rounded.
 * - **void** — `POST /admin/ads/credits/:creditId/void`, for what is left of a
 *   grant made in error. The API decides how much that is.
 *
 * Each lands back on the advertiser's page with a closed-list outcome, because
 * the write changes what that page draws (P85e).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AD_CREDIT_SOURCES } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { advertiserPath } from '@/lib/ad-consoles';
import { minorUnitsOf } from '@/lib/enterprise-ads-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid();
const ReasonSchema = z.string().trim().min(3).max(500);
const CurrencySchema = z.string().regex(/^[A-Z]{3}$/u);

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}

function reasonProblem(raw: string): ActionResult<never> {
  return failure('Say why — the reason is kept on the ledger and the advertiser reads it.', {
    fieldErrors: [
      {
        path: 'reason',
        code: raw.length > 500 ? 'too_long' : 'required',
        message: raw.length > 500 ? 'At most 500 characters.' : 'At least three characters.',
      },
    ],
    code: 'validation_failed',
  });
}

export async function grantAdCreditAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.ad.manage');
  if (!guard.ok) return guard;

  const businessId = IdSchema.safeParse(form.get('businessId'));
  if (!businessId.success) return failure('That advertiser could not be identified.');
  const currency = CurrencySchema.safeParse(String(form.get('currency') ?? '').trim());
  if (!currency.success) {
    return failure('Give the currency as three capital letters, such as USD.', {
      fieldErrors: [{ path: 'currency', code: 'invalid', message: 'Three capital letters.' }],
      code: 'validation_failed',
    });
  }
  const amountMinor = minorUnitsOf(String(form.get('amount') ?? ''), currency.data);
  if (amountMinor === null || amountMinor <= 0) {
    return failure('Give the amount as a number above zero, in that currency.', {
      fieldErrors: [{ path: 'amount', code: 'invalid', message: 'A number above zero.' }],
      code: 'validation_failed',
    });
  }
  const source = AD_CREDIT_SOURCES.find((value) => value === form.get('source'));
  if (source === undefined) return failure('Choose what the credit is for.');
  const rawReason = String(form.get('reason') ?? '').trim();
  const reason = ReasonSchema.safeParse(rawReason);
  if (!reason.success) return reasonProblem(rawReason);

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/ads/advertisers/${businessId.data}/credits`,
      body: { amountMinor, currency: currency.data, source, reason: reason.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The credit could not be granted. Nothing was written.');
  }

  revalidatePath(advertiserPath(businessId.data));
  redirect(`${advertiserPath(businessId.data)}?done=granted`);
}

export async function voidAdCreditAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.ad.manage');
  if (!guard.ok) return guard;

  const businessId = IdSchema.safeParse(form.get('businessId'));
  const creditId = IdSchema.safeParse(form.get('creditId'));
  if (!businessId.success || !creditId.success) {
    return failure('That credit could not be identified.');
  }
  const rawReason = String(form.get('reason') ?? '').trim();
  const reason = ReasonSchema.safeParse(rawReason);
  if (!reason.success) return reasonProblem(rawReason);

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/ads/credits/${creditId.data}/void`,
      body: { reason: reason.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return failure(
        'Nothing is left of that credit to take back: it was spent on invoices or voided already. Reload the page.',
      );
    }
    return apiFailure(error, 'The credit could not be voided. Nothing was written.');
  }

  revalidatePath(advertiserPath(businessId.data));
  redirect(`${advertiserPath(businessId.data)}?done=voided`);
}
