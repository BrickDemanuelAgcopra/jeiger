/**
 * Which variant a moderation queue shows, and where it fetches it from
 * (`MED-1`).
 *
 * Two rules the queue depends on and neither of which is obvious from the type:
 * the console must never *construct* a URL — exactly one of `url` and
 * `signedUrl` is set by the API, and which one is the whole of the
 * public/private distinction — and "no variant" is a state the screen has to
 * render rather than a bug it can ignore, because a video in transcode has none
 * yet.
 */

import { describe, expect, it } from 'vitest';
import type { MediaView } from '@jeiger/contracts';

import { previewUrl } from '../../src/lib/media-preview';

/** A variant with only the fields `previewUrl` reads. */
function variant(link: { url?: string; signedUrl?: string }): MediaView['variants']['medium'] {
  return {
    name: 'medium',
    key: 'media/x/medium.webp',
    contentType: 'image/webp',
    bytes: 1024,
    width: 800,
    height: 600,
    ...link,
  } as NonNullable<MediaView['variants']['medium']>;
}

function item(variants: MediaView['variants']): MediaView {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    ownerType: 'profile',
    ownerId: '22222222-2222-4222-8222-222222222222',
    kind: 'image',
    status: 'pending',
    sensitive: false,
    variants,
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    viewCount: 0,
    createdAt: '2026-09-11T00:00:00.000Z',
    updatedAt: '2026-09-11T00:00:00.000Z',
  };
}

describe('previewUrl', () => {
  it('returns the CDN url of an approved public item', () => {
    expect(previewUrl(item({ medium: variant({ url: 'https://cdn/medium.webp' }) }))).toBe(
      'https://cdn/medium.webp',
    );
  });

  it('returns the signed url for everything else', () => {
    // Moderation content is in the private bucket and must stay there, so the
    // API hands back a short-TTL bearer URL rather than a path.
    expect(previewUrl(item({ medium: variant({ signedUrl: 'https://s3/signed?x=1' }) }))).toBe(
      'https://s3/signed?x=1',
    );
  });

  it('prefers the public url when the API somehow set both', () => {
    // Should not happen — the schema's own comment says exactly one is set —
    // but a signed URL expires and a CDN path does not, so preferring the
    // second would be the choice that breaks in five minutes.
    expect(
      previewUrl(
        item({ medium: variant({ url: 'https://cdn/a.webp', signedUrl: 'https://s3/b' }) }),
      ),
    ).toBe('https://cdn/a.webp');
  });

  it('prefers medium over large, so a queue of thirty is loadable', () => {
    const found = previewUrl(
      item({
        large: variant({ url: 'https://cdn/large.webp' }),
        medium: variant({ url: 'https://cdn/medium.webp' }),
      }),
    );

    expect(found).toBe('https://cdn/medium.webp');
  });

  it('falls back to a poster, which is what a video has instead of an image', () => {
    expect(previewUrl(item({ poster: variant({ url: 'https://cdn/poster.jpg' }) }))).toBe(
      'https://cdn/poster.jpg',
    );
  });

  it('answers undefined when nothing has been rendered yet', () => {
    /*
     * Normal for a video in transcode and a pipeline failure for an image. The
     * card renders a sentence saying which; returning an empty string here
     * would put a broken image in a moderation queue instead.
     */
    expect(previewUrl(item({}))).toBeUndefined();
  });

  it('answers undefined for a variant with neither link', () => {
    expect(previewUrl(item({ medium: variant({}) }))).toBeUndefined();
  });
});
