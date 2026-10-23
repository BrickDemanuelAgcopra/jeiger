/**
 * A search result, as the list renders it (`BIZ-6`, feature map §5, §9).
 *
 * `SearchResultCard` is the wire shape and carries `imageIds` — "Media ids,
 * first is the card image. **Resolved to URLs by the caller.**" This module is
 * that resolution's destination and the mapping onto `BusinessSummary`, which
 * is what `@jeiger/ui`'s `BusinessCard` renders.
 *
 * Pure, and in `lib/` rather than `lib/server/`, because both halves need it:
 * the first page is mapped during the server render and every later page is
 * mapped in the browser as it scrolls in.
 *
 * ## One card component for five entity types
 *
 * `SearchResultCardSchema` is deliberately one shape with four optional blocks
 * rather than a discriminated union — "a business, a product, a group and an
 * event all carry a name, categories, media, a rating and a distance". The
 * mapping below keeps that: every type becomes a `BusinessSummary`, and the
 * type-specific half becomes the category line. A page that switched on the
 * type to render four nearly identical cards would be four things to keep in
 * step.
 */

import {
  adCardPromotionOf,
  businessBadgeWords,
  handoffUnitOf,
  withAdUnit,
  withTrafficSource,
  type SearchEntityType,
  type SearchResultCard,
  type TrafficSource,
} from '@jeiger/contracts';
import type { BusinessOpenState, BusinessSummary } from '@jeiger/ui';

/** A result with its card image resolved. */
export interface SearchResultView extends SearchResultCard {
  /** Absent when the result has no media, or its media is not renderable. */
  readonly imageUrl?: string;
  /**
   * The image's whole variant ladder.
   *
   * Carried beside the URL rather than instead of it, because this shape
   * crosses to the browser as a prop: the scroller appends pages of it, and a
   * `ResolvedImage` would drag `lib/server/media`'s type into a client bundle
   * for two strings.
   */
  readonly imageSrcSet?: string;
}

export interface ResultCardOptions {
  /** Formats the distance. Units are a locale decision the caller owns. */
  readonly formatDistance: (km: number) => string;
  /** Already-formatted "Closes 23:00" / "Opens 17:00", or `undefined`. */
  readonly openLabel?: (result: SearchResultView) => string | undefined;
  /** Translated word for the entity type, used when a result has no categories. */
  readonly typeLabel: (type: SearchEntityType) => string;
  /** q996 · "With Corner Café" for a co-branded creative's partner. */
  readonly coBrandLabel?: (partner: string) => string;
}

/**
 * `SearchResultCard` → `BusinessSummary`.
 *
 * The category line is assembled here because it differs per type and a card
 * cannot know: a business shows its categories, a product shows its business's
 * name, an event shows its start, a group shows its member count. That is
 * presentation of the four optional blocks, and it is the one place in this app
 * that reads them.
 */
export function toBusinessSummary(
  result: SearchResultView,
  options: ResultCardOptions,
): BusinessSummary {
  const offerings = result.business?.popularOfferings ?? [];

  return {
    id: result.id,
    name: result.name,
    category: categoryLine(result, options),
    ...(result.imageUrl === undefined ? {} : { imageUrl: result.imageUrl }),
    ...(result.imageSrcSet === undefined ? {} : { imageSrcSet: result.imageSrcSet }),
    ...(result.distanceKm === null ? {} : { distance: options.formatDistance(result.distanceKm) }),
    // `null` is "not enough reviews to show an aggregate", which `RatingStars`
    // renders as a state of its own. Passing `undefined` instead would hide the
    // review count too, and the count is the honest number.
    rating: result.rating,
    reviewCount: result.reviewCount,
    ...(result.business?.venueCapable === true ? { venueCapable: true } : {}),
    ...(result.business?.venueCapacity === null || result.business?.venueCapacity === undefined
      ? {}
      : { capacity: result.business.venueCapacity }),
    ...(result.business?.priceLevel === null || result.business?.priceLevel === undefined
      ? {}
      : { priceLevel: result.business.priceLevel }),
    ...(openState(result, options) === undefined ? {} : { openState: openState(result, options)! }),
    ...(result.sponsored ? { sponsored: true } : {}),
    ...(cardBadges(result).length === 0 ? {} : { badges: cardBadges(result) }),
    // `BIZ-6`'s "AI snippet". P84b replaced the *contents* of this field with
    // the listing's generated summary wherever there is one (PRD §12 q589), so
    // what arrives is either one summary or the matched fragments — and the
    // ellipsis joins the fragments, which are not contiguous text. A single
    // element joins to itself, so the summary comes through whole.
    ...(result.snippet.length === 0
      ? result.description === null
        ? {}
        : { snippet: result.description }
      : { snippet: result.snippet.join(' … ') }),
    // §9's "popular offerings" — empty for every listing with no digest, and
    // the `business` block is absent for the four non-business types.
    ...(offerings.length === 0 ? {} : { popularOfferings: offerings }),
    ...promotionOf(result, options),
  };
}

/**
 * TASK-106o · q1101: `certified` reads as each program's own label, as it does
 * in the listing header. The API puts `certified` in `badges` exactly when
 * `certifiedPrograms` names a program; a card without the programs keeps the
 * word. Labels are de-duplicated — two programs may share one, and the card
 * keys its badges by text. The expansion is contracts' `businessBadgeWords`,
 * the phone's rule too (TASK-106h).
 */
function cardBadges(result: SearchResultView): string[] {
  const words = businessBadgeWords(result.badges, result.business?.certifiedPrograms ?? []);
  return [...new Set(words.map((word) => (word.kind === 'program' ? word.label : word.badge)))];
}

/** q996 · an enterprise unit's creative, drawn in place of the snippet. */
function promotionOf(
  result: SearchResultView,
  options: ResultCardOptions,
): Pick<BusinessSummary, 'promotion'> {
  const promotion = adCardPromotionOf(result.ad?.creative);
  if (promotion === undefined) return {};
  const coBrand =
    promotion.partner === null || options.coBrandLabel === undefined
      ? undefined
      : options.coBrandLabel(promotion.partner);
  return {
    promotion: {
      headline: promotion.headline,
      body: promotion.body,
      ...(coBrand === undefined ? {} : { coBrandLabel: coBrand }),
      ...(coBrand === undefined || promotion.partnerLogo === null
        ? {}
        : { coBrandLogoUrl: promotion.partnerLogo.url }),
    },
  };
}

function openState(
  result: SearchResultView,
  options: ResultCardOptions,
): BusinessOpenState | undefined {
  const state = result.business?.openState;
  if (state === null || state === undefined) return undefined;

  const label = options.openLabel?.(result);
  return { state: state.state, ...(label === undefined ? {} : { label }) };
}

function categoryLine(result: SearchResultView, options: ResultCardOptions): string {
  const parts: string[] = [];

  if (result.categories.length > 0) {
    parts.push(result.categories.map((category) => category.label).join(' · '));
  } else {
    parts.push(options.typeLabel(result.entityType));
  }

  // A product's "category" is the shop it belongs to — that is the thing a
  // reader scanning a mixed result list needs to see first.
  if (result.product !== undefined) parts.push(result.product.businessName);
  if (result.group !== undefined) parts.push(`${result.group.memberCount} members`);

  return parts.filter((part) => part.length > 0).join(' · ');
}

/**
 * Where a result's own page is. Typed loosely: several of these arrive with P42–P52.
 *
 * A listing link says where it was followed from (P89 · `ANA-1`, §34 "traffic
 * source"): a sponsored slot is `ad`, the map passes `map`, everything else in
 * search is `search`. An organization's sponsored result also carries its
 * unit's id (`?jeiger_unit=`, q987), for the listing's Website link to hand on.
 */
export function resultHref(
  result: Pick<SearchResultCard, 'entityType' | 'id' | 'slug' | 'sponsored' | 'ad'>,
  via?: TrafficSource,
): string {
  const source = via ?? (result.sponsored ? 'ad' : 'search');
  const unit = handoffUnitOf(result.ad);
  switch (result.entityType) {
    case 'business':
      return withAdUnit(withTrafficSource(`/biz/${result.slug}`, source), unit);
    case 'product':
      // `HOME-8` (TASK-132): the product's own page, by id. A product's `slug`
      // is unique only within its shop, so `/biz/<slug>` named a listing that
      // does not exist — every product result was "Page not found" until then.
      return withAdUnit(
        withTrafficSource(`/products/${encodeURIComponent(result.id)}`, source),
        unit,
      );
    case 'group':
      return `/groups/${result.slug}`;
    case 'event':
      return `/events/${result.slug}`;
    case 'people':
      // A person's page is `/u/:userId`; no `/people` route has ever existed.
      return `/u/${encodeURIComponent(result.id)}`;
  }
}

/** Results that can be pinned on the map. The rest have no coordinates. */
export function mappable(results: readonly SearchResultView[]): readonly SearchResultView[] {
  return results.filter((result) => result.coordinates !== null);
}
