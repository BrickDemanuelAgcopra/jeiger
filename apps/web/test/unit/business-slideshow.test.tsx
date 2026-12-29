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
import type { ResolvedImage, ResolvedVideo } from '@/lib/server/media';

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

/*
 * TASK-325 · `PAGE-2`. The slideshow's one video: drawn only when the page was
 * handed a playable one, never started for the reader, and absent — not a
 * broken slide — while the media pipeline has not approved it.
 */
describe('BusinessSlideshow — the profile video', () => {
  const VIDEO = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';

  function drawWith(videos: ReadonlyMap<string, ResolvedVideo>) {
    return render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <BusinessSlideshow
          heading="Photos from this business"
          mediaIds={[VIDEO, OPEN]}
          images={new Map([[OPEN, image(OPEN, false)]])}
          videos={videos}
          videoLabel="Video from Harbor Cafe"
          galleryHref="/biz/harbor-cafe/photos"
        />
      </NextIntlClientProvider>,
    );
  }

  it('draws an approved video with its own controls, and never starts it', () => {
    const { container } = drawWith(
      new Map([
        [
          VIDEO,
          {
            url: 'https://cdn.test/v.mp4',
            posterUrl: 'https://cdn.test/v.webp',
            width: 1280,
            height: 720,
          },
        ],
      ]),
    );
    const video = container.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.hasAttribute('controls')).toBe(true);
    expect(video?.hasAttribute('autoplay')).toBe(false);
    // No caption track exists for an owner's video, so sound is the reader's to turn on.
    expect((video as HTMLVideoElement).muted).toBe(true);
    expect(video?.getAttribute('preload')).toBe('none');
    expect(video?.getAttribute('poster')).toBe('https://cdn.test/v.webp');
    expect(video?.getAttribute('aria-label')).toBe('Video from Harbor Cafe');
    expect(video?.querySelector('source')?.getAttribute('src')).toBe('https://cdn.test/v.mp4');
    // The photographs are still there, after it.
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });

  it('draws nothing for a video that is not playable yet', () => {
    const { container } = drawWith(new Map());
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelectorAll('li')).toHaveLength(1);
  });
});
