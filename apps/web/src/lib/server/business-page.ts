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
import type { BusinessAction, BusinessActionOutcome } from '@jeiger/contracts';

import {
  business,
  businessActions,
  declaredAttributeKeys,
  attributeKeysById,
  openStateLabel,
  schedule,
  BUSINESS_ACTION_FEATURE_KEYS,
  type ApiBusiness,
  type ApiSchedule,
} from '@/lib/server/business';
import { cachedPublicFlags } from '@/lib/server/cached';
import { gateAll } from '@/lib/server/can';
import { reviewSummary, type ApiReviewSummary } from '@/lib/server/content';
import { hasSessionCookie } from '@/lib/server/session';
import { categoryLabels } from '@/lib/server/taxonomy';

export interface BusinessPageData {
  readonly business: ApiBusiness;
  readonly schedule: ApiSchedule | null;
  readonly summary: ApiReviewSummary;
  readonly categoryNames: readonly string[];
  readonly actions: Readonly<Record<BusinessAction, BusinessActionOutcome>>;
  /** "Closes 23:00", in the listing's own timezone. */
  readonly openLabel: string | undefined;
  readonly signedIn: boolean;
  readonly locale: string;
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

  const [locale, signedIn, hours, summary, labels, keysById, flags] = await Promise.all([
    getLocale(),
    hasSessionCookie(),
    schedule(listing.id),
    reviewSummary('business', listing.id),
    categoryLabels('business'),
    attributeKeysById(),
    cachedPublicFlags(),
  ]);

  /*
   * The two event keys, resolved in one round trip.
   *
   * Only asked when there is somebody to ask about: an anonymous caller
   * resolves every gated key to denied, so the request would spend a round trip
   * to learn what the absence of a cookie already says.
   */
  const features = signedIn ? await gateAll(BUSINESS_ACTION_FEATURE_KEYS) : {};

  return {
    business: listing,
    schedule: hours,
    summary,
    categoryNames: listing.categoryIds
      .map((id) => labels.get(id))
      .filter((name): name is string => name !== undefined),
    actions: businessActions({
      listing,
      attributeKeys: declaredAttributeKeys(listing, keysById),
      flags,
      features,
      signedIn,
    }),
    openLabel: openStateLabel(listing.openState, listing.timezone, locale),
    signedIn,
    locale,
  };
});
