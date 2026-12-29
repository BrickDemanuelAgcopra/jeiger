/**
 * An upgraded profile's slideshow, as the phone draws it (TASK-328 · `PAGE-2`).
 *
 * The owner's sequence holds pictures and at most one video. Each id is read
 * once: a picture is the rung the strip draws, and what is not a picture is a
 * video **only** when the contracts' rule says it may play
 * (`playableVideoOf`: approved, not sensitive, transcoded) — the rule the web
 * page applies, so one listing does not show a film on one surface and hide
 * it on the other.
 *
 * A picture marked sensitive is left out: a strip has nowhere to put a cover.
 * An id that cannot be read is left out too, and never fails the strip.
 */

import { playableVideoOf } from '@jeiger/contracts';

import { mediaItem } from './api/media';
import { cdnBaseUrl } from './env';
import { photoOf, type ProductPhoto } from './product-photos';

export interface SlideVideo {
  readonly id: string;
  readonly url: string;
  /** The poster frame, when the transcode produced one the page may load. */
  readonly posterUrl: string | null;
}

export type Slide =
  | { readonly kind: 'photo'; readonly photo: ProductPhoto }
  | { readonly kind: 'video'; readonly video: SlideVideo };

/**
 * Whether the phone will hand this address to its player: HTTPS, or the
 * build's own media CDN (which is plain HTTP on a development machine).
 * Anything else is not drawn.
 */
export function mediaUrlAdmitted(url: string, cdn: string = cdnBaseUrl()): boolean {
  if (url.startsWith('https://')) return true;
  return cdn.length > 0 && url.startsWith(`${cdn.replace(/\/+$/u, '')}/`);
}

async function slideOf(id: string, pixels: number, cdn: string): Promise<Slide | null> {
  try {
    const media = await mediaItem(id);
    const photo = photoOf(media, pixels);
    if (photo !== null) return photo.sensitive ? null : { kind: 'photo', photo };

    const video = playableVideoOf(media);
    if (video === undefined || !mediaUrlAdmitted(video.url, cdn)) return null;
    const poster = video.posterUrl;
    return {
      kind: 'video',
      video: {
        id,
        url: video.url,
        posterUrl: poster !== undefined && mediaUrlAdmitted(poster, cdn) ? poster : null,
      },
    };
  } catch {
    return null;
  }
}

/** The slides for `ids`, in that order; `pixels` is the picture rung's width in device pixels. */
export async function slideshowSlides(
  ids: readonly string[],
  pixels: number,
  cdn: string = cdnBaseUrl(),
): Promise<readonly Slide[]> {
  const read = await Promise.all([...new Set(ids)].map(async (id) => slideOf(id, pixels, cdn)));
  return read.filter((slide) => slide !== null);
}
