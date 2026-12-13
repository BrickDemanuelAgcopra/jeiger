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
 * A gift is a payment, not a card action: the card opens `/gifts/new` and
 * `gift.actions.ts` sends it through `POST /gifts` (P76). The API refuses
 * `gift` on `/products/:id/actions` by name and counts a gift on its product
 * only once it has been paid for.
 */

import {
  dateInviteeMatches,
  EventDraftWriteSchema,
  ProductActionSchema,
  ProductLikeResultSchema,
  ProductRatingResultSchema,
  ProductRatingWriteSchema,
  ProductWishlistResultSchema,
  type EventDraft,
  type ProductActionType,
  type ProductLikeResult,
  type ProductRatingResult,
  type ProductWishlistResult,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { isRefused, matches } from '@/lib/server/dating';
import { profile } from '@/lib/server/profile';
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

/* ------------------------------------- Like, Wishlist and Rate as state (q1292) */

/** What a toggle answers: the state after the call and the people count. */
export type ProductToggleOutcome =
  | ({ readonly kind: 'like' } & ProductLikeResult)
  | ({ readonly kind: 'wishlist' } & ProductWishlistResult);

/**
 * `PUT|DELETE /products/:id/like` or `…/wishlist` — set the viewer's state
 * (TASK-182). Form fields: `productId`, `kind` (`like` | `wishlist`), `on`
 * (`true` | `false`). Idempotent on the API, so a double press or a retry
 * lands on the same state.
 */
export async function setProductToggle(
  _previous: ActionResult<ProductToggleOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<ProductToggleOutcome>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const productId = field(form, 'productId');
  if (productId === undefined) return failure('That product could not be identified.');
  const kind = field(form, 'kind');
  if (kind !== 'like' && kind !== 'wishlist') return failure('That action is not one of these.');
  const on = field(form, 'on') === 'true';
  // TASK-294: a wish names the combination chosen on the page ("Navy / M").
  const variantId = kind === 'wishlist' && on ? field(form, 'variantId') : undefined;
  const query = variantId === undefined ? '' : `?variantId=${encodeURIComponent(variantId)}`;

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: on ? 'PUT' : 'DELETE',
      path: `/products/${encodeURIComponent(productId)}/${kind}${query}`,
      accessToken: guarded.token,
    });
    if (kind === 'like') {
      const parsed = ProductLikeResultSchema.safeParse(payload);
      return parsed.success
        ? success({ kind, ...parsed.data })
        : failure('That like could not be read back.');
    }
    const parsed = ProductWishlistResultSchema.safeParse(payload);
    return parsed.success
      ? success({ kind, ...parsed.data })
      : failure('That Wishlist change could not be read back.');
  } catch (error) {
    return fromApi(error, 'That action could not be recorded.');
  }
}

/**
 * `PUT /products/:id/rating` — the viewer's one rating, upserted (TASK-182).
 * The scale is `review.rating_scale_max`; the API refuses a number outside it.
 */
export async function rateProduct(
  _previous: ActionResult<ProductRatingResult> | undefined,
  form: FormData,
): Promise<ActionResult<ProductRatingResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const productId = field(form, 'productId');
  if (productId === undefined) return failure('That product could not be identified.');
  const rating = field(form, 'rating');
  const parsed = ProductRatingWriteSchema.safeParse({
    rating: rating === undefined ? undefined : Number(rating),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose a rating.');

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `/products/${encodeURIComponent(productId)}/rating`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    const answered = ProductRatingResultSchema.safeParse(payload);
    return answered.success
      ? success(answered.data)
      : failure('That rating could not be read back.');
  } catch (error) {
    return fromApi(error, 'That rating could not be saved.');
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

  const matchId = field(form, 'matchId');
  // TASK-294: the combination chosen on the product page; the API checks it.
  const variantId = field(form, 'variantId');
  const parsed = EventDraftWriteSchema.safeParse({
    fromProductId: field(form, 'productId'),
    type: field(form, 'type'),
    // PRD §12 q450: the card's Date Event names the invitee by their match.
    ...(matchId === undefined ? {} : { matchId }),
    ...(variantId === undefined ? {} : { variantId }),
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
      path: `/products/${parsed.data.fromProductId ?? ''}/actions`,
      body: { type: 'create_event' },
      accessToken: guarded.token,
    });
  } catch {
    // Best-effort — see the header. The draft exists and that is what matters.
  }

  return success(draft);
}

/* ------------------------------------------------ q450: who the date is with */

/** One match the card's Date Event can name as the invitee. */
export interface DateInvitee {
  readonly matchId: string;
  /** `null` when the person has no display name; the dialog says "your match". */
  readonly name: string | null;
}

/**
 * The viewer's active matches, named, for the card's *Date Event* (PRD §12
 * q450). Read-only, so it asks no CSRF token; a signed-out viewer, Date Mode
 * off or any other refusal is an empty list, and the card then opens the draft
 * the way it always did. Only the first page: the dialog is a shortcut, and
 * *Suggest a Date* on the match itself reaches every match.
 */
export async function dateInvitees(): Promise<readonly DateInvitee[]> {
  const page = await matches();
  if (page === null || isRefused(page)) return [];
  const offered = dateInviteeMatches(page.items);
  const named = await Promise.all(
    offered.map(async (match): Promise<DateInvitee | null> => {
      const view = await profile(match.otherUserId);
      return view === null ? null : { matchId: match.id, name: view.displayName };
    }),
  );
  return named.filter((invitee): invitee is DateInvitee => invitee !== null);
}
