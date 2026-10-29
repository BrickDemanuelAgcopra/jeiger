import 'server-only';

/**
 * The masonry home feed's server read (`HOME-1`, `HOME-7`, PDD §7).
 *
 * One request gets a whole home page: the cards, the column ladder an
 * administrator configured, this caller's card-action availability and any CMS
 * bands. `MasonryPageSchema`'s own header explains why they travel together —
 * "a home page that needs four requests before it can render anything is a home
 * page with a blank first paint".
 *
 * ## A 403 here is not an error
 *
 * `masonry_home_v2` ships **off**, like every flag, and `GET /feed/masonry`
 * answers `403 { reason: 'flag' }` when it is. The endpoint's own Swagger says
 * what to do: *"render the v1 home page rather than an error"*. So this module
 * returns {@link FEED_DISABLED} and `/` renders its pre-masonry content. An
 * error boundary on the landing page because a rollout flag has not been turned
 * on yet would be the worst possible reading of `FLAG-1`.
 *
 * Every other failure resolves the same way, for the reason `cachedPublicFlags`
 * gives: a home page that cannot reach the feed service should still be a home
 * page.
 *
 * ## The read is per-caller, so it is not cached
 *
 * `actions` is resolved from `can()` for whoever is asking, and the page order
 * comes from a per-region daily seed. There is nothing here a `"use cache"`
 * scope could safely hold, and the attempt would be the worst class of cache
 * bug — one visitor's entitlements answered for another. `lib/server/cached.ts`
 * says the same thing from the other direction.
 */

import {
  MasonryPageSchema,
  gateOutcome,
  hiddenBecause,
  type Decision,
  type HiddenReason,
  type MasonryPage,
  type ProductCardAction,
} from '@jeiger/contracts';
import type { CreateEventAction, ProductCardAvailability } from '@jeiger/ui';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { accessToken } from '@/lib/server/session';

/** The feed is switched off for this caller. Not a failure — see the header. */
export const FEED_DISABLED = 'disabled' as const;

export type FeedResult = MasonryPage | typeof FEED_DISABLED;

export interface FeedRequest {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly categoryId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** One screenful of `HOME-1`, or `FEED_DISABLED`. */
export async function masonryPage(request: FeedRequest = {}): Promise<FeedResult> {
  const params = new URLSearchParams();
  if (request.cursor !== undefined) params.set('cursor', request.cursor);
  if (request.limit !== undefined) params.set('limit', String(request.limit));
  if (request.categoryId !== undefined) params.set('categoryId', request.categoryId);

  const query = params.size === 0 ? '' : `?${params.toString()}`;

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `/feed/masonry${query}`,
      // Present for a signed-in visitor and absent for everybody else. The
      // route is `@Public()`, so both are valid — what changes is `actions`.
      accessToken: await accessToken(),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });

    /*
     * Parsed, not cast. The page is rendered from `columns` and `actions`
     * without a second look, so a field the API stopped sending has to fail
     * here — where the fallback is the v1 home page — rather than three
     * components deeper as `undefined.sm`.
     */
    const parsed = MasonryPageSchema.safeParse(payload);
    return parsed.success ? parsed.data : FEED_DISABLED;
  } catch (error) {
    if (error instanceof ApiError && error.denyReason === 'flag') return FEED_DISABLED;
    // Every other failure resolves the same way. See the header.
    return FEED_DISABLED;
  }
}

/**
 * `MasonryPage.actions` → the map `ProductCard` takes.
 *
 * Two types for the same idea, and neither is wrong: the API answers with the
 * full `Decision` because a caller may want the reason, and the card takes a
 * `GateOutcome` because a component may not read one. `gateOutcome` is the
 * conversion and it lives in `@jeiger/contracts`, so this is four lines rather
 * than a policy.
 */
export function cardAvailability(
  actions: Partial<Record<ProductCardAction, Decision>>,
): ProductCardAvailability {
  const availability: ProductCardAvailability = {};

  for (const [action, decision] of Object.entries(actions) as [ProductCardAction, Decision][]) {
    availability[action] = gateOutcome(decision);
  }

  return availability;
}

/**
 * The actions refused only because an allowance is spent, with when it comes
 * back (`null` when the API did not say).
 *
 * `cardAvailability` reduces `quota` to `upgrade`, like `plan`, because the
 * card draws both the same way (`HOME-3`, TASK-127). Pressing one is where they
 * differ: a person whose month of Meetup Events is used up is told that and
 * when it ends, not that their plan lacks Meetup (TASK-130b).
 */
export function cardQuotaResets(
  actions: Partial<Record<ProductCardAction, Decision>>,
): Partial<Record<ProductCardAction, string | null>> {
  const resets: Partial<Record<ProductCardAction, string | null>> = {};

  for (const [action, decision] of Object.entries(actions) as [ProductCardAction, Decision][]) {
    if (!decision.allowed && decision.reason === 'quota') {
      resets[action] = decision.resetsAt ?? null;
    }
  }

  return resets;
}

/**
 * Why each Create Event child this caller was refused is refused, for the ones
 * `gateOutcome` would hide (TASK-200, PRD §12 q1254).
 *
 * The owner's rule (2026-10-26): every visitor sees Create Event and both its
 * children. A child refused for `plan` or `quota` is already drawn, marked
 * Upgrade; one refused for `flag`, `geo`, `mode` or `role` is drawn disabled
 * with the sentence this reason picks (`createEventReasons`), never dropped and
 * never a press that fails. `can()` still decides whether a create happens.
 */
export function cardCreateEventDenials(
  actions: Partial<Record<ProductCardAction, Decision>>,
): Partial<Record<CreateEventAction, HiddenReason>> {
  const denials: Partial<Record<CreateEventAction, HiddenReason>> = {};
  for (const action of ['create-meetup-event', 'create-date-event'] as const) {
    const decision = actions[action];
    const reason = decision === undefined ? undefined : hiddenBecause(decision);
    if (reason !== undefined) denials[action] = reason;
  }
  return denials;
}

/**
 * The availability a signed-out visitor gets.
 *
 * `open`, `share` and `visit` render as they are. Like, Wishlist and Rate are
 * `upgrade`: they carry no flag and no plan, so the only thing between a
 * visitor and them is an account, and choosing one goes to sign-in and back
 * (TASK-117n; before it, all six were hidden and the card's menu opened
 * empty). The card draws them with no mark (`upgradeLabel={null}`, owner,
 * TASK-144): the press already says it. Gift this joins them (PRD §12 q1301,
 * TASK-191): `gift_this` is on for everyone in production (q1300), so the
 * entry a visitor would see signed in is offered the same way, unmarked, and
 * leads to sign-in. Create Meetup Event and Set Up a Date join them too (owner,
 * 2026-10-26, PRD §12 q1254, TASK-200: "everyone sees Create Event on every
 * product card", superseding q1290's signed-out hidden): unmarked, and a press
 * goes to sign-in and comes back to that product's create flow
 * (`/products/:id?create=`), where `can()` answers for the person — a refusal
 * then is drawn disabled with its reason (`cardCreateEventDenials`), not
 * hidden. This is not a duplicate of the `can()` pipeline — an anonymous caller
 * resolves every gated key to denied there too — it is what the page uses when
 * there is no session to ask about, so a logged-out home feed makes no request
 * at all before it can render.
 *
 * `open`, `share` and `visit` stay: a directory a visitor cannot share is not a
 * directory, and those three are the reason `/` is public in `lib/routes.ts`.
 */
export const SIGNED_OUT_AVAILABILITY: ProductCardAvailability = {
  like: 'upgrade',
  wishlist: 'upgrade',
  rate: 'upgrade',
  gift: 'upgrade',
  'create-meetup-event': 'upgrade',
  'create-date-event': 'upgrade',
};
