'use server';

/**
 * The organizer's Event Boost — two writes (`EVT-10`; P87e, over P87a's API;
 * ADR-106).
 *
 * P28's four steps in each: same-origin + CSRF, the contracts schema, the
 * session, then the API.
 *
 * - {@link buyBoost} is a **payment**, so it carries an `Idempotency-Key` the
 *   panel mints when the person commits and reuses on a retry (P56). It
 *   deliberately does **not** redirect: its answer is a Stripe client secret
 *   the same screen then confirms, the `sendGift` arrangement.
 * - {@link cancelBoost} **redirects**, because its success changes what the
 *   page renders (P52's rule) and a refund message that never paints is copy
 *   to delete.
 *
 * A refusal keeps the API's `reason` as `code` (`boost_unavailable`,
 * `too_many_boosts`, `subject_not_owned`, `plan`…), so the panel words the
 * ones it knows and shows the API's own sentence for anything else.
 *
 * **Nothing here prices anything and nothing here picks a kind.** The package
 * carries the price the API resolved for this request's country, and
 * `PROMOTION_RULES` already says an `event_boost` promotes an event — which is
 * why the purchase body names an event id and no kind at all.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  AdEventBoostPurchaseSchema,
  AdPromotionPurchaseResultSchema,
  IdSchema,
  type AdPromotionPurchaseResult,
} from '@jeiger/contracts';

import { BOOST_SENTENCES } from '@/lib/event-form-sentences';
import {
  failure,
  fromZodWorded,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { boostHref } from '@/lib/boost-view';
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

/** Every checked box of one name, as the ids they are. */
function ids(form: FormData, name: string): readonly string[] {
  return form
    .getAll(name)
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/** The API's refusal, keeping its reason (the ads module's code or the pipeline step). */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.denyReason ?? error.code,
    });
  }
  return failure(fallback);
}

/**
 * `POST /me/ads/promotions` — buy a boost of an event you organize.
 *
 * Targeting is sent **only when the organizer narrowed something**: an empty
 * array and an absent key mean the same thing to `targetingMatches`, and
 * sending empties would record a choice nobody made.
 */
export async function buyBoost(
  _previous: ActionResult<AdPromotionPurchaseResult> | undefined,
  form: FormData,
): Promise<ActionResult<AdPromotionPurchaseResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success)
    return failure('This boost could not be bought. Reload the page and try again.');

  const locationIds = ids(form, 'locationIds');
  const interests = ids(form, 'interests');
  const targeting = {
    ...(locationIds.length === 0 ? {} : { locationIds }),
    ...(interests.length === 0 ? {} : { interests }),
  };

  const parsed = AdEventBoostPurchaseSchema.safeParse({
    packageId: field(form, 'packageId'),
    eventId: field(form, 'eventId'),
    creative: {
      headline: field(form, 'headline'),
      body: field(form, 'body') ?? null,
      cta: field(form, 'cta'),
    },
    ...(Object.keys(targeting).length === 0 ? {} : { targeting }),
  });
  if (!parsed.success)
    return fromZodWorded(parsed.error, 'Check the boost’s details.', BOOST_SENTENCES);

  try {
    return success(
      AdPromotionPurchaseResultSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: '/me/ads/promotions',
          body: parsed.data,
          accessToken: guarded.token,
          forward: await forwardedFromHeaders(),
          idempotencyKey: key.data,
        }),
      ),
    );
  } catch (error) {
    return fromApi(error, 'This boost could not be bought.');
  }
}

/**
 * `POST /me/ads/promotions/:campaignId/cancel` — stop a boost, then show the
 * screen again.
 *
 * Never gated: switching the feature off must stop new purchases rather than
 * strand money somebody already spent, and the API takes the same view.
 */
export async function cancelBoost(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const eventId = IdSchema.safeParse(field(form, 'eventId'));
  const campaignId = IdSchema.safeParse(field(form, 'campaignId'));
  if (!eventId.success || !campaignId.success) return failure('That boost could not be found.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/me/ads/promotions/${encodeURIComponent(campaignId.data)}/cancel`,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return fromApi(error, 'This boost could not be cancelled.');
  }
  /*
   * Outside the try, because `redirect()` works by throwing — and **both**,
   * because the destination differs from this page only by a query string and
   * the App Router would otherwise serve the same segment from its cache with
   * the cancelled boost still drawn as running (P85e's rule, PRD §12 q685).
   */
  revalidatePath(boostHref(eventId.data));
  redirect(`${boostHref(eventId.data)}?cancelled=1`);
}
