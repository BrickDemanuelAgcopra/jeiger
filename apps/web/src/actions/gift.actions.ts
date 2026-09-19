'use server';

/**
 * "Gift this" — the consumer site's three writes (P76 · TASK-076b · `HOME-5`,
 * `COL-2`; ADR-084).
 *
 * P28's four steps in each: same-origin + CSRF, the contracts schema, the
 * session, then the API. What each hands back is what the next step needs:
 *
 * - {@link sendGift} records the gift and its charge and answers the Stripe
 *   **client secret**. The card is confirmed by Stripe Elements in the browser;
 *   the gift becomes real on the API's webhook, never on this answer. The
 *   `Idempotency-Key` is minted by the form **when the person commits** and
 *   sent again on a retry (P56's rule — minted here it would be a new key per
 *   click, which is no key at all).
 * - {@link revealGiftCode} issues a fresh redeem code and returns it once. It
 *   is not revalidated or cached anywhere: a code in a cache is a code in a
 *   second place.
 * - {@link cancelGift} refunds an unredeemed gift and **redirects** — its
 *   success changes what the page renders (P52's rule).
 *
 * A refusal keeps the API's `reason` as `code` (`limit_reached`,
 * `business_not_payable`, `plan`…), so the form words it rather than showing a
 * generic error.
 */

import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  GiftCodeRevealSchema,
  GiftCreateRequestSchema,
  GiftPurchaseResultSchema,
  IdSchema,
  type GiftCodeReveal,
  type GiftPurchaseResult,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/** The API's refusal, keeping its reason (the pipeline step or the gift module's code). */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.denyReason ?? error.code,
    });
  }
  return failure(fallback);
}

/** The recipient, as the form's fields describe it. */
function recipientOf(form: FormData): unknown {
  const kind = field(form, 'recipientKind');
  switch (kind) {
    case 'email':
      return { kind, email: field(form, 'email') };
    case 'phone':
      return { kind, phone: field(form, 'phone') };
    case 'user':
      return { kind, userId: field(form, 'userId') };
    case 'wishlist':
      return { kind, collectionId: field(form, 'collectionId'), itemId: field(form, 'itemId') };
    default:
      return { kind };
  }
}

/** `POST /gifts` — record the gift and its charge; answer the client secret. */
export async function sendGift(
  _previous: ActionResult<GiftPurchaseResult> | undefined,
  form: FormData,
): Promise<ActionResult<GiftPurchaseResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('This gift could not be sent. Reload the page and try again.');

  const parsed = GiftCreateRequestSchema.safeParse({
    productId: field(form, 'productId'),
    recipient: recipientOf(form),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check who the gift is for.');

  try {
    return success(
      GiftPurchaseResultSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: '/gifts',
          body: parsed.data,
          accessToken: guarded.token,
          forward: await forwardedFromHeaders(),
          idempotencyKey: key.data,
        }),
      ),
    );
  } catch (error) {
    return fromApi(error, 'This gift could not be sent.');
  }
}

/** `POST /me/gifts/:giftId/code` — a fresh code, shown once. */
export async function revealGiftCode(
  _previous: ActionResult<GiftCodeReveal> | undefined,
  form: FormData,
): Promise<ActionResult<GiftCodeReveal>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const giftId = IdSchema.safeParse(field(form, 'giftId'));
  if (!giftId.success) return failure('This gift could not be found.');

  try {
    return success(
      GiftCodeRevealSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `/me/gifts/${encodeURIComponent(giftId.data)}/code`,
          accessToken: guarded.token,
          forward: await forwardedFromHeaders(),
        }),
      ),
    );
  } catch (error) {
    return fromApi(error, 'The code could not be shown.');
  }
}

/** `POST /me/gifts/:giftId/cancel` — refund an unredeemed gift, then show the list. */
export async function cancelGift(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const giftId = IdSchema.safeParse(field(form, 'giftId'));
  if (!giftId.success) return failure('This gift could not be found.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/me/gifts/${encodeURIComponent(giftId.data)}/cancel`,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return fromApi(error, 'This gift could not be cancelled.');
  }
  redirect('/gifts/sent?cancelled=1');
}
