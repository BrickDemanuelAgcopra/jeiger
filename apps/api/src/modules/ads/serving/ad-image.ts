/**
 * A creative's picture, drawn the way the masonry draws a product's: the same
 * approved-only `MediaView` → variant ladder (`toMasonryImage`, a pure
 * function in the feed's presenter), so a sponsored card and an organic one
 * render from one shape. `null` when the image is not (or no longer) approved,
 * or is marked sensitive: the ad is drawn without it, as a co-brand logo is (q633).
 */

import type { AdCoBrandLogo, MasonryImage, MediaView } from '@jeiger/contracts';

import { drawableUnasked } from '../../content/media/media-cards.port.js';
import { toMasonryImage } from '../../feed/feed.presenter.js';

export function toAdImage(media: MediaView | undefined): MasonryImage | null {
  const drawable = drawableUnasked(media);
  if (drawable === undefined) return null;
  return toMasonryImage(drawable) ?? null;
}

/**
 * TASK-101o (q998) · a co-brand partner's logo as a card draws it: one small
 * rendition (`thumb`, else `small`), or `undefined` when there is none or the
 * pipeline marked it sensitive — a card has nowhere to put a cover (q633), so
 * it drops the picture and keeps the name.
 */
export function coBrandLogoOf(media: MediaView | undefined): AdCoBrandLogo | undefined {
  if (media === undefined || media.sensitive === true) return undefined;
  const rendition = media.variants.thumb ?? media.variants.small;
  if (rendition?.url === undefined) return undefined;
  return { url: rendition.url, width: rendition.width, height: rendition.height };
}
