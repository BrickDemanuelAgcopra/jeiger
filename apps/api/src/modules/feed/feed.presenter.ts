/**
 * A media view and a product row, as the two halves of a card `HOME-2` names.
 *
 * Outside `MasonryService` for the reason `product.presenter.ts` is outside its
 * controllers: three surfaces render the same card — the consumer web feed
 * (P29), the mobile feed (P34) and the admin preview — and three hand-written
 * projections would eventually disagree about which variants a card carries.
 *
 * Both functions are pure. Neither reads config, neither touches a store, and
 * both are total: a media item with no usable variant produces `undefined`
 * rather than a half-built image, and the caller drops the card.
 */

import { IMAGE_VARIANT_NAMES, type MediaView, type MasonryImage } from '@jeiger/contracts';

import type { FeedCardRow } from '../business/products/product-feed.port.js';

/**
 * The card's picture, or `undefined` when there is nothing to render.
 *
 * ## Only the image rungs, in the ladder's order
 *
 * `MEDIA_VARIANT_NAMES` also contains `poster` and `mp4`; a masonry card is a
 * still, and a video's poster is not the thing `HOME-2` asks for. Iterating
 * `IMAGE_VARIANT_NAMES` — the ladder, ascending — is what gives the client a
 * `srcset` it can walk without sorting, and it is why the array is fixed in the
 * media contracts rather than derived from whatever keys the row happens to
 * have.
 *
 * ## A variant with no URL is dropped, not sent
 *
 * `MediaVariantLink` carries `url` for a published item and `signedUrl` for
 * everything else. `MediaCardsPort` only ever hands over `approved` items, so
 * in practice these are CDN URLs — but a card is public, and a short-TTL signed
 * URL served into a feed that a client may cache for minutes would be a broken
 * image rather than a private one. So the public URL is required, and an item
 * that has not been published to the public bucket yet simply has no card.
 *
 * ## `aspect` is height ÷ width, from the widest rung
 *
 * The value `MasonryGrid` reserves a tile's height from before any byte of the
 * image arrives, which is what stops the columns reflowing as the feed loads.
 * Taken from the widest variant because that is the one whose dimensions are
 * closest to the source's; every rung of the ladder has the same ratio anyway,
 * so this is a choice about precision rather than about which picture.
 */
export function toMasonryImage(media: MediaView): MasonryImage | undefined {
  const variants = IMAGE_VARIANT_NAMES.flatMap((name) => {
    const variant = media.variants[name];
    if (variant === undefined || variant.url === undefined) return [];

    return [{ name, url: variant.url, width: variant.width, height: variant.height }];
  });

  const widest = variants.at(-1);
  if (widest === undefined) return undefined;

  return {
    mediaId: media.id,
    aspect: widest.height / widest.width,
    variants,
  };
}

/**
 * `HOME-2`'s **Visit Site** target.
 *
 * The product's own URL, falling back to the listing's website — the fallback
 * `ProductRow.url` documents ("Null falls back to the listing's website") and
 * the one a card needs, because most catalogue entries have no page of their
 * own and Visit Site should still reach the business.
 *
 * Both have been moderated on write: the product's against
 * `product.url_policy` by `ProductService`, the listing's by P19's submission
 * flow. Nothing is re-validated here, and the card is never a redirect — the
 * URL travels to the client, which chooses how to open it, so this endpoint
 * cannot become an open redirector. The same posture `ProductsController`'s
 * `visit` action takes.
 */
export function visitUrlOf(row: FeedCardRow): string | null {
  return row.productUrl ?? row.businessWebsite;
}
