/**
 * `/biz/:slug/products` — `BIZ-5`'s "View products", `BIZ-3`'s catalogue.
 *
 * Also the destination of every masonry card's title: `HOME-*` and `BIZ-*` name
 * no product detail page, and feature map §6 says a card opens the business's
 * own page — so a card links here with the product's slug as the fragment, and
 * `ProductGrid` gives every tile that `id`.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { ProductAnchorBeacon } from '@/components/analytics/analytics-beacon';
import { AdSlot } from '@/components/ads/ad-slot';
import { ProductGrid } from '@/components/business/product-grid';
import { products } from '@/lib/server/business';
import { loadBusinessPage } from '@/lib/server/business-page';
import { cardImages } from '@/lib/server/media';

/** A tab of a listing. The canonical page is the listing itself. */
export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);

  return { title: `${t('products.heading')} · ${data.business.name}` };
}

/** One page of the catalogue. A shop with more than this links onward. */
const PAGE_SIZE = 48;

export default async function BusinessProductsPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;
  const data = await loadBusinessPage(slug);

  const catalogue = await products(data.business.id, { limit: PAGE_SIZE });

  /*
   * `ProductSummary` carries `imageId` — one media id — rather than the ladder
   * the masonry card gets, so the URLs are resolved here. `cardImages` takes
   * the same `{ id, imageIds }` shape the search page uses, so the cache is
   * shared between the two surfaces.
   */
  const images = await cardImages(
    catalogue.items.map((product) => ({
      id: product.id,
      imageIds: product.imageId === null ? [] : [product.imageId],
    })),
  );

  return (
    <>
      {/* P89: the anchored product counts as a `product.view` (`HOME-6`). */}
      <ProductAnchorBeacon
        products={catalogue.items.map((product) => ({ id: product.id, slug: product.slug }))}
      />
      <ProductGrid
        products={catalogue.items}
        images={images}
        locale={data.locale}
        headingLevel={2}
      />
      {/*
       * TASK-094a · `ADS-1`'s "product feed" placement: the one product list
       * that is not the home masonry, whose units the feed already interleaves
       * (PRD §12 q837). Never this listing's own products.
       */}
      <AdSlot
        placement="product_feed"
        pageSubjectId={data.business.id}
        categoryId={data.business.categoryIds[0]}
        locationId={data.business.locationId ?? undefined}
      />
    </>
  );
}
