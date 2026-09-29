'use server';

/**
 * The Order tap (`RST-3`, feature map §22 row 5 "order online"; P98c ·
 * TASK-098c over P98a's `POST /restaurants/:id/ordering/referrals`).
 *
 * ## What a tap records, and what it does not
 *
 * The API records the listing, the link, the provider, the mode and the
 * surface — `business_page`, the only one this app draws the button on — and
 * answers with the provider's URL and a referral id a reporting provider hands
 * back with the order (that is the commission, `commission_ordering`). It
 * records **never who tapped** (PRD §12 q887), so this action sends **no
 * session** even when there is one: a signed-in guest's tap is the same row as
 * a signed-out one's, and whether it should be remembered for the person's own
 * order history is the open half of q887.
 *
 * ## The URL is parsed, never trusted
 *
 * The answer is where the browser is sent next, so it is parsed with the
 * contracts schema (`https:` only) before the client sees it. A shape this app
 * does not recognise is a refusal, not a redirect somewhere.
 *
 * Same-origin and CSRF are still checked: the tap writes a row, and a page on
 * another origin must not be able to mint referrals in a guest's name.
 */

import {
  IdSchema,
  OrderReferralCreateSchema,
  OrderReferralSchema,
  type OrderReferral,
} from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';

const FALLBACK = 'This ordering link could not be opened. Nothing was ordered.';

/** Record an Order tap and answer where to send the guest. */
export async function orderFrom(
  _previous: ActionResult<OrderReferral> | undefined,
  form: FormData,
): Promise<ActionResult<OrderReferral>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const businessId = IdSchema.safeParse(form.get('businessId'));
  const request = OrderReferralCreateSchema.safeParse({
    linkId: form.get('linkId'),
    surface: 'business_page',
  });
  if (!businessId.success || !request.success) return failure(FALLBACK, { code: 'invalid' });

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      method: 'POST',
      path: `/restaurants/${encodeURIComponent(businessId.data)}/ordering/referrals`,
      body: request.data,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) return failure(FALLBACK);
    // `link_inactive` (the link was stopped, or its provider switched off since
    // the page was drawn) and `not_found` (the flag went off) both read as the
    // API's own sentence; a 5xx's message is stripped, so it gets ours.
    return failure(error.status < 500 ? error.envelope.message || FALLBACK : FALLBACK, {
      code: error.denyReason ?? error.code,
    });
  }

  const referral = OrderReferralSchema.safeParse(payload);
  return referral.success ? success(referral.data) : failure(FALLBACK, { code: 'invalid' });
}
