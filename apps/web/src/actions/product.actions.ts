'use server';

/**
 * The masonry card's actions (`HOME-3`, `HOME-4`, PDD §7 steps 4 and 5).
 *
 * Every one follows P28's four steps in order — CSRF, the shared zod schema,
 * an auth check *inside* the action, then the API call — and the order is the
 * point: a request that should not have been made is not worth validating.
 *
 * ## `FormData`, even though these are fired from script
 *
 * The card is a client component, so nothing here degrades to a `<form>`. The
 * shape is still `FormData` because that is how every other action in this app
 * carries its CSRF token, and one mechanism with one test is worth more than a
 * second signature that happens to be tidier at three call sites.
 *
 * ## What an action does *not* do
 *
 * It does not decide whether the viewer may act. `MasonryPageSchema.actions`
 * already carries a `can()` decision per action, resolved once per page, and
 * the card renders from it — so a hidden control cannot be clicked. What this
 * module relies on is the *server* half of that: `@Requires` on the API, which
 * runs the same resolver. A client-side gate is an affordance; the API's is the
 * enforcement.
 *
 * ## `gift` is deliberately not here
 *
 * `apps/api` refuses it by name rather than logging it — "a counter for a gift
 * nobody can pay for is a number that means nothing" — and `HOME-5` arrives
 * with P76's Stripe flow. The card hides the entry when `gift_this` is off,
 * which is its shipped state, so this is belt and braces rather than the only
 * thing stopping it.
 */

import {
  EventDraftWriteSchema,
  ProductActionSchema,
  type EventDraft,
  type ProductActionType,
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

/** `ProductActionResponse`. `url` is present only for a `visit`. */
export interface ProductActionOutcome {
  readonly recorded: boolean;
  readonly type: ProductActionType;
  /**
   * The moderated Visit Site target.
   *
   * The API answers with the URL rather than redirecting to it, "so the client
   * chooses how to open it and this endpoint never becomes an open redirector".
   * This app does the same: it hands the URL back and the card opens it.
   */
  readonly url?: string;
}

/* ------------------------------------------------------------------ helpers */

/** Steps 1 and 3, shared. Returns a failure so a caller can return it directly. */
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

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/* ------------------------------------------------------------- card actions */

/**
 * Record one card action — `like`, `wishlist`, `rate`, `share` or `visit`.
 *
 * The *effects* are the API's: a wishlist becomes a `COL-1` collection entry
 * and a rating becomes a `REV-1` review, performed by the modules that own
 * those tables. This app posts the action and renders what comes back; it does
 * not also add the collection item, which would be the same write twice.
 *
 * A spent like quota answers 429, which reaches the caller as
 * `code: 'rate_limited'` — `product.likes_per_user_per_day` is a config row and
 * this app neither knows nor needs the number.
 */
export async function recordProductAction(
  _previous: ActionResult<ProductActionOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<ProductActionOutcome>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const productId = field(form, 'productId');
  if (productId === undefined) return failure('That product could not be identified.');

  const rating = field(form, 'rating');
  // The same schema the API validates with, so the `rate`/`rating` pairing is
  // rejected here for the same reason and with the same message.
  const parsed = ProductActionSchema.safeParse({
    type: field(form, 'type'),
    ...(rating === undefined ? {} : { rating: Number(rating) }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That action could not be recorded.');

  try {
    return success(
      await apiFetch<ProductActionOutcome>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `/products/${productId}/actions`,
        body: parsed.data,
        accessToken: guarded.token,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That action could not be recorded.');
  }
}

/* ---------------------------------------------------- HOME-4: the event draft */

/**
 * Open a pre-filled event draft from a card (`HOME-4`, PDD §7 step 5).
 *
 * > "`create_event` returns a pre-filled draft: `POST /events/drafts
 * > { fromProductId, type }` → server seeds `event_themes` and returns the
 * > draft ID; client navigates to the event form."
 *
 * Two calls, in this order, and the order matters:
 *
 * 1. **`POST /events/drafts`**, which carries `@Requires` and is therefore the
 *    thing that can refuse. A `plan` refusal comes back as a failure the card
 *    turns into an upgrade prompt.
 * 2. **the `create_event` counter**, best-effort and *after* the draft. `HOME-6`
 *    counts intent, and a counter incremented for an attempt the platform
 *    refused would make the business dashboard's "events created from this
 *    product" a number that overstates itself. A failure here is swallowed: a
 *    draft the user can open must not be lost to a statistics write.
 *
 * The redirect is the caller's, not this action's — the card is a client
 * component inside an infinite list and `redirect()` from here would throw
 * through its transition.
 */
export async function createEventDraft(
  _previous: ActionResult<EventDraft> | undefined,
  form: FormData,
): Promise<ActionResult<EventDraft>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = EventDraftWriteSchema.safeParse({
    fromProductId: field(form, 'productId'),
    type: field(form, 'type'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That event could not be started.');

  let draft: EventDraft;
  try {
    draft = await apiFetch<EventDraft>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/events/drafts',
      body: parsed.data,
      accessToken: guarded.token,
    });
  } catch (error) {
    if (error instanceof ApiError && error.denyReason === 'plan') {
      return failure(error.envelope.message, { code: 'plan' });
    }
    return fromApi(error, 'That event could not be started.');
  }

  try {
    await apiFetch<ProductActionOutcome>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/products/${parsed.data.fromProductId}/actions`,
      body: { type: 'create_event' },
      accessToken: guarded.token,
    });
  } catch {
    // Best-effort — see the header. The draft exists and that is what matters.
  }

  return success(draft);
}
