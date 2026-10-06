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
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { BusinessAiDigest } from '@/components/business/ai-digest';
import { FairPrice } from '@/components/business/fair-price';
import { BusinessJsonLd } from '@/components/business/json-ld';
import { HoursTable } from '@/components/business/hours-table';
import { business, fairPriceEstimates, gallery, products } from '@/lib/server/business';
import { loadBusinessPage } from '@/lib/server/business-page';
import { cachedImages, drawableUnasked, toResolvedImage } from '@/lib/server/media';
import { absoluteUrl } from '@/lib/server/site';
import { businessQuotePath } from '@/lib/services-view';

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

  const [data, t, headerList] = await Promise.all([
    loadBusinessPage(slug),
    getTranslations('business'),
    headers(),
  ]);

  const { business: listing } = data;
  const path = `/biz/${listing.slug}`;

  const country = listing.region;
  const [photos, catalogue, slideshow, fairPrices] = await Promise.all([
    gallery('business', listing.id, { order: 'popular', limit: 6 }),
    products(listing.id, { limit: 4 }),
    /*
     * §25 row 1's photo slideshow (P82b). `slideshowMediaIds` is empty unless
     * the owner holds `branding` — the API decides that, on the owner's plan —
     * so a page with no upgrade costs no round trip here.
     */
    cachedImages(listing.slideshowMediaIds),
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
        ).then((found) =>
          found.filter(
            (estimates): estimates is NonNullable<typeof estimates> =>
              estimates !== null && estimates.estimates.length > 0,
          ),
        ),
  ]);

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
          {listing.slideshowMediaIds.length === 0 ? null : (
            <section aria-labelledby="slideshow-heading" className="flex flex-col gap-2">
              <h2 id="slideshow-heading" className="type-h3">
                {t('slideshow')}
              </h2>
              {/*
                A scrollable strip in the **owner's** order, not a carousel that
                moves by itself: `slideshowMediaIds` is a sequence somebody
                chose, and auto-advancing it would take that choice away from
                anybody reading slowly. Keyboard and touch both scroll it.
              */}
              {/*
                Each slide is a link to the gallery, which is what makes the
                strip reachable with a keyboard: a scrolling region whose
                children cannot take focus needs `tabIndex` to satisfy WCAG
                2.1.1, and a region of bare `<img>`s would have been exactly
                that. The links are also the obvious thing to want — somebody
                looking at the fourth photo wants the rest of them.
              */}
              <ul className="flex snap-x gap-2 overflow-x-auto">
                {listing.slideshowMediaIds.map((mediaId) => {
                  const image = slideshow.get(mediaId);
                  if (image === undefined) return null;
                  return (
                    <li key={mediaId} className="w-64 shrink-0 snap-start">
                      <Link
                        href={`${path}/photos`}
                        className="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {/* Not `next/image`: see the header — a photo on a host
                            an operator has not allow-listed should simply not
                            show rather than fail the whole render. */}
                        <img
                          src={image.url}
                          srcSet={image.srcSet}
                          sizes="256px"
                          alt=""
                          width={image.width}
                          height={image.height}
                          loading="lazy"
                          decoding="async"
                          className="h-40 w-64 rounded-md object-cover"
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {listing.description === null ? null : (
            <section aria-labelledby="about-heading" className="flex flex-col gap-2">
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
            <section aria-labelledby="specialties-heading" className="flex flex-col gap-2">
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

          {listing.history === null ? null : (
            <section aria-labelledby="history-heading" className="flex flex-col gap-2">
              <h2 id="history-heading" className="type-h3">
                {t('history')}
              </h2>
              <p className="whitespace-pre-line text-sm">{listing.history}</p>
            </section>
          )}

          {catalogue.items.length === 0 ? null : (
            <section aria-labelledby="products-preview" className="flex flex-col gap-2">
              <h2 id="products-preview" className="type-h3">
                {t('products.heading')}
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
        </div>

        <aside className="flex w-full flex-col gap-6 lg:w-72 lg:shrink-0">
          <FairPrice programs={fairPrices} quoteHref={quoteHref} />

          {data.schedule === null ? null : <HoursTable schedule={data.schedule} />}

          {listing.venueCapable ? (
            <section aria-labelledby="venue-heading" className="flex flex-col gap-1">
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
