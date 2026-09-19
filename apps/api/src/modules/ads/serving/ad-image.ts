/**
 * A creative's picture, drawn the way the masonry draws a product's: the same
 * approved-only `MediaView` → variant ladder (`toMasonryImage`, a pure
 * function in the feed's presenter), so a sponsored card and an organic one
 * render from one shape. `null` when the image is not (or no longer) approved.
 */

import type { MasonryImage, MediaView } from '@jeiger/contracts';

import { toMasonryImage } from '../../feed/feed.presenter.js';

export function toAdImage(media: MediaView | undefined): MasonryImage | null {
  if (media === undefined) return null;
  return toMasonryImage(media) ?? null;
}
