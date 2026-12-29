/**
 * §25 row 1's photo slideshow on a listing page (P82b).
 *
 * A scrollable strip in the **owner's** order, not a carousel that moves by
 * itself: `mediaIds` is a sequence somebody chose, and auto-advancing it would
 * take that choice away from anybody reading slowly. Keyboard and touch both
 * scroll it.
 *
 * Each slide is a link to the gallery, which is what makes the strip reachable
 * with a keyboard: a scrolling region whose children cannot take focus needs
 * `tabIndex` to satisfy WCAG 2.1.1, and a region of bare `<img>`s would have
 * been exactly that. The links are also the obvious thing to want — somebody
 * looking at the fourth photo wants the rest of them.
 *
 * ## A sensitive slide is covered, and is not a link (TASK-117m, q633)
 *
 * A slide is 256 × 160, which has room for the cover's sentence and its
 * "View anyway" (a review's 96-pixel photo carries the same cover), so the
 * photograph is drawn covered rather than dropped. The cover's reveal is a
 * button, and a button inside a link is a control inside a control, so that
 * slide is not a link; its button is what takes focus instead.
 */

import Link from 'next/link';

import { SensitivePhoto } from '@/components/media/sensitive-photo';
import type { ResolvedImage, ResolvedVideo } from '@/lib/server/media';

const SLIDE = 'h-40 w-64 rounded-md';

export function BusinessSlideshow({
  heading,
  mediaIds,
  images,
  videos,
  videoLabel,
  galleryHref,
}: {
  readonly heading: string;
  readonly mediaIds: readonly string[];
  readonly images: ReadonlyMap<string, ResolvedImage>;
  /**
   * TASK-325 · `PAGE-2`: the slideshow's one video, when the media pipeline has
   * approved and transcoded it. Absent from the map, the id draws nothing.
   */
  readonly videos?: ReadonlyMap<string, ResolvedVideo>;
  /** The video's accessible name; it has no caption of its own. */
  readonly videoLabel?: string;
  readonly galleryHref: string;
}): React.JSX.Element | null {
  if (mediaIds.length === 0) return null;

  return (
    <section aria-labelledby="slideshow-heading" className="flex flex-col gap-2">
      <h2 id="slideshow-heading" className="type-h3">
        {heading}
      </h2>
      <ul className="flex snap-x gap-2 overflow-x-auto">
        {mediaIds.map((mediaId) => {
          const video = videos?.get(mediaId);
          if (video !== undefined) {
            // Never autoplays and loads nothing until asked: the reader chose a
            // page, not a film. Controls are the browser's own, which are
            // keyboard- and screen-reader-operable. It starts muted: an owner's
            // video has no caption track (there is nowhere to upload one, PRD
            // §12 q1521), so sound is something the reader turns on.
            return (
              <li key={mediaId} className="w-64 shrink-0 snap-start" data-slot="slideshow-video">
                <video
                  controls
                  muted
                  playsInline
                  preload="none"
                  {...(video.posterUrl === undefined ? {} : { poster: video.posterUrl })}
                  {...(videoLabel === undefined ? {} : { 'aria-label': videoLabel })}
                  className={`${SLIDE} bg-black object-cover`}
                >
                  <source src={video.url} type="video/mp4" />
                </video>
              </li>
            );
          }
          const image = images.get(mediaId);
          if (image === undefined) return null;
          // Not `next/image`: a photo on a host an operator has not
          // allow-listed should simply not show rather than fail the render.
          const picture = (
            <img
              src={image.url}
              srcSet={image.srcSet}
              sizes="256px"
              alt=""
              width={image.width}
              height={image.height}
              loading="lazy"
              decoding="async"
              className={`${SLIDE} object-cover`}
            />
          );
          return (
            <li key={mediaId} className="w-64 shrink-0 snap-start">
              {image.sensitive ? (
                <SensitivePhoto sensitive previewUrl={image.previewUrl} className={SLIDE}>
                  {picture}
                </SensitivePhoto>
              ) : (
                <Link
                  href={galleryHref}
                  className="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {picture}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
