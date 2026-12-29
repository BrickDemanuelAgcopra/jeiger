/**
 * `/biz/:slug` — the listing overview (`BIZ-5`, `BIZ-6`, feature map §7, §9).
 *
 * Server-rendered, with `generateMetadata` and a `LocalBusiness` JSON-LD block,
 * because this is the page a directory exists to have indexed. The header, the
 * action row and the tabs are the layout's; this is the overview tab's own
 * content: the description, the hours, the specialties and a preview of each
 * of the other three tabs.
 *
 * ## Open/closed in the HTML, not after hydration
 *
 * P29's acceptance criterion is "business page SSR with correct open/closed".
 * `openState` is resolved by the API against the hours, the special dates, the
 * adopted holiday template and the approved closures, and rendered by the
 * layout's header — so the state is in the first byte, correct for a crawler
 * and for somebody with scripting off.
 */

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { Route } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { fairPricesShown } from '@jeiger/contracts';

import { AdSlot } from '@/components/ads/ad-slot';
import { BusinessAiDigest } from '@/components/business/ai-digest';
import { BusinessAttributeSections } from '@/components/business/attribute-sections';
import { FairPrice } from '@/components/business/fair-price';
import { BusinessJsonLd } from '@/components/business/json-ld';
import { HoursTable } from '@/components/business/hours-table';
import { LicenceDetails } from '@/components/business/licence-details';
import { MeetTheOwner } from '@/components/business/meet-the-owner';
import { listingOrganization } from '@/lib/server/organization-page';
import { vouchersOnSale } from '@/lib/server/vouchers';
import { businessVouchersHref } from '@/lib/voucher-view';
import { BusinessSlideshow } from '@/components/business/slideshow';
import {
  business,
  fairPriceEstimates,
  gallery,
  products,
  publicLicence,
} from '@/lib/server/business';
import { loadBusinessPage } from '@/lib/server/business-page';
import {
  cachedImage,
  cachedImages,
  cachedVideos,
  drawableUnasked,
  toResolvedImage,
} from '@/lib/server/media';
import { absoluteUrl } from '@/lib/server/site';
import { businessQuotePath } from '@/lib/services-view';
import { glassPanel } from '@/lib/glass';

/**
 * `generateMetadata` reads the listing again, and that is free.
 *
 * `business()` goes through `apiFetch`, which is not cached — but Next calls
 * `generateMetadata` and the page in the same render pass, and the *page* reads
 * through `loadBusinessPage`, which is `React.cache`d. The one extra call here
 * is the price of metadata that is correct rather than generic, and it is one
 * internal request on the cluster network.
 */
export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const listing = await business(slug);

  /*
   * A missing listing gets `noindex`, and that is what actually protects the
   * index.
   *
   * It does **not** get a 404 *status*. Under `cacheComponents` the response is
   * committed before the dynamic part runs, so a `notFound()` anywhere in this
   * route — the layout, the page, or here in `generateMetadata` — arrives after
   * the `200`. All three were tried and measured; so were
   * `dynamic = 'force-dynamic'`, which `cacheComponents` rejects outright, and
   * `connection()`, which changes nothing because the shell still commits.
   *
   * What ships is the not-found page in the body with `noindex` in the head —
   * twice, from here and from `app/not-found.tsx` — which is the thing that
   * keeps a crawler from holding on to a dead listing. PRD §12 carries the
   * status code itself.
   */
  if (listing === null) return { title: 'Not found', robots: { index: false, follow: false } };

  const path = `/biz/${listing.slug}`;
  const description =
    listing.description ??
    [listing.address?.city, listing.specialties.join(', ')]
      .filter((part): part is string => part !== undefined && part !== null && part.length > 0)
      .join(' · ');

  return {
    title: listing.name,
    ...(description.length === 0 ? {} : { description }),
    // Absolute, and from `NEXT_PUBLIC_SITE_URL` rather than the `Host` header —
    // see `lib/server/site.ts`.
    alternates: { canonical: absoluteUrl(path) },
    openGraph: {
      type: 'website',
      title: listing.name,
      ...(description.length === 0 ? {} : { description }),
      url: absoluteUrl(path),
    },
  };
}

export default async function BusinessOverviewPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;

  const [data, t, headerList, locale] = await Promise.all([
    loadBusinessPage(slug),
    getTranslations('business'),
    headers(),
    getLocale(),
  ]);

  const { business: listing } = data;
  const path = `/biz/${listing.slug}`;

  const country = listing.region;
  // TASK-325 · the owner's note is the Branded profile's: drawn while the plan holds.
  const owner = listing.upgrades.branding ? (listing.meetTheOwner ?? null) : null;
  const [photos, catalogue, slideshow, ownerPhoto, licence, brand, onSale, fairPrices] =
    await Promise.all([
      gallery('business', listing.id, { order: 'popular', limit: 6 }),
      products(listing.id, { limit: 4 }),
      /*
       * §25 row 1's photo slideshow (P82b). `slideshowMediaIds` is empty unless
       * the owner holds `branding` — the API decides that, on the owner's plan —
       * so a page with no upgrade costs no round trip here.
       */
      cachedImages(listing.slideshowMediaIds),
      owner?.photoMediaId == null ? Promise.resolve(undefined) : cachedImage(owner.photoMediaId),
      // TASK-327 · asked only for a listing that shows the badge.
      listing.badges.includes('verified_license')
        ? publicLicence(listing.id)
        : Promise.resolve(null),
      // TASK-336 · the brand this listing is one location of, when it has others.
      listingOrganization(listing.id),
      // TASK-338 · whether this listing sells deals or gift certificates; empty while vouchers are closed.
      vouchersOnSale(listing.id),
      /*
       * TASK-106o · §39's fair-price estimate: each program the listing is
       * certified in, for the country its rules resolve at — where the job is
       * done and the currency it is priced in (the API's `region`, never the
       * address). No region, no ranges; a program that is not open, or has none
       * for this country, drops out.
       */
      country === null
        ? Promise.resolve([])
        : Promise.all(
            listing.certifiedPrograms.map(async (program) =>
              fairPriceEstimates(program.programId, country),
            ),
          ).then(fairPricesShown),
    ]);

  // TASK-325 · the slideshow's one video: whichever of its ids is not a picture.
  // No such id — every slideshow before this — costs no round trip.
  const slideshowVideos = await cachedVideos(
    listing.slideshowMediaIds.filter((id) => !slideshow.has(id)),
  );

  // The same answer the action row's Request Quote has, so the two never disagree.
  const quotePath = businessQuotePath(listing.slug);
  const quoteHref =
    data.actions.request_quote === 'allow'
      ? quotePath
      : data.actions.request_quote === 'signin'
        ? `/login?next=${encodeURIComponent(quotePath)}`
        : undefined;

  const photoUrls = photos
    // §25's slideshow advances on its own, so a covered photograph would be
    // shown to somebody who never chose to look at it (q633).
    .map((photo) => drawableUnasked(toResolvedImage(photo))?.url)
    .filter((url): url is string => url !== undefined);

  return (
    <>
      <BusinessJsonLd
        business={listing}
        schedule={data.schedule}
        rating={data.summary.aggregate.rating}
        reviewCount={data.summary.aggregate.reviewCount}
        imageUrls={photoUrls}
        url={absoluteUrl(path)}
        nonce={headerList.get('x-nonce') ?? undefined}
      />

      <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-6">
          <BusinessSlideshow
            heading={t('slideshow')}
            mediaIds={listing.slideshowMediaIds}
            images={slideshow}
            videos={slideshowVideos}
            videoLabel={t('slideshowVideo', { name: listing.name })}
            galleryHref={`${path}/photos`}
          />

          {listing.description === null ? null : (
            <section
              aria-labelledby="about-heading"
              className={glassPanel('flex flex-col gap-2 p-5')}
            >
              <h2 id="about-heading" className="type-h3">
                {t('about')}
              </h2>
              {/* Plain text through React, so it is escaped. A listing's
                  description is not rich text on the wire and must not become
                  one here. */}
              <p className="whitespace-pre-line text-sm">{listing.description}</p>
            </section>
          )}

          {/*
            `AI-1`/P84b's digest — beside the listing's own words and never
            instead of them (feature map §33). `null` on every listing until an
            operator turns `ai_business_digest` on, and `null` again the moment
            they turn AI off, because the API resolves both to the same nothing.
          */}
          {listing.digest === null ? null : (
            <BusinessAiDigest digest={listing.digest} reviewsHref={`${path}/reviews`} />
          )}

          {listing.specialties.length === 0 ? null : (
            <section
              aria-labelledby="specialties-heading"
              className={glassPanel('flex flex-col gap-2 p-5')}
            >
              <h2 id="specialties-heading" className="type-h3">
                {t('specialties')}
              </h2>
              <ul className="flex flex-wrap gap-2 text-sm text-foreground-muted">
                {listing.specialties.map((specialty) => (
                  <li key={specialty} className="rounded-full border border-border px-3 py-1">
                    {specialty}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <BusinessAttributeSections
            sections={data.attributeSections}
            labels={{
              amenities: t('attributes.amenities'),
              services: t('attributes.services'),
              yes: t('attributes.yes'),
              no: t('attributes.no'),
            }}
          />

          {listing.history === null ? null : (
            <section
              aria-labelledby="history-heading"
              className={glassPanel('flex flex-col gap-2 p-5')}
            >
              <h2 id="history-heading" className="type-h3">
                {t('history')}
              </h2>
              <p className="whitespace-pre-line text-sm">{listing.history}</p>
            </section>
          )}

          {onSale.length === 0 ? null : (
            <p className={glassPanel('p-4 text-sm')} data-testid="vouchers-link">
              <Link
                href={businessVouchersHref(slug) as Route}
                className="text-link underline underline-offset-2"
              >
                {t('vouchersOnSale', { count: onSale.length })}
              </Link>
            </p>
          )}

          {brand === null ? null : (
            <p className={glassPanel('p-4 text-sm')} data-testid="brand-link">
              <Link
                href={`/brands/${brand.id}` as Route}
                className="text-link underline underline-offset-2"
              >
                {t('brandLocations', { name: brand.name, count: brand.locationCount })}
              </Link>
            </p>
          )}

          {licence === null ? null : (
            <LicenceDetails
              licence={licence}
              labels={{
                heading: t('licence.heading'),
                trade: t('licence.trade'),
                issuingAuthority: t('licence.issuingAuthority'),
                region: t('licence.region'),
                number: t('licence.number'),
                expires: t('licence.expires'),
                note: t('licence.note'),
              }}
              expiresOn={
                licence.expiresAt === null
                  ? undefined
                  : new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
                      new Date(licence.expiresAt),
                    )
              }
            />
          )}

          {owner === null ? null : (
            <MeetTheOwner heading={t('meetTheOwner')} owner={owner} photo={ownerPhoto} />
          )}

          {catalogue.items.length === 0 ? null : (
            <section
              aria-labelledby="products-preview"
              className={glassPanel('flex flex-col gap-2 p-5')}
            >
              <h2 id="products-preview" className="type-h3">
                {t('tabs.products')}
              </h2>
              <ul className="flex flex-wrap gap-2 text-sm">
                {catalogue.items.map((product) => (
                  <li key={product.id} className="rounded-md border border-border px-3 py-1.5">
                    {product.name}
                  </li>
                ))}
              </ul>
              <Link href={`${path}/products`} className="text-sm underline underline-offset-4">
                {t('actions.viewProducts')}
              </Link>
            </section>
          )}

          {/*
           * TASK-314 · `ADS-4`: a sponsored listing in the same or a related
           * category (PRD §12 q1515). The server reads this listing's
           * categories itself and never serves the listing its own campaign;
           * nothing is drawn while the placement is closed, which is how it
           * ships, or where the listing holds an Enhanced Profile.
           */}
          <AdSlot
            placement="business_page"
            pageSubjectId={listing.id}
            locationId={listing.locationId ?? undefined}
          />
        </div>

        <aside className="flex w-full flex-col gap-6 lg:w-72 lg:shrink-0">
          <FairPrice programs={fairPrices} quoteHref={quoteHref} />

          {data.schedule === null ? null : <HoursTable schedule={data.schedule} />}

          {listing.venueCapable ? (
            <section
              aria-labelledby="venue-heading"
              className={glassPanel('flex flex-col gap-1 p-5')}
            >
              <h2 id="venue-heading" className="type-h3">
                {t('venue.heading')}
              </h2>
              <p className="text-sm text-foreground-muted">
                {listing.venueCapacity === null
                  ? t('venue.available')
                  : t('venue.capacity', { capacity: listing.venueCapacity })}
              </p>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
