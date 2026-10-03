'use server';

/**
 * A group's membership dues, the organizer's writes (`RSVP-5`; feature map
 * §14 row 7 "Configure", §28 row 4; TASK-103d; ADR-150).
 *
 * | Action | API route | Gate on the API |
 * | --- | --- | --- |
 * | `saveDuesPlanAction` | `PUT /groups/:id/dues/manage/plan` | `@Requires('group.dues')` + `permission.group.dues` |
 * | `retireDuesPlanAction` | `DELETE …/dues/manage/plan` | the same |
 * | `waiveDuesAction` | `POST …/dues/manage/members/:duesId/waive` | the same |
 * | `refundDuesChargeAction` | `POST …/dues/manage/charges/:chargeId/refund` | the same |
 * | `startMyPayoutsAction` | `POST /me/payouts/onboarding` | your own account |
 *
 * Every write re-reads `GET /me/groups` through `authoriseGroup` and asks
 * `permission.group.dues` **at this group** — only the Primary Organizer holds
 * it, because the money is paid into their account (q1027).
 *
 * ## An amount is minor units in the plan's own currency
 *
 * The box is read with the contracts parser the member's side uses
 * (`parseGiftAmount`) in the currency's own decimals — a yen plan has none — and
 * an unreadable box is a field error, never a silent zero.
 *
 * ## The page the write happened on is refreshed
 *
 * The dues page is dynamic: `revalidatePath` expires it and `refresh()`
 * re-renders it (P85e's rule — either alone did nothing on a same-page write).
 *
 * ## A 5xx says what it can
 *
 * The API's filter strips a 5xx's message and reason (q680), so a deliberate
 * 503 — Stripe not configured here — would read "An unexpected error occurred".
 * A refund's 503 says nothing was refunded; any other 5xx asks for a refresh
 * rather than promising either way (q1047's wording).
 */

import { refresh, revalidatePath } from 'next/cache';
import {
  DuesRefundInputSchema,
  DuesWaiveInputSchema,
  GroupDuesPlanInputSchema,
  IdSchema,
  parseGiftAmount,
  type GroupDuesPlan,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { authoriseGroup } from '@/actions/guard';
import { groupConsolePath } from '@/lib/group-nav';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const DUES = 'permission.group.dues';

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : null;
}

const managePath = (groupId: string): string =>
  `/groups/${encodeURIComponent(groupId)}/dues/manage`;

async function call<T>(
  token: string,
  request: { readonly method: 'PUT' | 'POST' | 'DELETE'; readonly path: string; body?: unknown },
): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

function done(groupId: string): void {
  revalidatePath(groupConsolePath(groupId, 'dues'));
  refresh();
}

function failureOf(error: unknown, unavailable: string): ActionFailure {
  if (error instanceof ApiError && error.status === 503) {
    return failure(unavailable, { code: 'unavailable' });
  }
  if (error instanceof ApiError && error.status >= 500) {
    return failure(
      'Something went wrong on our side. Refresh the page to see where things stand.',
      { code: 'server_error' },
    );
  }
  return apiFailure(error) as ActionFailure;
}

/** The group and the guard, in one step every action takes first. */
async function authorise(
  form: FormData,
): Promise<
  { readonly ok: true; readonly token: string; readonly groupId: string } | ActionFailure
> {
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be identified.');
  const allowed = await authoriseGroup(form, groupId, DUES);
  return allowed.ok ? { ok: true, token: allowed.token, groupId } : allowed;
}

/**
 * Start or change the plan. A price or interval change reaches each member at
 * their next renewal; the currency cannot change while anybody pays (q1026) —
 * the API's refusal says so.
 */
export async function saveDuesPlanAction(
  _previous: ActionResult<GroupDuesPlan> | undefined,
  form: FormData,
): Promise<ActionResult<GroupDuesPlan>> {
  const allowed = await authorise(form);
  if (!allowed.ok) return allowed;

  const currency = field(form, 'currency').toUpperCase();
  const amountMinor = parseGiftAmount(field(form, 'amount'), currency);
  if (amountMinor === null) {
    return failure('Enter the amount as a number, like 5 or 5.50.', {
      fieldErrors: [{ path: 'amountMinor', code: 'invalid', message: 'Enter an amount.' }],
    });
  }
  const trial = field(form, 'trialDays');
  const parsed = GroupDuesPlanInputSchema.safeParse({
    amountMinor,
    currency,
    interval: field(form, 'interval'),
    trialDays: trial === '' ? 0 : Number(trial),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That plan could not be saved as written.');

  try {
    const plan = await call<GroupDuesPlan>(allowed.token, {
      method: 'PUT',
      path: `${managePath(allowed.groupId)}/plan`,
      body: parsed.data,
    });
    done(allowed.groupId);
    return success(plan);
  } catch (error) {
    return failureOf(error, 'Dues can’t be set up on this deployment right now.');
  }
}

/** Stop new members joining; paid-up members end with their period, owing ones now. */
export async function retireDuesPlanAction(
  _previous: ActionResult<{ readonly retired: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly retired: true }>> {
  const allowed = await authorise(form);
  if (!allowed.ok) return allowed;
  try {
    await call(allowed.token, { method: 'DELETE', path: `${managePath(allowed.groupId)}/plan` });
    done(allowed.groupId);
    return success({ retired: true });
  } catch (error) {
    return failureOf(error, 'The plan could not be stopped right now. Nothing changed.');
  }
}

/** Waive the owed period, or the next one for a member who is paid up. */
export async function waiveDuesAction(
  _previous: ActionResult<{ readonly waived: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly waived: true }>> {
  const allowed = await authorise(form);
  if (!allowed.ok) return allowed;
  const duesId = idOf(form, 'duesId');
  if (duesId === null) return failure('That member’s dues could not be identified.');
  const parsed = DuesWaiveInputSchema.safeParse({ note: field(form, 'note') });
  if (!parsed.success) {
    return failure('Say why you are waiving it — the member is not shown this note.', {
      fieldErrors: [{ path: 'note', code: 'required', message: 'Add a note.' }],
    });
  }
  try {
    await call(allowed.token, {
      method: 'POST',
      path: `${managePath(allowed.groupId)}/members/${duesId}/waive`,
      body: parsed.data,
    });
    done(allowed.groupId);
    return success({ waived: true });
  } catch (error) {
    return failureOf(error, 'Nothing was waived: dues aren’t available right now.');
  }
}

/** Give one paid period back — the member's card is refunded first (Stripe-first). */
export async function refundDuesChargeAction(
  _previous: ActionResult<{ readonly refunded: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly refunded: true }>> {
  const allowed = await authorise(form);
  if (!allowed.ok) return allowed;
  const chargeId = idOf(form, 'chargeId');
  if (chargeId === null) return failure('That payment could not be identified.');
  const parsed = DuesRefundInputSchema.safeParse({ reason: field(form, 'reason') });
  if (!parsed.success) {
    return failure('Give a reason for the refund.', {
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Add a reason.' }],
    });
  }
  try {
    await call(allowed.token, {
      method: 'POST',
      path: `${managePath(allowed.groupId)}/charges/${chargeId}/refund`,
      body: parsed.data,
    });
    done(allowed.groupId);
    return success({ refunded: true });
  } catch (error) {
    return failureOf(
      error,
      'Refunds aren’t available on this deployment right now. Nothing was refunded.',
    );
  }
}

/**
 * Open (or resume) the organizer's **own** payout account — the one dues are
 * paid into, and the plan write's precondition. The link is short-lived, so it
 * is returned for the browser to follow rather than redirected to (the
 * listing's Billing page does the same).
 */
export async function startMyPayoutsAction(
  _previous: ActionResult<{ readonly onboardingUrl: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly onboardingUrl: string }>> {
  const allowed = await authorise(form);
  if (!allowed.ok) return allowed;
  const country = field(form, 'country').toUpperCase();
  if (!/^[A-Z]{2}$/u.test(country)) {
    return failure('Enter the two-letter code of the country your bank account is in.', {
      fieldErrors: [{ path: 'country', code: 'invalid', message: 'Two letters, like GB.' }],
    });
  }
  try {
    const result = await call<{ onboardingUrl: string }>(allowed.token, {
      method: 'POST',
      path: '/me/payouts/onboarding',
      body: { country },
    });
    done(allowed.groupId);
    return success({ onboardingUrl: result.onboardingUrl });
  } catch (error) {
    return failureOf(error, 'Payouts can’t be set up on this deployment right now.');
  }
}
