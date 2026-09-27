'use server';

/**
 * The consumer plan screen's writes (TASK-094a · `PLAN-1`, `PLAN-3`, `PAY-1`;
 * feature map §29, §39).
 *
 * P28's four steps in each: same-origin + CSRF, the contracts schema, the
 * session, then the API.
 *
 * ## No card data touches JEIGER
 *
 * {@link startCardSetup} answers a SetupIntent's **client secret** and nothing
 * else; Stripe Elements exchanges the card with Stripe in its own iframe, and
 * {@link subscribeAfterCard} then asks the API to re-read the account's methods
 * *from Stripe* (`payment-methods/sync`) rather than believing anything the
 * browser says about a card — the business billing screen's arrangement.
 *
 * ## The idempotency key belongs to the decision
 *
 * Subscribing and buying a lifetime plan both move money, so the API requires
 * an `Idempotency-Key`. The screen mints it when the person commits and reuses
 * it on a retry of the same decision (P56); saving a card is a new decision, so
 * the subscribe that follows it carries a fresh key rather than replaying the
 * refusal that asked for the card.
 *
 * ## The ad prompt rides every checkout
 *
 * `adPromptId` is the "remove ads" prompt that brought the buyer here (P92i).
 * The API attributes it when it is theirs, unexpired and the plan grants
 * `ads.free`, and **ignores** it otherwise — so it is sent whenever the page
 * carried one, and a stale one never costs anybody their upgrade.
 *
 * ## Success navigates
 *
 * A subscription, a plan change and a cancellation all change what the page
 * renders, so they `revalidatePath` **and** `redirect()` with a closed-list
 * outcome (P85e's rule: on a dynamic page each does nothing alone). A lifetime
 * purchase answers a client secret the same screen then confirms, so it does
 * not redirect (the `buyBoost` arrangement).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  AdUpgradePromptIdSchema,
  CancelSubscriptionInputSchema,
  CreateSubscriptionInputSchema,
  IdSchema,
  LifetimePurchaseRequestSchema,
  LifetimePurchaseResultSchema,
  PLANS_PATH,
  SetupIntentResponseSchema,
  type LifetimePurchaseResult,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import type { PlanOutcome } from '@/lib/plan-view';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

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
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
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

/** A prompt id the page carried, or nothing — a malformed one is dropped, never refused. */
function promptOf(form: FormData): string | undefined {
  const parsed = AdUpgradePromptIdSchema.safeParse(field(form, 'adPromptId'));
  return parsed.success ? parsed.data : undefined;
}

/**
 * The API's refusal, keeping its reason as `code` (`no_payment_method`,
 * `already_subscribed`, `managed_by_store`, `payments_frozen`…).
 *
 * A 5xx carries no message and no reason (q680), so the sentence is the
 * status's: a 503 is billing that is not configured or not reachable, which is
 * a refusal before anything was charged — worth saying, because "an unexpected
 * error occurred" beside a payment button reads as "you may have been charged".
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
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

function done(outcome: PlanOutcome): never {
  revalidatePath(PLANS_PATH);
  redirect(`${PLANS_PATH}?done=${outcome}`);
}

/** Start a new subscription, or move the live one to another plan. */
async function subscribeWith(
  token: string,
  form: FormData,
  idempotencyKey: string,
): Promise<ActionFailure | PlanOutcome> {
  const existing = field(form, 'subscriptionId');
  if (existing !== undefined) {
    const subscriptionId = IdSchema.safeParse(existing);
    const planId = IdSchema.safeParse(field(form, 'planId'));
    if (!subscriptionId.success || !planId.success) return failure('Choose a plan first.');
    try {
      await apiFetch<unknown>({
        method: 'PATCH',
        path: `/me/subscriptions/${encodeURIComponent(subscriptionId.data)}`,
        body: { planId: planId.data },
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey,
      });
    } catch (error) {
      return fromApi(error, 'Your plan could not be changed.');
    }
    return 'changed';
  }

  const prompt = promptOf(form);
  const parsed = CreateSubscriptionInputSchema.safeParse({
    planId: field(form, 'planId'),
    surface: 'checkout',
    ...(prompt === undefined ? {} : { adPromptId: prompt }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose a plan first.');
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/me/subscriptions',
      body: parsed.data,
      accessToken: token,
      forward: await forwardedFromHeaders(),
      idempotencyKey,
    });
  } catch (error) {
    return fromApi(error, 'You could not be subscribed.');
  }
  return 'subscribed';
}

/**
 * `POST /me/subscriptions` (or `PATCH` for a plan change) with the account's
 * default card. A `no_payment_method` refusal is how the screen learns it must
 * ask for a card first.
 */
export async function subscribe(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.');

  const outcome = await subscribeWith(guarded.token, form, key.data);
  if (typeof outcome !== 'string') return outcome;
  return done(outcome);
}

/** `POST /me/billing/setup-intent` — a client secret for Elements, and nothing else. */
export async function startCardSetup(
  _previous: ActionResult<{ clientSecret: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ clientSecret: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  try {
    const intent = SetupIntentResponseSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/billing/setup-intent',
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    return success({ clientSecret: intent.clientSecret });
  } catch (error) {
    return fromApi(error, 'A card cannot be added right now.');
  }
}

/**
 * After Elements has saved the card with Stripe: have the API re-read the
 * account's methods from Stripe, then subscribe with a **new** key.
 */
export async function subscribeAfterCard(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/me/billing/payment-methods/sync',
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return fromApi(error, 'Your card could not be saved.');
  }

  const outcome = await subscribeWith(guarded.token, form, key.data);
  if (typeof outcome !== 'string') return outcome;
  return done(outcome);
}

/** `POST /me/lifetime-purchases` — answers the client secret Elements confirms. */
export async function buyLifetime(
  _previous: ActionResult<LifetimePurchaseResult> | undefined,
  form: FormData,
): Promise<ActionResult<LifetimePurchaseResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.');

  const prompt = promptOf(form);
  const parsed = LifetimePurchaseRequestSchema.safeParse({
    planId: field(form, 'planId'),
    surface: 'checkout',
    ...(prompt === undefined ? {} : { adPromptId: prompt }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose a plan first.');

  try {
    return success(
      LifetimePurchaseResultSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: '/me/lifetime-purchases',
          body: parsed.data,
          accessToken: guarded.token,
          forward: await forwardedFromHeaders(),
          idempotencyKey: key.data,
        }),
      ),
    );
  } catch (error) {
    return fromApi(error, 'This plan could not be bought.');
  }
}

/**
 * `DELETE /me/subscriptions/:id` — `PLAN-3`'s cancellation with a reason. Never
 * `immediate`: the subscriber keeps what they paid for until the period ends,
 * and immediate cancellation (with its refund) is the finance console's.
 */
export async function cancelSubscription(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const subscriptionId = IdSchema.safeParse(field(form, 'subscriptionId'));
  if (!subscriptionId.success) return failure('That subscription could not be found.');
  const parsed = CancelSubscriptionInputSchema.safeParse({
    reason: field(form, 'reason'),
    comment: field(form, 'comment') ?? null,
    immediate: false,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Tell us why you are cancelling.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/me/subscriptions/${encodeURIComponent(subscriptionId.data)}`,
      body: parsed.data,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return fromApi(error, 'Your subscription could not be cancelled.');
  }
  return done('cancelled');
}
