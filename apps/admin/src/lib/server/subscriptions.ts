import 'server-only';

/**
 * The Subscriptions console's reads (`PLAN-1`, `PLAN-2`, feature map §29, §40).
 *
 * Six §40 nodes over `modules/entitlement` and `modules/commerce`'s coupon
 * half: Plans, Entitlements, Quotas, Pricing/Geo, Trials/Coupons and History.
 * They are one module here because they are one plan row seen six ways — the
 * builder, the matrix, the quota-kind cells of that matrix, the price fields,
 * the coupon table, and `admin_audit`.
 *
 * ## `/me/can` is read beside the matrix, and it is the acceptance criterion
 *
 * A cell in the grid is the *rule*. What `can()` answers for a caller is the
 * *resolution*, after flag, geo, mode, entitlement, role and quota — six steps,
 * of which the matrix is one. Showing both is the same arrangement the Feature
 * Flags screen makes with `/flags/evaluate`, for the same reason: they
 * routinely disagree and both are correct.
 *
 * It is also what this task's third acceptance criterion asserts changes after
 * an edit. The delay is real and worth knowing: a matrix write invalidates
 * **nothing**, because enumerating a popular plan's subscribers would be one
 * cache delete per account inside an admin request. The bound is
 * `entitlement.cache_ttl_seconds`, whose *schema* caps it at sixty — a ceiling
 * in the schema rather than only in the default, so the delay cannot be
 * configured into something that feels broken.
 */

import {
  CanResponseSchema,
  CouponSchema,
  PlanEntitlementSchema,
  PlanSchema,
  PlanSubscriberPageSchema,
  UserSubscriptionSchema,
  type PlanSubscriberPage,
  type CanResponse,
  type Coupon,
  type FeatureAudience,
  type FeatureKey,
  type Plan,
  type PlanEntitlement,
  type UserSubscription,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type { CanResponse, Coupon, Plan, PlanEntitlement, UserSubscription };

/* ------------------------------------------------------------------ plans */

export async function listPlans(audience?: FeatureAudience): Promise<ReadResult<Plan[]>> {
  return parsed(
    await readApi<unknown>(`/admin/plans${queryString({ audience })}`),
    PlanSchema.array(),
  );
}

/** One plan and its entitlement matrix — the grid's own read. */
export interface PlanWithMatrix {
  readonly plan: Plan;
  readonly entitlements: readonly PlanEntitlement[];
}

export async function planWithMatrix(id: string): Promise<ReadResult<PlanWithMatrix>> {
  return parsed(
    await readApi<unknown>(`/admin/plans/${encodeURIComponent(id)}`),
    z.object({ plan: PlanSchema, entitlements: z.array(PlanEntitlementSchema) }),
  );
}

/**
 * The plans of one audience whose matrix grants a **boolean** capability —
 * what a console explaining an add-on shows under "who can have it" (P99d:
 * `receptionist`). One read per plan, in parallel; any failed read fails the
 * whole answer, because a partial list would read as "only these plans sell
 * it" when it means "only these plans could be read".
 */
export async function plansGranting(
  key: FeatureKey,
  audience: FeatureAudience,
): Promise<ReadResult<Plan[]>> {
  const plans = await listPlans(audience);
  if (!plans.ok) return plans;
  const matrices = await Promise.all(plans.data.map(async (plan) => planWithMatrix(plan.id)));
  const granting: Plan[] = [];
  for (const [index, read] of matrices.entries()) {
    if (!read.ok) return read;
    const cell = read.data.entitlements.find((entry) => entry.featureKey === key);
    const plan = plans.data[index];
    if (cell?.value === true && plan !== undefined) granting.push(plan);
  }
  return { ok: true, data: granting };
}

/* ---------------------------------------------------------------- coupons */

export async function listCoupons(): Promise<ReadResult<Coupon[]>> {
  return parsed(await readApi<unknown>('/admin/coupons'), CouponSchema.array());
}

/* ----------------------------------------------------------- subscriptions */

/** Every subscription one account holds, live or ended. */
export async function subscriptionsFor(userId: string): Promise<ReadResult<UserSubscription[]>> {
  return parsed(
    await readApi<unknown>(`/admin/users/${encodeURIComponent(userId)}/subscriptions`),
    UserSubscriptionSchema.array(),
  );
}

/** TASK-329 · who holds a plan now; for an add-on each row names its listing. */
export async function planSubscribers(
  planId: string,
  offset: number,
): Promise<ReadResult<PlanSubscriberPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/plans/${encodeURIComponent(planId)}/subscribers${queryString({
        limit: PLAN_SUBSCRIBERS_PAGE_SIZE,
        offset,
      })}`,
    ),
    PlanSubscriberPageSchema,
  );
}

export const PLAN_SUBSCRIBERS_PAGE_SIZE = 25;

/* -------------------------------------------------------------------- can */

/**
 * How the `can()` pipeline resolves for **this operator**, right now.
 *
 * Authenticated and about the caller — unlike `/flags/evaluate`, which is
 * public — so what it shows is one internal account's resolution and never a
 * subscriber's. That is the honest thing a console can show without asking for
 * an account id, and the screen says so rather than implying it is universal.
 */
export async function canFor(keys: readonly FeatureKey[]): Promise<ReadResult<CanResponse>> {
  if (keys.length === 0) return { ok: true, data: { decisions: {} } };

  /*
   * `keys` is a **repeated** parameter, not a comma-joined one. The DTO's
   * transform reads a bare string as a one-element array, so `?keys=a,b` would
   * arrive as the single key `"a,b"` and be refused — an error about a key
   * nobody typed. `queryString` sets one value per name, so this is built by
   * hand.
   */
  const search = new URLSearchParams();
  for (const key of keys.slice(0, MAX_CAN_KEYS)) search.append('keys', key);

  return parsed(await readApi<unknown>(`/me/can?${search.toString()}`), CanResponseSchema);
}

/** `CanQueryDto`'s own ceiling. Asking for more is a 400 rather than a truncation. */
export const MAX_CAN_KEYS = 50;

/*
 * `MatrixKey`, `keysForAudience` and `quotaKeys` used to live here. They read
 * `FEATURE_KEY_META` and nothing else — no fetch, no cookie — so they moved to
 * `lib/entitlement-matrix.ts` and are re-exported. See `lib/read-failure.ts`
 * for the rule.
 */
export { keysForAudience, quotaKeys, type MatrixKey } from '@/lib/entitlement-matrix';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}
