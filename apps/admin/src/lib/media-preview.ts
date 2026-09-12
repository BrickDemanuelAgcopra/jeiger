/**
 * Which variant of a media item a moderation queue shows (`MED-1`).
 *
 * Pure: it reads the variants a `MediaView` already carries and picks one. See
 * `lib/read-failure.ts` for why that means it is not behind `server-only`.
 */

import type { MediaView } from '@jeiger/contracts';

/**
 * The order a moderator wants, not the ladder's.
 *
 * `medium` is big enough to judge and small enough to load thirty of, `poster`
 * is what a video has instead of an image, and `large` is the last resort
 * rather than the first choice — a queue that fetched full-size originals would
 * be a queue nobody scrolls.
 */
const PREVIEW_ORDER = ['medium', 'small', 'thumb', 'poster', 'large'] as const;

/**
 * The best variant to show a moderator, and where to fetch it from.
 *
 * `url` for an approved public item, `signedUrl` for everything else — exactly
 * one is set, and a console must never construct either. `undefined` means the
 * pipeline has not rendered a variant yet, which for a video in transcode is
 * normal and for an image is worth seeing on screen.
 */
export function previewUrl(item: MediaView): string | undefined {
  for (const name of PREVIEW_ORDER) {
    const variant = item.variants[name];
    if (variant === undefined) continue;
    if (variant.url !== undefined) return variant.url;
    if (variant.signedUrl !== undefined) return variant.signedUrl;
  }
  return undefined;
}
