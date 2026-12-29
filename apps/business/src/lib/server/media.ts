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

import type { PhotoOption } from '@/components/page/page-fields';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export async function gallery(businessId: string, limit = 60): Promise<ReadResult<MediaView[]>> {
  return ownerGallery('business', businessId, limit);
}

/**
 * The same read for a group (P82b).
 *
 * §25 row 4's logo has to be one of the group's own photos — the API refuses
 * an id from anywhere else — so the picker needs the group's gallery and not
 * the listing's. Same route, same widening for an owner, different owner type.
 */
export async function groupGallery(groupId: string, limit = 60): Promise<ReadResult<MediaView[]>> {
  return ownerGallery('group', groupId, limit);
}

/**
 * A product's own photos, pending ones included for its manager (TASK-272).
 *
 * The product row holds only ids; this read is what turns them into
 * thumbnails and says which are still held for moderation — a photo that is
 * saved but not yet approved does not show on the home feed, and the panel
 * has to say so rather than look broken.
 */
export async function productGallery(
  productId: string,
  limit = 60,
): Promise<ReadResult<MediaView[]>> {
  return ownerGallery('product', productId, limit);
}

async function ownerGallery(
  ownerType: 'business' | 'group' | 'product',
  ownerId: string,
  limit: number,
): Promise<ReadResult<MediaView[]>> {
  return readApi<MediaView[]>(
    `/galleries/${ownerType}/${encodeURIComponent(ownerId)}${queryString({ order: 'position', limit })}`,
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

/**
 * TASK-325 · a gallery split by what each item is. A picker for a logo or a
 * slideshow photograph offers pictures only — the API refuses a video there —
 * and the slideshow's one video is chosen from the videos.
 */
export function imagesOf(items: readonly MediaView[]): readonly MediaView[] {
  return items.filter((item) => item.kind === 'image');
}

export function videosOf(items: readonly MediaView[]): readonly MediaView[] {
  return items.filter((item) => item.kind === 'video');
}

/**
 * Gallery rows as the flat shape a picker takes (P82b).
 *
 * Resolved here rather than in the client component that draws them, because
 * `thumbnailUrl` walks the variant ladder and a second implementation on the
 * client would be the drift the ladder exists to prevent — and because this
 * file is `server-only`, so a client component could not import it anyway.
 *
 * A photo with no caption and no label is numbered. It is a list of pictures
 * somebody has to choose from with a keyboard and a screen reader, and "#3" is
 * an answer while an empty option is not.
 */
export function toPhotoOptions(items: readonly MediaView[]): readonly PhotoOption[] {
  return items.map((item, index) => {
    const thumbnail = thumbnailUrl(item);
    return {
      id: item.id,
      label: item.caption ?? item.label ?? `#${String(index + 1)}`,
      ...(thumbnail === undefined ? {} : { thumbnail }),
    };
  });
}
