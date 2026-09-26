'use server';

/**
 * Monetization ▸ Dynamic Pricing and ▸ Revenue Streams — the writes (feature
 * map §39; `MON-2`, `MON-3`; TASK-092e over TASK-092c's price book and the
 * fee schedule's own routes; ADR-123, ADR-124).
 *
 * Every verb is the API's own and asks what its route asks: a price and a
 * price test are terms of a plan (`permission.plan.edit`), a fee row is money
 * (`permission.finance.manage`). The API audits each in its transaction.
 *
 * Every write changes what the page it came from renders — a row gains a
 * state, a control disappears — so each one `revalidatePath`s **and**
 * `redirect`s with a closed-list outcome (P85e: on a dynamic page either alone
 * does nothing). A refusal returns instead, and the forms that expect one
 * (a 400 naming a field, a 409 on a second running test) dispatch from
 * `onSubmit` so what was typed survives it (P88e).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { detailFieldErrorsOf } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  DYNAMIC_PRICING_PATH,
  REVENUE_STREAMS_PATH,
  dynamicPricingHref,
  readFeeRowForm,
  readPriceEndForm,
  readPriceRowForm,
  readPriceTestForm,
  type MonetizationOutcome,
} from '@/lib/monetization-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const PLAN_EDIT = 'permission.plan.edit' as const;
const FINANCE = 'permission.finance.manage' as const;

type Result = ActionResult<never>;

function pricingDone(planId: string, done: MonetizationOutcome): never {
  revalidatePath(DYNAMIC_PRICING_PATH);
  redirect(dynamicPricingHref(planId, done) as Route);
}

/* ------------------------------------------------------------ prices */

/** `POST /admin/plans/:id/prices` — a row in the book, from now or later. */
export async function schedulePriceAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, PLAN_EDIT);
  if (!guard.ok) return guard;

  const planId = z.uuid().safeParse(form.get('planId'));
  if (!planId.success) return failure('That plan could not be identified.');
  const read = readPriceRowForm(form);
  if (!read.ok) {
    return failure('The price could not be scheduled as written.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/plans/${planId.data}/prices`,
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The price could not be scheduled.');
  }
  pricingDone(planId.data, 'price_scheduled');
}

/** `PATCH /admin/plans/:id/prices/:priceId` — the one edit a price allows. */
export async function endPriceAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, PLAN_EDIT);
  if (!guard.ok) return guard;

  const planId = z.uuid().safeParse(form.get('planId'));
  const priceId = z.uuid().safeParse(form.get('priceId'));
  if (!planId.success || !priceId.success) return failure('That price could not be identified.');
  const read = readPriceEndForm(form);
  if (!read.ok) {
    return failure('The end could not be read.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `/admin/plans/${planId.data}/prices/${priceId.data}`,
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The price could not be ended.');
  }
  pricingDone(planId.data, 'price_ended');
}

/** `DELETE /admin/plans/:id/prices/:priceId` — only before it takes effect. */
export async function withdrawPriceAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, PLAN_EDIT);
  if (!guard.ok) return guard;

  const planId = z.uuid().safeParse(form.get('planId'));
  const priceId = z.uuid().safeParse(form.get('priceId'));
  if (!planId.success || !priceId.success) return failure('That price could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/plans/${planId.data}/prices/${priceId.data}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The price could not be withdrawn.');
  }
  pricingDone(planId.data, 'price_withdrawn');
}

/* ------------------------------------------------------- price tests */

/** `POST /admin/pricing/tests` — a draft. Nobody is assigned until it starts. */
export async function createPriceTestAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, PLAN_EDIT);
  if (!guard.ok) return guard;

  const read = readPriceTestForm(form);
  if (!read.ok) {
    return failure('The test could not be created as written.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/pricing/tests',
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The test could not be created.');
  }
  pricingDone(read.input.planId, 'test_created');
}

/** `POST /admin/pricing/tests/:testId/status` — start, or end. Nothing goes back. */
export async function setPriceTestStatusAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, PLAN_EDIT);
  if (!guard.ok) return guard;

  const planId = z.uuid().safeParse(form.get('planId'));
  const testId = z.uuid().safeParse(form.get('testId'));
  const status = z.enum(['running', 'ended']).safeParse(form.get('status'));
  if (!planId.success || !testId.success || !status.success) {
    return failure('That change could not be read.');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/pricing/tests/${testId.data}/status`,
      body: { status: status.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The test’s status could not be changed.');
  }
  pricingDone(planId.data, status.data === 'running' ? 'test_running' : 'test_ended');
}

/* ---------------------------------------------------------- fee rows */

function streamsDone(done: MonetizationOutcome): never {
  revalidatePath(REVENUE_STREAMS_PATH);
  redirect(`${REVENUE_STREAMS_PATH}?done=${done}` as Route);
}

/** `POST /admin/fee-schedule` — rows are never edited; a change is a newer row. */
export async function createFeeRowAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const read = readFeeRowForm(form);
  if (!read.ok) {
    return failure('The fee row could not be written as it stands.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/fee-schedule',
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The fee row could not be written.');
  }
  streamsDone('fee_created');
}

/** `DELETE /admin/fee-schedule/:id` — the row stays readable and prices nothing. */
export async function deactivateFeeRowAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = z.uuid().safeParse(form.get('feeRowId'));
  if (!id.success) return failure('That fee row could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/fee-schedule/${id.data}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The fee row could not be deactivated.');
  }
  streamsDone('fee_deactivated');
}

function apiFailure(error: unknown, fallback: string): Result {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailFieldErrorsOf(error.envelope.details)],
    code: error.code,
  });
}
