'use server';

/**
 * Billing (`PAY-1`, `PLAN-1`, `PLAN-3`; feature map §28, §29).
 *
 * ## No card data touches JEIGER, and this file is where that is true
 *
 * `createSetupIntentAction` returns a **client secret** and nothing else. The
 * browser hands it to Stripe Elements, which exchanges the card with Stripe
 * inside an iframe this origin cannot read; `syncPaymentMethodsAction` then
 * asks the API to re-read the account's methods *from Stripe* rather than
 * believing a body that describes a card. The card number never exists in this
 * process, in a log, or in a form field.
 *
 * ## Billing is per account; payouts are per listing
 *
 * `/me/subscriptions` and `/me/billing` are keyed on the signed-in user —
 * one person, one card, one subscription — while `/businesses/:id/payouts` is
 * the connected account money owed to *this venue* is paid into. Both are on
 * one screen because that is where somebody looks for either; the actions keep
 * them separate because they are.
 *
 * ## `permission.billing.manage`, and Owner-only by catalogue
 *
 * Billing is the axis that separates Owner from Administrator in §38's ladder —
 * money belongs to whoever owns the account — and "Billing Only" having its own
 * rung is the document saying billing is separable. Neither fact is written
 * here: the permission is, and the catalogue decides who holds it.
 */

import { revalidatePath } from 'next/cache';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise, authoriseAccount } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { CancelFormSchema } from '@/lib/billing-form';

const BILLING = 'permission.billing.manage';

/**
 * A SetupIntent for Stripe Elements.
 *
 * Account-scoped rather than business-scoped: the card belongs to the person,
 * and `/me/billing/setup-intent` has no listing in its path. The screen is
 * still behind `permission.billing.manage` at a listing, because that is what
 * decides whether somebody reaches it.
 */
export async function createSetupIntentAction(
  _previous: ActionResult<{ clientSecret: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ clientSecret: string }>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  try {
    const intent = await apiFetch<{ clientSecret: string }>({
      method: 'POST',
      path: '/me/billing/setup-intent',
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
    return success({ clientSecret: intent.clientSecret });
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * Re-read the account's payment methods from Stripe.
 *
 * Elements confirms out of band, so the browser can only say "I have
 * finished" — this is JEIGER going and looking. Idempotent, so a client that
 * calls it twice, or races Stripe's own webhook, produces one row per card
 * either way.
 */
export async function syncPaymentMethodsAction(
  _previous: ActionResult<{ synced: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ synced: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch({
      method: 'POST',
      path: '/me/billing/payment-methods/sync',
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'billing'));
  return success({ synced: true });
}

export async function setDefaultPaymentMethodAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const methodId = String(form.get('methodId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch({
      method: 'PUT',
      path: `/me/billing/payment-methods/${encodeURIComponent(methodId)}/default`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'billing'));
  return success({ saved: true });
}

export async function removePaymentMethodAction(form: FormData): Promise<void> {
  const businessId = String(form.get('businessId') ?? '');
  const methodId = String(form.get('methodId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return;

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/me/billing/payment-methods/${encodeURIComponent(methodId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch {
    // The list re-reads below; a failure shows as the card still being there.
  }

  revalidatePath(businessPath(businessId, 'billing'));
}

/**
 * Subscribe, or move to another plan.
 *
 * One action for both because the API has one verb for each direction and the
 * difference is which route: `POST` when there is nothing to move, `PATCH` when
 * there is. Upgrade and downgrade are the same call — the plan decides which it
 * was, not the button.
 *
 * `Idempotency-Key` is required on both by the API. A retried request on a
 * flaky connection must not create two subscriptions, and a uuid per press is
 * what makes "press it again" safe.
 */
export async function subscribeAction(
  _previous: ActionResult<{ subscriptionId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ subscriptionId: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const planId = String(form.get('planId') ?? '');
  const existingId = String(form.get('subscriptionId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;

  if (planId.length === 0) {
    return failure('Pick a plan first.', { code: 'validation_failed' });
  }

  try {
    const result = await apiFetch<{ id: string }>(
      existingId.length === 0
        ? {
            method: 'POST',
            path: '/me/subscriptions',
            // `surface` is feature map §39's revenue attribution: this sale
            // happened on the dashboard, and a sale attributed to nowhere is a
            // sale nobody can learn from.
            body: { planId, surface: 'dashboard' },
            accessToken: allowed.auth.token,
            forward: await forwardedFromHeaders(),
            idempotencyKey: crypto.randomUUID(),
          }
        : {
            method: 'PATCH',
            path: `/me/subscriptions/${encodeURIComponent(existingId)}`,
            body: { planId },
            accessToken: allowed.auth.token,
            forward: await forwardedFromHeaders(),
            idempotencyKey: crypto.randomUUID(),
          },
    );

    revalidatePath(businessPath(businessId, 'billing'));
    return success({ subscriptionId: result.id });
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * Cancel, with a reason (`PLAN-3`, feature map §29's "cancellation & reasons").
 *
 * The reason is required and `other` must carry a comment — the API enforces
 * both, and the form asks for them rather than letting somebody through with a
 * shrug. A year of "other" with no comment is a year of unusable churn data,
 * which is the whole argument for the closed list.
 *
 * Cancellation is at period end by default: somebody who has paid for the month
 * keeps the month.
 */
export async function cancelSubscriptionAction(
  _previous: ActionResult<{ cancelled: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ cancelled: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const subscriptionId = String(form.get('subscriptionId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;

  const parsed = CancelFormSchema.safeParse({
    reason: form.get('reason'),
    comment: emptyToNull(String(form.get('comment') ?? '')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That cancellation could not be recorded.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/me/subscriptions/${encodeURIComponent(subscriptionId)}`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'billing'));
  return success({ cancelled: true });
}

/**
 * TASK-324 · add a plan to **this listing** (`PLAN-4`).
 *
 * `POST /businesses/:id/plan-subscriptions`: the API decides whether the plan
 * may be bought for one listing and whether the listing already holds it. The
 * card charged is the saved card of the member pressing the button.
 */
export async function addListingPlanAction(
  _previous: ActionResult<{ added: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ added: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const planId = String(form.get('planId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;
  if (planId.length === 0) return failure('Pick an add-on first.', { code: 'validation_failed' });

  try {
    await apiFetch({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/plan-subscriptions`,
      body: { planId },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
      idempotencyKey: crypto.randomUUID(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'billing'));
  return success({ added: true });
}

/** TASK-324 · cancel one add-on of this listing, with a reason. The others are untouched. */
export async function cancelListingPlanAction(
  _previous: ActionResult<{ cancelled: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ cancelled: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const subscriptionId = String(form.get('subscriptionId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;

  const parsed = CancelFormSchema.safeParse({
    reason: form.get('reason'),
    comment: emptyToNull(String(form.get('comment') ?? '')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That cancellation could not be recorded.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/businesses/${encodeURIComponent(businessId)}/plan-subscriptions/${encodeURIComponent(subscriptionId)}`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'billing'));
  return success({ cancelled: true });
}

/**
 * Stripe Connect onboarding for this listing (feature map §28's "Payout
 * account").
 *
 * Returns the Stripe-hosted URL rather than redirecting from the server,
 * because the link is short-lived and the browser is what has to follow it
 * while the person is still there. The same action also *refreshes* an account
 * that exists, which is how an owner who abandoned onboarding halfway resumes.
 */
export async function startPayoutOnboardingAction(
  _previous: ActionResult<{ onboardingUrl: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ onboardingUrl: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;
  // The API requires the country (`StartConnectOnboardingDto`); without it this
  // press could only ever 400 (PRD §12 q1051). On a resume the panel sends the
  // account's own, because Stripe fixes it at creation.
  const country = String(form.get('country') ?? '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/u.test(country)) {
    return failure('Enter the two-letter code of the country your bank account is in.', {
      fieldErrors: [{ path: 'country', code: 'invalid', message: 'Two letters, like GB.' }],
    });
  }

  try {
    const result = await apiFetch<{ onboardingUrl: string }>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/payouts/onboarding`,
      body: { country },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(businessPath(businessId, 'billing'));
    return success({ onboardingUrl: result.onboardingUrl });
  } catch (error) {
    // The API's refusal here is a deliberate 503 (no Stripe, no permitted
    // countries) and arrives with its sentence stripped (PRD §12 q680), so it
    // is worded by its status — the dues page's payout step says the same.
    if (error instanceof ApiError && error.status === 503) {
      return failure('Payouts can’t be set up on this deployment right now.', {
        code: 'unavailable',
      });
    }
    return apiFailure(error);
  }
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
