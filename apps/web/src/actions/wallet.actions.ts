'use server';

/**
 * Buying a consumables pack (TASK-094b · `PAY-2`; feature map §28), over
 * `POST /me/wallet/purchases` (P68).
 *
 * P28's four steps: same-origin + CSRF, the contracts schema, the session,
 * then the API. No card data touches JEIGER: with a saved method the API
 * charges it at once; without one it answers a PaymentIntent's client secret
 * and Stripe Elements takes the card in Stripe's own iframe.
 *
 * The idempotency key belongs to the decision (P56): the screen mints it when
 * the person presses Buy and reuses it on a retry of that pack, so a double
 * press or a retry after a timeout is one charge.
 *
 * A charge that settled at once `redirect()`s with a closed-list outcome (the
 * wallet it changed is on this page, P85e); one Elements must confirm returns
 * the client secret and the screen confirms it in place (the `buyLifetime`
 * arrangement).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  WalletPurchaseRequestSchema,
  WalletPurchaseResultSchema,
  type WalletPurchaseResult,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { purchaseNextOf, WALLET_PATH, walletPath } from '@/lib/wallet-view';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/**
 * The API's refusal, keeping its reason as `code` (`not_sold_here`,
 * `unknown_method`, `card_declined`, `payments_frozen`…). A 5xx carries no
 * message (q680), so a 503 is worded by its status: nothing was charged.
 */
function fromApi(error: unknown): ActionFailure {
  const fallback = 'This pack could not be bought.';
  if (error instanceof ApiError && error.status === 503) {
    return failure(`${fallback} Payments are not available right now; nothing was charged.`, {
      code: 'service_unavailable',
    });
  }
  if (error instanceof ApiError) {
    return failure(error.status >= 500 ? fallback : error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.denyReason ?? error.code,
    });
  }
  return failure(fallback);
}

export async function buyPack(
  _previous: ActionResult<WalletPurchaseResult> | undefined,
  form: FormData,
): Promise<ActionResult<WalletPurchaseResult>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });

  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.');

  const method = field(form, 'paymentMethodId');
  const parsed = WalletPurchaseRequestSchema.safeParse({
    sku: field(form, 'sku'),
    ...(method === undefined || method === 'new' ? {} : { paymentMethodId: method }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose a pack first.');

  let result: WalletPurchaseResult;
  try {
    result = WalletPurchaseResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/wallet/purchases',
        body: parsed.data,
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
  } catch (error) {
    return fromApi(error);
  }

  const next = purchaseNextOf(result);
  if (next.next === 'refused') {
    return failure('The payment did not go through; nothing was added.', {
      code: 'payment_failed',
    });
  }
  if (next.next === 'confirm') return success(result);
  revalidatePath(WALLET_PATH);
  redirect(walletPath(next.outcome));
}
