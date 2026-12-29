'use server';

/**
 * The Subscriptions console's writes (`PLAN-1`, `PLAN-2`, feature map §29, §40).
 *
 * ## The matrix is replaced, never patched
 *
 * `PUT /admin/plans/:id/entitlements` takes the whole grid, and
 * `PlanEntitlementsInputSchema` refuses a duplicate key rather than taking the
 * last one. That is deliberate on both sides: an administrator editing a plan
 * is looking at every cell at once, and a patch API makes "remove this grant" a
 * different verb from "change it" — which is how a revoked capability ends up
 * still granted. The form posts every cell, so an unticked box *is* a removal.
 *
 * This is the write this task's third acceptance criterion asserts: the cell
 * changes, the API invalidates the entitlement cache, and `/me/can` answers
 * differently within `entitlement.cache_ttl_seconds`.
 *
 * ## A value's shape is decided by its key's kind
 *
 * `boolean`, `limit` and `quota` are three different `value_json` shapes, and
 * `entitlementValueSchemaFor` is the contract that says which. Parsing here
 * means a grid that sent `{granted: true}` for a quota key is refused with the
 * key named, rather than stored and ignored by the resolver.
 *
 * ## Slug and audience are set once
 *
 * `PlanInputSchema` has neither: a slug is cached in every `upgradePath` a
 * client holds, and an audience change would move a plan between two price
 * lists. Both are creation-time, which is why the create form asks for them and
 * the edit form does not.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  CouponInputSchema,
  entitlementValueSchemaFor,
  FEATURE_AUDIENCES,
  isFeatureKey,
  PlanEntitlementsInputSchema,
  PlanInputSchema,
  QUOTA_PERIODS,
  SubscriptionGrantSchema,
  type EntitlementValue,
  type FeatureKey,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { LIFETIME_PLANS_PATH } from '@/lib/monetization-consoles';
import {
  grantFromForm,
  planFormReturnHref,
  planInputFromForm,
  planSubscribersPath,
} from '@/lib/plan-form';

const PLANS_PATH = '/subscriptions/plans';
const MATRIX_PATH = '/subscriptions/entitlements';

export interface PlanWriteResult {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

/* ------------------------------------------------------------------ plans */

const CreatePlanSchema = z.object({
  slug: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/u, 'A slug is lower_snake_case.'),
  audience: z.enum(FEATURE_AUDIENCES),
  plan: PlanInputSchema,
});

export async function createPlanAction(
  _previous: ActionResult<PlanWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<PlanWriteResult>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const parsed = CreatePlanSchema.safeParse({
    slug: text(form, 'slug'),
    audience: form.get('audience'),
    plan: planInputFromForm(form),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That plan could not be created.');

  try {
    await apiFetch<PlanWriteResult>({
      method: 'POST',
      path: '/admin/plans',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That plan could not be created.');
  }

  /*
   * TASK-092e · the list above the form must show the new row, and neither
   * `revalidatePath` nor `refresh()` after a returned success did — the
   * Monetization e2e saw "Created." over a list without the plan. So both
   * pages navigate, to a URL that differs by its outcome (P52, P85e).
   */
  revalidatePath(PLANS_PATH);
  revalidatePath(LIFETIME_PLANS_PATH);
  redirect(
    planFormReturnHref({
      returnTo: form.get('returnTo'),
      audience: parsed.data.audience,
      planId: undefined,
      outcome: 'plan_created',
    }) as Route,
  );
}

export async function updatePlanAction(
  _previous: ActionResult<PlanWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<PlanWriteResult>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That plan could not be identified.');

  // Wrapped as the body is, so a refusal's path is `plan.<field>` — the path
  // the builder draws its errors on, and the one the API's own refusal names.
  const parsed = z.object({ plan: PlanInputSchema }).safeParse({ plan: planInputFromForm(form) });
  if (!parsed.success) return fromZod(parsed.error, 'That plan could not be saved.');

  try {
    await apiFetch<PlanWriteResult>({
      method: 'PUT',
      path: `/admin/plans/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That plan could not be saved.');
  }

  revalidatePath(PLANS_PATH);
  revalidatePath('/subscriptions/pricing-geo');
  revalidatePath(LIFETIME_PLANS_PATH);
  const audience = z.enum(FEATURE_AUDIENCES).safeParse(form.get('returnAudience'));
  redirect(
    planFormReturnHref({
      returnTo: form.get('returnTo'),
      audience: audience.success ? audience.data : undefined,
      planId: id,
      outcome: 'plan_saved',
    }) as Route,
  );
}

/* ----------------------------------------------------------- the matrix */

export interface MatrixWriteResult {
  readonly planId: string;
  readonly granted: number;
}

/**
 * Replace one plan's entitlement matrix.
 *
 * The form posts one field per key, named `cell:<featureKey>`, carrying the
 * JSON value for that cell. An absent field is an absent grant — which is what
 * "a replace, not a patch" means, and what makes unticking a box a revocation
 * rather than a no-op.
 */
export async function setEntitlementsAction(
  _previous: ActionResult<MatrixWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<MatrixWriteResult>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const planId = String(form.get('planId') ?? '');
  if (planId.length === 0) return failure('That plan could not be identified.');

  const cells: { featureKey: FeatureKey; value: EntitlementValue }[] = [];
  const badKeys: string[] = [];

  for (const [name, raw] of form.entries()) {
    if (!name.startsWith('cell:') || typeof raw !== 'string') continue;

    const key = name.slice('cell:'.length);
    if (!isFeatureKey(key)) {
      badKeys.push(key);
      continue;
    }

    const trimmed = raw.trim();
    // An empty cell is "not granted", which in a replace is simply an absent
    // row. Sending `null` would be a grant of nothing, which the value schemas
    // correctly refuse and which nobody means.
    if (trimmed.length === 0) continue;

    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return failure(`The value for ${key} is not valid JSON.`, {
        fieldErrors: [{ path: name, code: 'invalid', message: 'Not JSON.' }],
        code: 'validation_failed',
      });
    }

    const shape = entitlementValueSchemaFor(key).safeParse(value);
    if (!shape.success) {
      return failure(
        `The value for ${key} does not match the shape that key requires — a boolean key takes ` +
          'a bare true or false, a limit takes {"limit": n}, a quota takes {"limit": n, "period": p} ' +
          `with p one of ${QUOTA_PERIODS.map((period) => `"${period}"`).join(', ')}.`,
        {
          fieldErrors: [
            {
              path: name,
              code: 'invalid',
              message: shape.error.issues[0]?.message ?? 'Wrong shape.',
            },
          ],
          code: 'validation_failed',
        },
      );
    }

    cells.push({ featureKey: key, value: shape.data });
  }

  if (badKeys.length > 0) {
    return failure(
      `${badKeys.join(', ')} ${badKeys.length === 1 ? 'is' : 'are'} not a catalogued feature key.`,
    );
  }

  const parsed = PlanEntitlementsInputSchema.safeParse({ entitlements: cells });
  if (!parsed.success) return fromZod(parsed.error, 'That matrix could not be saved.');

  try {
    await apiFetch({
      method: 'PUT',
      path: `/admin/plans/${encodeURIComponent(planId)}/entitlements`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(MATRIX_PATH);
    revalidatePath('/subscriptions/quotas');
    return success({ planId, granted: cells.length });
  } catch (error) {
    return apiFailure(error, 'That matrix could not be saved.');
  }
}

/* ---------------------------------------------------------------- coupons */

const COUPONS_PATH = '/subscriptions/trials-coupons';

export interface CouponWriteResult {
  readonly id: string;
  readonly code: string;
}

export async function createCouponAction(
  _previous: ActionResult<CouponWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CouponWriteResult>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const parsed = CouponInputSchema.safeParse({
    code: text(form, 'code'),
    name: text(form, 'name'),
    kind: form.get('kind'),
    value: number(form, 'value'),
    currency: text(form, 'currency'),
    duration: form.get('duration'),
    durationInPeriods: number(form, 'durationInPeriods'),
    maxRedemptions: number(form, 'maxRedemptions'),
    expiresAt: text(form, 'expiresAt'),
    planIds: list(form, 'planIds'),
    countries: list(form, 'countries')?.map((entry) => entry.toUpperCase()),
    active: form.get('active') !== null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That coupon could not be created.');

  try {
    const created = await apiFetch<CouponWriteResult>({
      method: 'POST',
      path: '/admin/coupons',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(COUPONS_PATH);
    return success(created);
  } catch (error) {
    return apiFailure(error, 'That coupon could not be created.');
  }
}

/**
 * Turn a coupon on or off.
 *
 * The only edit a coupon has, and that is the API's decision rather than this
 * console's: a redeemed coupon is part of somebody's billing history, so
 * changing its value would rewrite what they were charged. Withdrawing it and
 * issuing another is the operation.
 */
export async function setCouponActiveAction(
  _previous: ActionResult<{ readonly id: string; readonly active: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string; readonly active: boolean }>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const id = String(form.get('id') ?? '');
  if (id.length === 0) return failure('That coupon could not be identified.');
  const active = String(form.get('active') ?? '') === 'true';

  try {
    await apiFetch({
      method: 'PUT',
      path: `/admin/coupons/${encodeURIComponent(id)}/active`,
      body: { active },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(COUPONS_PATH);
    return success({ id, active });
  } catch (error) {
    return apiFailure(error, 'That coupon could not be changed.');
  }
}

/* ----------------------------------------------------------------- shared */

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function number(form: FormData, name: string): number | undefined {
  const value = text(form, name);
  return value === undefined ? undefined : Number(value);
}

function list(form: FormData, name: string): string[] | undefined {
  const value = text(form, name);
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}

/* ------------------------------------------- TASK-329 · grants and their end */

const SubscriptionIdSchema = z.uuid();

/**
 * Grant a plan from the console (`POST /admin/users/:id/subscriptions`,
 * `permission.plan.edit`): a comp, a partner arrangement, a manual fix. With a
 * listing named, it is an add-on for that listing alone. The API audits it and
 * announces the change, so it applies on the account's next request.
 */
export async function grantPlanAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const read = grantFromForm(form);
  if (!read.ok) {
    return failure('Check the grant.', {
      code: 'validation_failed',
      fieldErrors: read.fieldErrors,
    });
  }
  const parsed = SubscriptionGrantSchema.safeParse(read.body);
  if (!parsed.success) return fromZod(parsed.error, 'That grant could not be made.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/users/${encodeURIComponent(read.userId)}/subscriptions`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That grant could not be made. Nothing was granted.');
  }

  const path = planSubscribersPath(parsed.data.planId);
  revalidatePath(path);
  redirect(`${path}?done=granted` as Route);
}

/**
 * End one subscription (`DELETE /admin/subscriptions/:id`). The row is kept as
 * history; the plan stops applying. A purchased subscription is ended here only
 * in what it entitles — its billing is the provider's, and the screen says so.
 */
export async function endSubscriptionAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.plan.edit');
  if (!guard.ok) return guard;

  const id = SubscriptionIdSchema.safeParse(form.get('subscriptionId'));
  const planId = SubscriptionIdSchema.safeParse(form.get('planId'));
  if (!id.success || !planId.success) return failure('That subscription could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/subscriptions/${id.data}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That subscription could not be ended. Nothing changed.');
  }

  const path = planSubscribersPath(planId.data);
  revalidatePath(path);
  redirect(`${path}?done=ended` as Route);
}
