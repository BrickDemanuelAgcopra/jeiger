import 'server-only';

/**
 * The listing's photo gallery (`MED-1`, feature map §17).
 *
 * ## The owner sees more than a visitor
 *
 * `GET /galleries/business/:id` is `@Public()`, and the API widens what it
 * returns when the caller may manage the entity: a photo held for moderation
 * stays in its owner's own gallery, marked pending. A photo that vanished after
 * upload looks like a lost file, and the support ticket that follows is about
 * the wrong thing.
 *
 * ## `order=position` is the owner's arrangement
 *
 * Which is what this screen edits. `popular` and `recent` are the consumer
 * page's orderings and are not offered here — reordering a list that is not in
 * the order it will be saved in is a control nobody can use.
 */

import type { MediaVariantName, MediaView } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export async function gallery(
  businessId: string,
  limit = 60,
): Promise<ReadResult<MediaView[]>> {
  return readApi<MediaView[]>(
    `/galleries/business/${encodeURIComponent(businessId)}${queryString({ order: 'position', limit })}`,
  );
}

/**
 * The best URL for a media item, or `undefined`.
 *
 * `url` is the CDN path of an approved, publicly-owned item; `signedUrl` is a
 * short-TTL bearer URL for everything else — a pending photo, a private owner
 * type. Exactly one is set and a client renders whichever it was given; it
 * never constructs either, which is what keeps an object key out of a browser
 * history.
 */
export function variantUrl(item: MediaView, name: MediaVariantName): string | undefined {
  const variant = item.variants[name];
  if (variant === undefined) return undefined;
  return variant.url ?? variant.signedUrl;
}

/**
 * The first variant that has a URL, smallest first.
 *
 * `IMAGE_VARIANT_NAMES` is the ladder in ascending width and `poster` is the
 * video one, so this is the whole set that can stand in for a thumbnail. A
 * media item whose variants are still being produced yields `undefined`, which
 * the screen renders as a placeholder rather than as a broken image.
 */
const THUMBNAIL_LADDER: readonly MediaVariantName[] = [
  'thumb',
  'small',
  'poster',
  'medium',
  'large',
];

export function thumbnailUrl(item: MediaView): string | undefined {
  for (const name of THUMBNAIL_LADDER) {
    const url = variantUrl(item, name);
    if (url !== undefined) return url;
  }
  return undefined;
}
