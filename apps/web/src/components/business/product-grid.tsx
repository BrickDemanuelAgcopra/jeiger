/**
 * A listing's product catalogue (`BIZ-3`, `BIZ-5`'s "View products", feature
 * map §7).
 *
 * A server component: a catalogue page is content, and the card actions that
 * need a browser live on the *masonry* card rather than here. What this grid
 * offers is the product, its price and a link — the shop window.
 *
 * ## Each product is an anchor target
 *
 * The masonry card links to `/biz/:slug/products#:productSlug`, because
 * `HOME-*` and `BIZ-*` name no product detail page and feature map §6 says a
 * card opens the business's own page. So every tile here carries the slug as
 * its `id`, and `scroll-mt` keeps it clear of the sticky header when a browser
 * jumps to it.
 *
 * ## Stock is stated, never used to hide a product
 *
 * `StockStatus` is the goods four (`in_stock`, `out_of_stock`, `preorder`,
 * `discontinued`) and a venue's six (`open` … `permanently_closed`). A
 * product that is out of stock is still the thing somebody searched for, and a
 * catalogue that silently dropped it would send them away thinking the shop
 * does not sell it.
 */

import { getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import {
  STOCK_STATUSES,
  formatServicePrice,
  formatUnitPrice,
  stockStatusInVocabulary,
  type StockStatus,
} from '@jeiger/contracts';

import type { ApiProductSummary } from '@/lib/server/business';
import type { ResolvedImage } from '@/lib/server/media';
import { glassPanel } from '@/lib/glass';

export interface ProductGridProps {
  readonly products: readonly ApiProductSummary[];
  /** Card images, keyed by product id. */
  readonly images: ReadonlyMap<string, ResolvedImage>;
  readonly locale: string;
  readonly headingLevel?: 2 | 3;
}

/** The message key per stock status. Total, so a new status must state one. */
const STOCK_KEYS = {
  in_stock: 'stock.inStock',
  out_of_stock: 'stock.outOfStock',
  preorder: 'stock.preorder',
  discontinued: 'stock.discontinued',
  // A venue, a space or a court (TASK-275): "Open" is drawn, unlike "In
  // stock", because whether a room is open is the first thing asked of it.
  open: 'stock.open',
  limited_availability: 'stock.limitedAvailability',
  fully_booked: 'stock.fullyBooked',
  temporarily_closed: 'stock.temporarilyClosed',
  opening_soon: 'stock.openingSoon',
  permanently_closed: 'stock.permanentlyClosed',
} as const satisfies Record<StockStatus, string>;

function isStockStatus(value: string): value is StockStatus {
  return (STOCK_STATUSES as readonly string[]).includes(value);
}

export async function ProductGrid({
  products,
  images,
  locale,
  headingLevel = 2,
}: ProductGridProps): Promise<React.JSX.Element> {
  const t = await getTranslations('business.products');
  const tService = await getTranslations('products.service');
  const serviceWords = {
    from: tService('from'),
    minutes: tService('minutes'),
    hours: tService('hours'),
  };
  const Heading = `h${headingLevel}` as const;

  if (products.length === 0) {
    return (
      <section aria-labelledby="products-heading" className="flex flex-col gap-2">
        <Heading id="products-heading" className="type-h3">
          {t('heading', { count: 0 })}
        </Heading>
        <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('none')}</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="products-heading" className="flex flex-col gap-3">
      <Heading id="products-heading" className="type-h3">
        {t('heading', { count: products.length })}
      </Heading>

      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {products.map((product) => {
          const image = images.get(product.id);
          // TASK-296 (`BIZ-12` E): a service is priced "from ₱250" or "₱300–₱800",
          // and booked rather than stocked.
          const service = product.serviceTerms ?? null;
          const stock =
            service === null || !isStockStatus(product.stockStatus)
              ? product.stockStatus
              : stockStatusInVocabulary(product.stockStatus, 'booking');

          return (
            <li
              key={product.id}
              id={product.slug}
              // Clear of the sticky header when a browser jumps to the anchor.
              className="scroll-mt-24 flex flex-col gap-2 rounded-lg border border-border p-3"
            >
              {image === undefined ? (
                <span
                  aria-hidden="true"
                  className="jg-placeholder aspect-square w-full rounded-md"
                />
              ) : (
                <img
                  src={image.url}
                  srcSet={image.srcSet}
                  // Two per row on a phone, four on a wide screen. Without
                  // this the browser assumes the image fills the viewport and
                  // fetches the widest rung for a quarter-width tile.
                  sizes="(min-width: 1024px) 22vw, (min-width: 640px) 30vw, 45vw"
                  alt=""
                  width={image.width}
                  height={image.height}
                  loading="lazy"
                  decoding="async"
                  className="aspect-square w-full rounded-md object-cover"
                />
              )}

              <div className="flex flex-col gap-1">
                <h3 className="text-sm font-medium">{product.name}</h3>
                <p className="text-sm text-foreground-muted">
                  {/* Integer minor units, formatted once, against the
                      currency's own exponent — never a `/ 100` at a call site. */}
                  {product.priceMinor === null
                    ? t('noPrice')
                    : service !== null
                      ? formatServicePrice(
                          service,
                          product.priceMinor,
                          product.currency,
                          locale,
                          serviceWords,
                        )
                      : product.hasVariants === true
                        ? // TASK-294: the lowest combination's price, "from ₱1,250.00".
                          t('fromPrice', {
                            price: formatMoney(product.priceMinor, product.currency, locale),
                          })
                        : formatMoney(product.priceMinor, product.currency, locale)}
                </p>
                {/* TASK-293 (`BIZ-12` B): the unit price beside the price, "₱24.19 / 100 g". */}
                {product.unitPricing === undefined ||
                product.priceMinor === null ||
                service !== null ? null : (
                  <p className="type-caption text-foreground-muted" data-slot="product-unit-price">
                    {formatUnitPrice(
                      product.priceMinor,
                      product.currency,
                      product.unitPricing,
                      locale,
                    )}
                  </p>
                )}
                {/*
                  `ApiProductSummary.stockStatus` is a `string` on the wire, so
                  an unknown value from a newer API renders no badge rather than
                  a raw key — the `isProductActionType` posture, applied to a
                  label.
                */}
                {stock === 'in_stock' || !isStockStatus(stock) ? null : (
                  <Badge tone="glass" size="sm">
                    {t(STOCK_KEYS[stock])}
                  </Badge>
                )}
                {product.featured ? (
                  <Badge tone="solid" mono size="sm">
                    {t('featured')}
                  </Badge>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
