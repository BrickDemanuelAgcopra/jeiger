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

import { BusinessJsonLd } from '@/components/business/json-ld';
import { HoursTable } from '@/components/business/hours-table';
import { business, gallery, products } from '@/lib/server/business';
import { loadBusinessPage } from '@/lib/server/business-page';
import { cachedImages } from '@/lib/server/media';
import { absoluteUrl } from '@/lib/server/site';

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

  if (listing === null) return { title: 'Not found', robots: { index: false } };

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

  const [photos, catalogue] = await Promise.all([
    gallery('business', listing.id, { order: 'popular', limit: 6 }),
    products(listing.id, { limit: 4 }),
  ]);

  const photoImages = await cachedImages(photos.map((photo) => photo.id));

  return (
    <>
      <BusinessJsonLd
        business={listing}
        schedule={data.schedule}
        rating={data.summary.aggregate.rating}
        reviewCount={data.summary.aggregate.reviewCount}
        imageUrls={[...photoImages.values()].map((image) => image.url)}
        url={absoluteUrl(path)}
        nonce={headerList.get('x-nonce') ?? undefined}
      />

      <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-6">
          {listing.description === null ? null : (
            <section aria-labelledby="about-heading" className="flex flex-col gap-2">
              <h2 id="about-heading" className="text-heading-sm">
                {t('about')}
              </h2>
              {/* Plain text through React, so it is escaped. A listing's
                  description is not rich text on the wire and must not become
                  one here. */}
              <p className="whitespace-pre-line text-sm">{listing.description}</p>
            </section>
          )}

          {listing.specialties.length === 0 ? null : (
            <section aria-labelledby="specialties-heading" className="flex flex-col gap-2">
              <h2 id="specialties-heading" className="text-heading-sm">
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
              <h2 id="history-heading" className="text-heading-sm">
                {t('history')}
              </h2>
              <p className="whitespace-pre-line text-sm">{listing.history}</p>
            </section>
          )}

          {catalogue.items.length === 0 ? null : (
            <section aria-labelledby="products-preview" className="flex flex-col gap-2">
              <h2 id="products-preview" className="text-heading-sm">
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
          {data.schedule === null ? null : <HoursTable schedule={data.schedule} />}

          {listing.venueCapable ? (
            <section aria-labelledby="venue-heading" className="flex flex-col gap-1">
              <h2 id="venue-heading" className="text-heading-sm">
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
