/**
 * The listing's shell: the header, the `BIZ-5` action row and the tabs.
 *
 * A layout rather than four copies, so the header is rendered once and a tab
 * change does not re-fetch the listing. `loadBusinessPage` is `React.cache`d,
 * so this and the page inside it share one set of round trips.
 *
 * ## Tabs are links, and the tab strip is a `<nav>`
 *
 * Feature map §9 describes a page with sections, and four real URLs is what
 * makes each one shareable — "the photos of this place" is a link somebody
 * sends. `aria-current="page"` marks the one you are on, which is what a screen
 * reader announces instead of a colour.
 *
 * The `<nav>` is deliberately **not** a `role="tablist"`: tabs that change the
 * URL are navigation, and giving them the ARIA tab pattern promises arrow-key
 * behaviour and a tabpanel relationship that a page navigation does not deliver.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { withTrafficSource } from '@jeiger/contracts';

import { AdHandoff } from '@/components/ads/ad-handoff';
import { CounterCode } from '@/components/ads/counter-code';
import { AnalyticsViewBeacon } from '@/components/analytics/analytics-beacon';
import { BusinessActions } from '@/components/business/business-actions';
import { BusinessHeader } from '@/components/business/business-header';
import { collectionsHolding, myCollections } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { directionsHref } from '@/lib/server/business';
import { loadBusinessPage } from '@/lib/server/business-page';
import { gallery } from '@/lib/server/business';
import { drawableUnasked, toResolvedImage } from '@/lib/server/media';
import { publicSiteUrl } from '@/lib/server/site';
import { BusinessTabs } from '@/components/business/business-tabs';

export default async function BusinessLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;

  const [data, t, csrf] = await Promise.all([
    loadBusinessPage(slug),
    getTranslations('business'),
    csrfToken(),
  ]);

  const { business } = data;

  // The cover is the gallery's first photo in the owner's own arrangement —
  // `order=position` is "the owner's arrangement and what a slideshow follows".
  // The gallery already carries its variants, so there is nothing more to ask.
  const cover = await gallery('business', business.id, { order: 'position', limit: 1 });
  // A covered photograph is not a banner: there is nowhere on it to put a
  // "View anyway" and three controls, and drawing it unasked is the thing the
  // Private Detector exists to prevent. The listing renders no banner (q633).
  const coverImage = drawableUnasked(
    cover[0] === undefined ? undefined : toResolvedImage(cover[0]),
  );

  /*
   * Where Save puts things: `COL-1`'s "Want to go", created at registration.
   * A signed-out visitor has none, and the Save action already resolves to
   * `signin` for them — so nothing is fetched.
   */
  const collections = data.signedIn ? await myCollections() : [];
  const wantToGo = collections.find((collection) => collection.kind === 'want_to_go');
  const saved = data.signedIn
    ? (await collectionsHolding('business', business.id)).length > 0
    : false;

  const listingPath = `/biz/${business.slug}`;

  return (
    <div className="flex flex-col gap-6">
      {/*
        P89 · `ANA-1`: one page view per visit to the listing, whichever tab
        it starts on, with the traffic source the link said (`?via=`).
      */}
      <AnalyticsViewBeacon type="business.page_view" entityId={business.id} />
      {/* q987 · a sponsored click's unit id, handed on by the Website links. */}
      <AdHandoff businessId={business.id} />
      <BusinessHeader
        business={business}
        rating={data.summary.aggregate.rating}
        reviewCount={data.summary.aggregate.reviewCount}
        categoryNames={data.categoryNames}
        openLabel={data.openLabel}
        {...(coverImage === undefined ? {} : { cover: coverImage })}
        {...(data.logo === undefined ? {} : { logo: data.logo })}
      />

      <BusinessActions
        csrf={csrf}
        businessId={business.id}
        businessSlug={business.slug}
        businessName={business.name}
        outcomes={data.actions}
        {...(business.phone === null ? {} : { callHref: `tel:${business.phone}` })}
        {...(directionsHref(business) === undefined
          ? {}
          : { directionsHref: directionsHref(business) })}
        {...(business.website === null ? {} : { websiteHref: business.website })}
        shareUrl={`${publicSiteUrl()}${withTrafficSource(listingPath, 'share')}`}
        returnTo={listingPath}
        {...(wantToGo === undefined ? {} : { saveCollectionId: wantToGo.id })}
        saved={saved}
        {...(data.customCta === null ? {} : { customCta: data.customCta })}
      />

      {/* q987 · TASK-101p: a sponsored visit's code to show at the till; nothing otherwise. */}
      <CounterCode businessId={business.id} csrf={csrf} />

      <BusinessTabs
        basePath={listingPath}
        labels={{
          overview: t('tabs.overview'),
          menu: t('tabs.menu'),
          products: t('tabs.products'),
          photos: t('tabs.photos'),
          reviews: t('tabs.reviews'),
          posts: t('tabs.posts'),
          portfolio: t('tabs.portfolio'),
          qa: t('tabs.qa'),
        }}
        navLabel={t('tabs.label')}
        hasPosts={data.postCount > 0}
        hasPortfolio={data.portfolio.length > 0}
        hasQa={data.qaEnabled}
        hasMenu={data.hasMenu}
      />

      {children}

      <p className="text-xs text-foreground-subtle">
        {/* `BIZ-7`. On every tab, because a reader notices a wrong detail
            wherever they happen to be looking. */}
        <Link href={`${listingPath}/report`} className="underline underline-offset-4">
          {t('suggestAnEdit')}
        </Link>
      </p>

      {/*
        TASK-252 (q1480): the owner's way in from their own listing. Only while
        it carries no `claimed` badge — the API derives that badge from
        `claimedAt`, so a claimed listing never offers a second claim.
      */}
      {business.badges.includes('claimed') ? null : (
        <p className="text-xs text-foreground-subtle" data-slot="listing-claim">
          {t('claimLead')}{' '}
          <Link
            href={`/biz/claim?businessId=${encodeURIComponent(business.id)}`}
            className="underline underline-offset-4"
          >
            {t('claimLink')}
          </Link>
        </p>
      )}
    </div>
  );
}
