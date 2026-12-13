import 'server-only';

/**
 * Everything the four listing pages share (`BIZ-5`, `BIZ-6`, feature map §9).
 *
 * The overview, the products tab, the photos tab and the reviews tab all need
 * the same listing, the same schedule, the same aggregate and the same action
 * row. Loading that once, here, is what keeps the tabs from disagreeing about
 * whether a shop is open — and `React.cache` is what makes "once" true across a
 * layout and the page inside it, which are two separate renders of the same
 * request.
 */

import { cache } from 'react';
import { notFound } from 'next/navigation';
import { getLocale } from 'next-intl/server';
import {
  listingAttributeSections,
  resolveCustomCta,
  type BusinessAction,
  type BusinessActionOutcome,
  type ListingAttributeSections,
  type PortfolioAlbum,
} from '@jeiger/contracts';

import {
  business,
  businessActionContext,
  businessActions,
  attributeCatalogue,
  attributeKeysOf,
  declaredAttributeKeys,
  openStateLabel,
  schedule,
  BUSINESS_ACTION_FEATURE_KEYS,
  type ApiBusiness,
  type ApiSchedule,
} from '@/lib/server/business';
import { cachedPublicFlags } from '@/lib/server/cached';
import { myFlagsOf } from '@/lib/server/flags';
import { gateAll } from '@/lib/server/can';
import { publishedPortfolio, publishedPosts } from '@/lib/server/business-page-content';
import { cachedImage, drawableUnasked, type ResolvedImage } from '@/lib/server/media';
import { reviewSummary, type ApiReviewSummary } from '@/lib/server/content';
import { orderingOptions, publicMenus } from '@/lib/server/restaurant';
import { hasSessionCookie } from '@/lib/server/session';
import { categoryLabels } from '@/lib/server/taxonomy';

export interface BusinessPageData {
  readonly business: ApiBusiness;
  /** TASK-291 · the listing's answered attributes, grouped and worded for display. */
  readonly attributeSections: ListingAttributeSections;
  readonly schedule: ApiSchedule | null;
  readonly summary: ApiReviewSummary;
  readonly categoryNames: readonly string[];
  readonly actions: Readonly<Record<BusinessAction, BusinessActionOutcome>>;
  /** "Closes 23:00", in the listing's own timezone. */
  readonly openLabel: string | undefined;
  readonly signedIn: boolean;
  readonly locale: string;
  /**
   * §25's logo upgrade, resolved. Absent when the owner's plan does not carry
   * `branding` — the API sends no `logoMediaId` at all in that case, so there
   * is nothing here to decide.
   */
  readonly logo: ResolvedImage | undefined;
  /**
   * §25's custom call to action, resolved through the **same**
   * `resolveBusinessActions` the rest of the row uses.
   *
   * `null` when there is none, when `branding` is off, when the action is not
   * promotable, or when this listing cannot offer it — one function answers all
   * four, so a page and a phone cannot disagree about whether a button shows.
   */
  readonly customCta: { readonly action: BusinessAction; readonly label: string } | null;
  /** How many live posts there are, so the tab strip knows whether to offer one. */
  readonly postCount: number;
  /** The published albums, which the tab strip and the tab itself both need. */
  readonly portfolio: readonly PortfolioAlbum[];
  /**
   * Whether this reader has Q&A at all (`business_qa`), so the tab strip knows
   * whether to offer the tab — `postCount`/`portfolio`'s rule applied to a
   * flag rather than to a count.
   *
   * Read **per caller** when there is a session, because the flag may be a
   * `beta` or a country rollout and the anonymous answer would then hide the
   * tab from exactly the people it was turned on for. A signed-out reader gets
   * `cachedPublicFlags()`, which resolves a country-targeted flag off — the
   * stated limitation of an anonymous, cross-request cache that cannot read
   * `headers()`.
   *
   * The flag off is also a 503 on every Q&A read, so a stale `true` here costs
   * a tab that says "there is no Q&A section", never a broken page.
   */
  readonly qaEnabled: boolean;
  /**
   * P98c · `RST-3`: whether the listing has a Menu tab — a published menu, or
   * an ordering link to open (the Order button lands on that tab).
   */
  readonly hasMenu: boolean;
}

/**
 * Load a listing and everything the tabs need, or 404.
 *
 * `React.cache` scopes the result to one request, so the layout and the page
 * share a single set of round trips rather than doubling them. Not a module
 * singleton: that would share one listing across *users* on a server handling
 * more than one request at a time — the same bug `lib/server/can.ts` avoids for
 * the entitlement client, and for the same reason.
 */
export const loadBusinessPage = cache(async (slug: string): Promise<BusinessPageData> => {
  /*
   * `notFound()` renders the not-found page, and under `cacheComponents` it
   * cannot change the **status**: the response is committed before this runs.
   * The page's `generateMetadata` records the measurements and the three
   * alternatives that were tried; what protects the index is `noindex` in the
   * head rather than the status line. PRD §12.
   */
  const listing = await business(slug);
  if (listing === null) notFound();

  const [locale, signedIn, hours, summary, labels, catalogue, flags, menus, ordering] =
    await Promise.all([
      getLocale(),
      hasSessionCookie(),
      schedule(listing.id),
      reviewSummary('business', listing.id),
      categoryLabels('business'),
      attributeCatalogue(),
      cachedPublicFlags(),
      // P98c: both public, both empty for a listing that is not a restaurant.
      publicMenus(listing.id),
      orderingOptions(listing.id),
    ]);

  /*
   * The two event keys, resolved in one round trip.
   *
   * Only asked when there is somebody to ask about: an anonymous caller
   * resolves every gated key to denied, so the request would spend a round trip
   * to learn what the absence of a cookie already says.
   */
  const [features, qaFlags] = await Promise.all([
    signedIn ? gateAll(BUSINESS_ACTION_FEATURE_KEYS) : Promise.resolve({}),
    signedIn ? myFlagsOf(['business_qa']) : Promise.resolve({ business_qa: false }),
  ]);

  const keysById = attributeKeysOf(catalogue);

  const actionContext = {
    listing,
    attributeKeys: declaredAttributeKeys(listing, keysById),
    flags,
    features,
    signedIn,
    orderable: ordering.length > 0,
  };

  /*
   * §25 row 1's three upgrades, resolved once for the layout and every tab.
   *
   * The logo is only fetched when there is one — `logoMediaId` is absent unless
   * the owner holds `branding`, so a page with no upgrade costs no round trip.
   * The portfolio is read here rather than in its own tab because the tab strip
   * has to know whether to offer the tab at all, and `React.cache` makes "once"
   * true across the layout and the page inside it.
   */
  const [logo, posts, portfolio] = await Promise.all([
    // §25's logo sits in the header with no room for a cover's controls (q633).
    listing.logoMediaId === null
      ? undefined
      : cachedImage(listing.logoMediaId).then(drawableUnasked),
    publishedPosts(slug, { limit: 1 }),
    publishedPortfolio(slug),
  ]);

  return {
    logo,
    customCta: resolveCustomCta(
      listing.cta,
      listing.upgrades,
      businessActionContext(actionContext),
    ),
    postCount: posts?.total ?? 0,
    portfolio,
    qaEnabled: signedIn ? qaFlags.business_qa : flags['business_qa'] === true,
    hasMenu: menus.length > 0 || ordering.length > 0,
    business: listing,
    // TASK-291 · "Amenities and more" and "Services offered", by the rule the
    // phone applies too.
    attributeSections: listingAttributeSections(listing.attributes, catalogue),
    schedule: hours,
    summary,
    categoryNames: listing.categoryIds
      .map((id) => labels.get(id))
      .filter((name): name is string => name !== undefined),
    actions: businessActions(actionContext),
    openLabel: openStateLabel(listing.openState, listing.timezone, locale),
    signedIn,
    locale,
  };
});
