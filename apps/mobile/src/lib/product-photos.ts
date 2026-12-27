/** A product's photographs, as the product screen draws them (`HOME-8`, TASK-304). */

import type { MediaView } from '@jeiger/contracts';

import { mediaItem } from './api/media';

export interface ProductPhoto {
  readonly id: string;
  /** The rung this screen draws. */
  readonly url: string;
  /** A tiny one, shown blurred until `url` arrives. */
  readonly previewUrl: string;
  /** Height over width. */
  readonly aspect: number;
  /** Held behind a tap (`media.sensitive`). */
  readonly sensitive: boolean;
}

/** The narrowest rung at least `pixels` wide, else the widest there is; `null` for no image. */
export function photoOf(media: MediaView, pixels: number): ProductPhoto | null {
  const { thumb, small, medium, large } = media.variants;
  // A rung with no address yet (still processing) cannot be drawn.
  const rungs = [thumb, small, medium, large].flatMap((rung) =>
    rung?.url === undefined ? [] : [{ url: rung.url, width: rung.width, height: rung.height }],
  );
  const chosen = rungs.find((rung) => rung.width >= pixels) ?? rungs.at(-1);
  if (chosen === undefined) return null;
  return {
    id: media.id,
    url: chosen.url,
    previewUrl: (rungs[0] ?? chosen).url,
    aspect: chosen.width > 0 ? chosen.height / chosen.width : 1,
    sensitive: media.sensitive,
  };
}

/** The photos for `ids`, in that order; one that cannot be read is left out. */
export async function productPhotos(
  ids: readonly string[],
  pixels: number,
): Promise<readonly ProductPhoto[]> {
  const read = await Promise.all(
    [...new Set(ids)].map(async (id) => {
      try {
        return photoOf(await mediaItem(id), pixels);
      } catch {
        return null;
      }
    }),
  );
  return read.filter((photo) => photo !== null);
}
