/**
 * `<BusinessSlideshow>` (§25 row 1, P82b; TASK-117m · MED-1, q633).
 *
 * The strip used to draw every slide as a plain `<img>`, so a photograph the
 * server marked sensitive was shown to every visitor of the listing, unasked.
 * A slide has room for the cover, so a sensitive one is drawn covered: the
 * real picture is **not in the document** until somebody presses View anyway,
 * and the slide is not a link (the reveal is a button, and a button inside a
 * link is a control inside a control).
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';
import type { ResolvedImage } from '@/lib/server/media';

vi.mock('@/actions/social.actions', () => ({ blockUser: vi.fn() }));
vi.mock('@/actions/media.actions', () => ({ deleteMedia: vi.fn(), reportMedia: vi.fn() }));

const { BusinessSlideshow } = await import('@/components/business/slideshow');

const OPEN = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const COVERED = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

function image(id: string, sensitive: boolean): ResolvedImage {
  return {
    url: `https://cdn.test/${id}-1280.webp`,
    width: 1280,
    height: 800,
    aspect: 0.625,
    sensitive,
    previewUrl: `https://cdn.test/${id}-320.webp`,
    srcSet: `https://cdn.test/${id}-320.webp 320w, https://cdn.test/${id}-1280.webp 1280w`,
  };
}

function draw(images: ReadonlyMap<string, ResolvedImage>, mediaIds = [...images.keys()]) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <BusinessSlideshow
        heading="Photos from this business"
        mediaIds={mediaIds}
        images={images}
        galleryHref="/biz/harbor-cafe/photos"
      />
    </NextIntlClientProvider>,
  );
}

function imageWithSrc(container: HTMLElement, src: string): HTMLImageElement | null {
  return (
    [...container.querySelectorAll('img')].find((img) => img.getAttribute('src') === src) ?? null
  );
}

describe('BusinessSlideshow', () => {
  it('draws an ordinary slide as a link to the gallery', () => {
    const { container } = draw(new Map([[OPEN, image(OPEN, false)]]));

    const img = imageWithSrc(container, image(OPEN, false).url);
    expect(img).not.toBeNull();
    expect(img?.closest('a')?.getAttribute('href')).toBe('/biz/harbor-cafe/photos');
    expect(container.querySelector('[data-sensitive]')).toBeNull();
  });

  it('covers a sensitive slide: the picture is not in the document until asked for', () => {
    const { container } = draw(
      new Map([
        [OPEN, image(OPEN, false)],
        [COVERED, image(COVERED, true)],
      ]),
    );

    expect(imageWithSrc(container, image(COVERED, true).url)).toBeNull();
    const cover = container.querySelector('[data-sensitive="covered"]');
    expect(cover).not.toBeNull();
    // The blurred stand-in is the narrowest rung, never the slide's picture.
    expect(cover?.querySelector('img')?.getAttribute('src')).toBe(image(COVERED, true).previewUrl);
    expect(cover?.closest('a')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'View anyway' }));
    expect(imageWithSrc(container, image(COVERED, true).url)).not.toBeNull();
  });

  it('keeps the owner’s order and skips an id with no image', () => {
    const { container } = draw(new Map([[OPEN, image(OPEN, false)]]), [COVERED, OPEN]);
    expect(container.querySelectorAll('li')).toHaveLength(1);
  });

  it('draws nothing when the owner chose no slides', () => {
    const { container } = draw(new Map(), []);
    expect(container.querySelector('section')).toBeNull();
  });
});
