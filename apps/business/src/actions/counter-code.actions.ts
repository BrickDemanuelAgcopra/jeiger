'use server';

/**
 * Redeem a sponsored offer's counter code at the till (q987 · `ADS-3`;
 * ADR-144 §5; TASK-101p).
 *
 * A visitor who reached this listing from one of its organization's sponsored
 * links may show a code; redeeming it credits the ad that brought them — the
 * organization's attribution report counts it — and nothing is handed over or
 * paid because of it. The gifts' till, its permission and its posture:
 * `authorise` re-reads `/me/businesses` for `permission.gift.redeem` **at this
 * business** before anything is sent, and the API asks again under its guard.
 *
 * A refusal keeps its code for `AdsRefusal` to word from `ads.refusals.*`.
 * `unknown_code` is one answer for a typo, a spent code, an expired one and
 * another location's, so the counter cannot tell them apart either.
 */

import {
  AdConversionReceiptSchema,
  AdCounterRedeemSchema,
  type AdConversionReceipt,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFetch, ApiError } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const REDEEM = 'permission.gift.redeem';

export async function redeemCounterCodeAction(
  _previous: ActionResult<AdConversionReceipt> | undefined,
  form: FormData,
): Promise<ActionResult<AdConversionReceipt>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, REDEEM);
  if (!allowed.ok) return allowed;

  const parsed = AdCounterRedeemSchema.safeParse({ code: String(form.get('code') ?? '').trim() });
  if (!parsed.success) return fromZod(parsed.error, 'Enter the code the customer shows you.');

  try {
    return success(
      AdConversionReceiptSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `/businesses/${encodeURIComponent(businessId)}/ads/counter-codes/redeem`,
          body: parsed.data,
          accessToken: allowed.auth.token,
          forward: await forwardedFromHeaders(),
        }),
      ),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      const reason = error.envelope.details?.['reason'];
      return failure(error.envelope.message, {
        code: typeof reason === 'string' ? reason : error.code,
      });
    }
    return failure('The code could not be redeemed. Try again.');
  }
}
