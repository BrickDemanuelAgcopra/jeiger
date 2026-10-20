/**
 * "Render these media items on a public card" — the one question
 * `MEDIA_LOOKUP` cannot answer.
 *
 * A second token rather than a fourth method on `MediaLookupPort`, and the
 * split is not bookkeeping. That port answers *ownership* questions — how many
 * items an entity has, which ids belong to whom — from `MediaStore` alone, and
 * its own header says it deliberately hands over "no rows, no storage keys, no
 * moderation state". Minting a URL is a different operation with a different
 * collaborator: `MediaPublicationService` decides per item whether the answer
 * is a CDN path or a short-TTL signed URL, and folding that into a port bound
 * `useExisting: MediaStore` would mean the store growing a dependency on the
 * publication rules it is deliberately below.
 *
 * ## Why P23 needs it
 *
 * `HOME-2` puts a product image on every masonry card, and `products.images`
 * is an ordering of media *ids*. A feed that could not turn those into URLs
 * would be a grid of empty tiles; a feed that built the URLs itself would be
 * reimplementing the public/private rule that `MED-1` centralises, in the one
 * place a mistake is a private object served to everybody.
 *
 * PDD §7's `w_quality·image_quality` needs the same call: an image's quality as
 * a card is how far up `media.image_variants` the pipeline got, which is a
 * property of the variants and of nothing else.
 *
 * ## `approved` only, and that is the port's decision rather than the caller's
 *
 * `MediaLookupPort` counts `pending` items because it answers "has this owner
 * supplied a photo". This answers "may everybody see this photo", and the home
 * feed is the most public surface JEIGER has. A pending or rejected item is
 * absent from the map, which reads to the caller as "this product has no card
 * image" — the outcome the feed already handles, because a product with no
 * photo is not eligible for the masonry either way.
 */

import type { MediaView } from '@jeiger/contracts';

export const MEDIA_CARDS = Symbol.for('jeiger:media:cards');

export interface MediaCardsPort {
  /**
   * The renderable view of several media items at once.
   *
   * A `Map` rather than an array, for the reason `ProductStore.findManyByIds`
   * returns one: the caller has a batch of ids and has to know which produced
   * nothing, and a positional array makes a missing or unapproved item a silent
   * shift of every card after it.
   *
   * Batched because the masonry hydrates a page of cards at once; one call per
   * card would be twenty round trips per scroll, each minting its own signed
   * URL.
   */
  cardsFor(mediaIds: readonly string[]): Promise<Map<string, MediaView>>;
}

/**
 * TASK-117m (q633) · the view, or `undefined` when it is marked sensitive.
 *
 * For a caller that draws the picture **unasked** and has nowhere to put a
 * cover: a masonry tile, a home-feed band, an ad, an invitation email. Those
 * skip the card or drop the picture. `cardsFor` itself still returns sensitive
 * items, because the gallery and the co-brand logo read `sensitive` from the
 * view and decide for themselves, so changing its answer would change theirs.
 *
 * Today a sensitive item is never published (P85a, `MediaService`), so it
 * carries no public `url` and these callers drop it anyway. Nothing in the
 * schema holds that, though: `media_published_check` asks only `approved`.
 * This check makes the rule hold at the place that draws the picture.
 */
export function drawableUnasked(view: MediaView | undefined): MediaView | undefined {
  return view?.sensitive === true ? undefined : view;
}
