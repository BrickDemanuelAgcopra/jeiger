/**
 * The masonry home feed and the card actions (`HOME-1`…`HOME-4`, `HOME-7`).
 *
 * One request gets a whole home screen: the cards, the column ladder an
 * administrator configured, this caller's action availability and any CMS
 * bands. `MasonryPageSchema`'s own header explains why they travel together,
 * and `apps/web`'s `lib/server/feed.ts` makes the same call.
 *
 * ## A 403 here is not an error
 *
 * `masonry_home_v2` ships **off**, like every flag, and `GET /feed/masonry`
 * answers `403 { reason: 'flag' }` when it is. So this resolves to
 * {@link FEED_DISABLED} and the screen renders its pre-masonry content — an
 * error state because a rollout flag has not been turned on yet would be the
 * worst reading of `FLAG-1`.
 *
 * Every other failure resolves the same way, for the reason the web app gives:
 * a home screen that cannot reach the feed service should still be a home
 * screen.
 */

import {
  adCardPromotionOf,
  trackingPhoneHref,
  EventDraftSchema,
  EventDraftWriteSchema,
  MasonryPageSchema,
  PRODUCT_VIEWER_STATE_MAX_IDS,
  ProductActionSchema,
  ProductActionResultSchema,
  ProductLikeResultSchema,
  ProductRatingResultSchema,
  ProductRatingWriteSchema,
  ProductViewerStatePageSchema,
  ProductWishlistResultSchema,
  dateInviteeMatches,
  gateOutcome,
  hiddenBecause,
  type Decision,
  type EventDraft,
  type EventDraftWrite,
  type FeedProduct,
  type GateOutcome,
  type MasonryCard,
  type MasonryPage,
  type ProductAction,
  type ProductLikeResult,
  type ProductRatingResult,
  type ProductViewerStatePage,
  type ProductWishlistResult,
  type ProductCardAction,
} from '@jeiger/contracts';

import { AD_COPY } from '@/lib/cms-copy';

import { clientPlatform } from '../platform';
import { ApiError, api, query } from './client';
import { isRefused, matches } from './dating';
import { publicProfile } from './profile';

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
  try {
    return await api(
      {
        path: `/feed/masonry${query({
          cursor: request.cursor,
          limit: request.limit,
          categoryId: request.categoryId,
        })}`,
        // The sponsored cards the feed interleaves are targeted by platform (q505).
        platform: clientPlatform(),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      },
      MasonryPageSchema,
    );
  } catch (error) {
    // The flag case is named explicitly so the reason is visible in review;
    // every other failure resolves the same way on purpose.
    if (error instanceof ApiError && error.denyReason === 'flag') return FEED_DISABLED;
    return FEED_DISABLED;
  }
}

/**
 * Record a card action — `HOME-3`.
 *
 * `POST /products/:id/actions` performs the effect as well as the count: a
 * `wishlist` creates the collection entry and a `rate` creates the review, so
 * the screen does not make three calls and cannot get half of it done.
 */
export async function recordProductAction(productId: string, action: ProductAction): Promise<void> {
  // Validated before it is sent: the `rate`/`rating` pairing is a refinement
  // the shared schema enforces in both directions, and a `like` carrying a
  // number is a client that has confused two actions.
  const body = ProductActionSchema.parse(action);
  // The reply is `ProductActionResponse`, not the product's stats: parsing it
  // as `ProductStatsSchema` failed every successful write with "The server
  // sent something this version of the app cannot read." (TASK-180).
  await api(
    { method: 'POST', path: `/products/${productId}/actions`, body },
    ProductActionResultSchema,
  );
}

/**
 * `HOME-4`: a card's Create Event opens a pre-filled draft.
 *
 * The draft is created server-side rather than assembled on the phone, because
 * PDD §7 step 5 decides what carries over — the venue, the theme, the estimated
 * cost — and a client that guessed would produce a different draft from the web
 * app's for the same product.
 */
export async function createEventDraft(input: EventDraftWrite): Promise<EventDraft> {
  // The write shape is `.strict()`, so a field this app invented is refused
  // here rather than by the API — which is the difference between a compile
  // error and a 400 nobody sees.
  const body = EventDraftWriteSchema.parse(input);
  return api({ method: 'POST', path: '/events/drafts', body }, EventDraftSchema);
}

/**
 * TASK-101o · the card a drawn product came from, by the object the feed drew
 * (`products[i]` is `cards[i]`'s), falling back to the first card with its id
 * for a product held from an earlier render. The same product can be on the
 * feed twice — a sponsored copy on each page, or organic and sponsored — and
 * finding by id alone reported another copy's impression, or none at all.
 */
export function cardForProduct(
  cards: readonly MasonryCard[],
  products: readonly FeedProduct[],
  product: FeedProduct,
): MasonryCard | undefined {
  const index = products.indexOf(product);
  return index >= 0 ? cards[index] : cards.find((entry) => entry.productId === product.id);
}

/**
 * `MasonryCard` → the presentational `FeedProduct` the design system renders.
 *
 * Two shapes for one product, and neither is wrong: the card the API sends
 * carries the ids an action posts to, and `packages/ui-native`'s `ProductCard`
 * takes only what it draws. The conversion is here rather than in the component
 * because picking an image *rung* is a decision about this device's screen, not
 * about the card.
 */
export function toFeedProduct(card: MasonryCard, columnWidth: number): FeedProduct {
  const imageUrl = pickVariant(card, columnWidth);
  // q996 · an enterprise unit's creative, under the product it promotes.
  const promotion = adCardPromotionOf(card.ad?.creative);

  return {
    id: card.productId,
    name: card.name,
    business: card.businessName,
    // `null` means no price is set. The card renders `0` as "—" rather than as
    // free; inventing a price here would be worse than either.
    priceMinor: card.priceMinor ?? 0,
    currency: card.currency,
    aspect: card.image.aspect,
    featured: card.featured,
    /*
     * TASK-094h: the web's q840, on the phone too. `ProductCard` labels a card
     * "Sponsored" from this field, and the conversion never copied it — so no
     * sponsored masonry card on the phone had ever been labelled.
     */
    ...(card.sponsored ? { sponsored: true } : {}),
    ...(imageUrl === undefined ? {} : { imageUrl }),
    ...(promotion === undefined
      ? {}
      : {
          promotion: {
            headline: promotion.headline,
            body: promotion.body,
            ...(promotion.partner === null
              ? {}
              : { coBrandLabel: AD_COPY.coBrand(promotion.partner) }),
            // q998 · the partner's logo, beside its name.
            ...(promotion.partner === null || promotion.partnerLogo === null
              ? {}
              : { coBrandLogoUrl: promotion.partnerLogo.url }),
          },
        }),
    // q987 · the campaign's call-tracking number, drawn as a call button.
    ...(card.ad?.trackingPhone === undefined
      ? {}
      : { callHref: trackingPhoneHref(card.ad.trackingPhone) }),
    // TASK-251b · a venue's card adds Host a Party / Get a Friendly Game Going.
    ...(card.venueKind === undefined ? {} : { venueKind: card.venueKind }),
  };
}

/**
 * The narrowest variant at least as wide as the column.
 *
 * `variants` is ascending by width and the ladder clamps rather than upscales,
 * so the last entry is the widest that exists. Choosing by *rendered* width
 * rather than always taking the largest is the difference between a feed that
 * scrolls on a mid-range phone and one that does not — a masonry screenful is
 * a dozen images at once.
 */
export function pickVariant(card: MasonryCard, columnWidth: number): string | undefined {
  const wide = card.image.variants.find((variant) => variant.width >= columnWidth);
  return (wide ?? card.image.variants.at(-1))?.url;
}

/** `MasonryPage.actions` → the outcome map a card takes. */
export function cardAvailability(
  actions: Partial<Record<ProductCardAction, Decision>>,
): Partial<Record<ProductCardAction, GateOutcome>> {
  const availability: Partial<Record<ProductCardAction, GateOutcome>> = {};
  for (const [action, decision] of Object.entries(actions) as [ProductCardAction, Decision][]) {
    availability[action] = gateOutcome(decision);
  }
  return availability;
}

/** The two children of Create Event. */
export type CreateEventAction = Extract<
  ProductCardAction,
  'create-meetup-event' | 'create-date-event'
>;

/**
 * The sentence a Create Event child refused outright is drawn with (TASK-200,
 * PRD §12 q1254). The web's `feed.createUnavailable.*` in English: this app has
 * no message catalogue yet, like every other string on its screens.
 */
const CREATE_UNAVAILABLE = {
  flag: 'Not available yet',
  geo: 'Not available where you are yet',
  role: 'Your account can’t create events',
} as const;

/**
 * Why each Create Event child `can()` refused outright is refused, as the
 * sentence the sheet and the product screen draw it disabled with.
 *
 * The owner's rule (2026-10-26, q1254): everyone sees Create Event and both its
 * children. `plan` and `quota` are already drawn (padlocked, TASK-127);
 * `flag`, `geo`, `mode` and `role` used to hide the child and now disable it
 * with a reason. `can()` still decides whether a create happens.
 */
export function cardCreateEventReasons(
  actions: Partial<Record<ProductCardAction, Decision>>,
): Partial<Record<CreateEventAction, string>> {
  const reasons: Partial<Record<CreateEventAction, string>> = {};
  for (const action of ['create-meetup-event', 'create-date-event'] as const) {
    const decision = actions[action];
    const reason = decision === undefined ? undefined : hiddenBecause(decision);
    if (reason === undefined) continue;
    reasons[action] =
      reason === 'mode'
        ? action === 'create-date-event'
          ? 'Turn on Date Mode to set up a date'
          : 'Not available in your current mode'
        : CREATE_UNAVAILABLE[reason];
  }
  return reasons;
}

/**
 * What a signed-out visitor gets.
 *
 * Not a duplicate of the `can()` pipeline — an anonymous caller resolves every
 * gated key to denied there too. This is what the screen uses when there is no
 * session to ask about, so a logged-out feed makes no entitlement call before
 * it can render. `open`, `share` and `visit` stay: a directory a visitor cannot
 * share is not a directory.
 *
 * Create Event's two children are `upgrade` (owner, 2026-10-26, PRD §12 q1254,
 * TASK-200: everyone sees Create Event), as on the web, where a press goes to
 * sign-in. The phone has no signed-out feed today — `(tabs)/_layout.tsx`
 * redirects a visitor to sign-in before the feed renders — so this is the
 * answer for the day it does.
 */
export const SIGNED_OUT_AVAILABILITY: Partial<Record<ProductCardAction, GateOutcome>> = {
  like: 'hide',
  wishlist: 'hide',
  rate: 'hide',
  gift: 'hide',
  'create-meetup-event': 'upgrade',
  'create-date-event': 'upgrade',
};

/** One match a card's Date Event can name as the invitee (PRD §12 q450). */
export interface DateInvitee {
  readonly matchId: string;
  /** `null` when the person has no display name. */
  readonly name: string | null;
}

/**
 * The viewer's active matches, named — the web's `dateInvitees` twin. A refused
 * read (Date Mode off) or a missing one is an empty list, and the card then
 * opens the draft as it always did. Only the first page: *Suggest a Date* on
 * the match itself reaches every match.
 */
export async function dateInvitees(): Promise<readonly DateInvitee[]> {
  const page = await matches();
  if (page === null || isRefused(page)) return [];
  const named = await Promise.all(
    dateInviteeMatches(page.items).map(async (match): Promise<DateInvitee | null> => {
      // A profile the viewer can no longer read (blocked, deleted) is left out.
      const view = await publicProfile(match.otherUserId).catch(() => null);
      return view === null ? null : { matchId: match.id, name: view.displayName ?? null };
    }),
  );
  return named.filter((invitee): invitee is DateInvitee => invitee !== null);
}

/*
 * ---------------------------------------------------------------------------
 * Like, Wishlist and Rate as the viewer's own state (TASK-182 · PRD §12 q1292)
 * ---------------------------------------------------------------------------
 */

/** `PUT|DELETE /products/:id/like` — idempotent; the answer is the state and the people count. */
export async function setProductLike(productId: string, on: boolean): Promise<ProductLikeResult> {
  return api(
    { method: on ? 'PUT' : 'DELETE', path: `/products/${productId}/like` },
    ProductLikeResultSchema,
  );
}

/** `PUT|DELETE /products/:id/wishlist` — the default Wishlist, idempotent. */
export async function setProductWishlist(
  productId: string,
  on: boolean,
  /** TASK-294: the combination wished for ("Navy / M"), when the product has variants. */
  variantId?: string,
): Promise<ProductWishlistResult> {
  const named = on && variantId !== undefined ? `?variantId=${encodeURIComponent(variantId)}` : '';
  return api(
    { method: on ? 'PUT' : 'DELETE', path: `/products/${productId}/wishlist${named}` },
    ProductWishlistResultSchema,
  );
}

/** `PUT /products/:id/rating` — the viewer's one rating; the API checks the scale. */
export async function rateProduct(productId: string, rating: number): Promise<ProductRatingResult> {
  const body = ProductRatingWriteSchema.parse({ rating });
  return api(
    { method: 'PUT', path: `/products/${productId}/rating`, body },
    ProductRatingResultSchema,
  );
}

/**
 * `GET /products/viewer-state?ids=…` — a feed page's like, Wishlist and rating
 * in one call. `null` when it cannot be read: the cards then draw as not liked
 * and the next press answers the truth, rather than the feed failing.
 */
export async function productViewerState(
  productIds: readonly string[],
): Promise<ProductViewerStatePage | null> {
  const ids = [...new Set(productIds)].slice(0, PRODUCT_VIEWER_STATE_MAX_IDS);
  if (ids.length === 0) return null;
  try {
    return await api(
      { path: `/products/viewer-state?ids=${encodeURIComponent(ids.join(','))}` },
      ProductViewerStatePageSchema,
    );
  } catch {
    return null;
  }
}
