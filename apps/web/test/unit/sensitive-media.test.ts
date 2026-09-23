/**
 * The Private Detector's answer, as it reaches a surface (P85f · `MED-1`).
 *
 * Three claims, and each of them is the kind that fails silently if it is
 * wrong:
 *
 * 1. **`sensitive` survives the resolve.** Every `apps/web` surface draws a
 *    photograph through `ResolvedImage`, so a field dropped here is a covered
 *    photograph shown to everybody, everywhere, with nothing to notice.
 * 2. **An absent `sensitive` reads as covered.** This module does not parse,
 *    so the safety control has to fail towards covering rather than towards
 *    publishing.
 * 3. **`previewUrl` is the narrowest rung.** The cover draws it blurred
 *    instead of the real picture, so if it were the widest the "cover" would
 *    have downloaded the full-size image to the browser of somebody who has
 *    not asked to see it — which is the one thing the cover exists to prevent.
 */

import { describe, expect, it } from 'vitest';

import { toResolvedImage } from '@/lib/server/media';
import { reviewEntityHref } from '@/lib/review-links';

const LADDER = {
  thumb: { width: 64, height: 64, signedUrl: 'https://media.example.test/thumb' },
  small: { width: 320, height: 320, signedUrl: 'https://media.example.test/small' },
  large: { width: 1_280, height: 1_280, signedUrl: 'https://media.example.test/large' },
};

describe('toResolvedImage', () => {
  it('carries the Private Detector’s answer through', () => {
    expect(
      toResolvedImage({ status: 'approved', sensitive: true, variants: LADDER })?.sensitive,
    ).toBe(true);
    expect(
      toResolvedImage({ status: 'approved', sensitive: false, variants: LADDER })?.sensitive,
    ).toBe(false);
  });

  it('draws the cover from the narrowest rung and the picture from the widest', () => {
    const image = toResolvedImage({ status: 'approved', sensitive: true, variants: LADDER });
    expect(image?.previewUrl).toBe('https://media.example.test/thumb');
    expect(image?.url).toBe('https://media.example.test/large');
  });

  it('falls back to the one rung there is', () => {
    const image = toResolvedImage({
      status: 'approved',
      sensitive: true,
      variants: { large: LADDER.large },
    });
    expect(image?.previewUrl).toBe('https://media.example.test/large');
  });

  it('still refuses anything that is not approved', () => {
    expect(
      toResolvedImage({ status: 'pending', sensitive: false, variants: LADDER }),
    ).toBeUndefined();
  });
});

describe('a missing `sensitive` fails closed', () => {
  it('covers an item whose payload does not carry the field', () => {
    /*
     * The wire has required `sensitive` since P85a, so this is the shape of an
     * API that has stopped sending it — a deployment skew, or a route somebody
     * added that forgot. Reading it as `false` would publish every held
     * photograph and nothing would say so; reading it as covered is a visible
     * failure, which is the one a safety control should have.
     *
     * The cast is the point of the test: it constructs exactly the payload
     * `MediaPayload`'s optional field describes.
     */
    const payload = { status: 'approved', variants: LADDER } as unknown as {
      status: string;
      sensitive: boolean;
      variants: typeof LADDER;
    };
    expect(toResolvedImage(payload)?.sensitive).toBe(true);
  });
});

describe('reviewEntityHref', () => {
  const ID = '11111111-2222-4333-8444-555555555555';

  it('links the three kinds whose page takes an id', () => {
    expect(reviewEntityHref('business', ID)).toBe(`/biz/${ID}`);
    expect(reviewEntityHref('event', ID)).toBe(`/events/${ID}`);
    expect(reviewEntityHref('group', ID)).toBe(`/groups/${ID}`);
  });

  it('answers null for a product rather than guessing a path', () => {
    // A product has no page of its own, and its reviews live under a listing
    // whose id this review does not carry. A link is a promise about where it
    // goes; a 404 is a broken one.
    expect(reviewEntityHref('product', ID)).toBeNull();
  });

  it('escapes the id', () => {
    expect(reviewEntityHref('business', 'a/b')).toBe('/biz/a%2Fb');
  });
});
