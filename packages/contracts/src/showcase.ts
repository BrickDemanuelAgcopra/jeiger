/**
 * A product picture small enough to hand to the browser (TASK-306): its CDN
 * addresses at two sizes and nothing else about the product, because the
 * sign-up and sign-in screens draw it as decoration.
 */

import type { MasonryCard } from './feed.js';

export interface ShowcaseSource {
  readonly url: string;
  readonly width: number;
}

export interface ShowcasePicture {
  readonly id: string;
  readonly small: ShowcaseSource;
  readonly large: ShowcaseSource;
}

/** The widest a picture is ever asked for; the largest shape is 320 CSS pixels. */
const LARGE_ENOUGH = 640;

/**
 * Cards as pictures. A sponsored card is left out: an advertiser pays for that
 * impression, and this page neither labels nor counts one.
 */
export function showcaseOf(cards: readonly MasonryCard[]): readonly ShowcasePicture[] {
  return cards.flatMap((card) => {
    if (card.sponsored) return [];
    // A copy sorted in place: the phone reads this, and Hermes has no `toSorted`.
    const variants = [...card.image.variants];
    variants.sort((a, b) => a.width - b.width);
    const small = variants.at(0);
    const large = variants.find((variant) => variant.width >= LARGE_ENOUGH) ?? variants.at(-1);
    if (small === undefined || large === undefined) return [];
    return [
      {
        id: card.productId,
        small: { url: small.url, width: small.width },
        large: { url: large.url, width: large.width },
      },
    ];
  });
}
