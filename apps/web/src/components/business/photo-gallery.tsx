'use client';

/**
 * The photo gallery (`MED-1`, feature map §17: "Gallery browse, full-screen
 * viewer, popular photos, slideshow in results").
 *
 * ## A dialog, not a bespoke lightbox
 *
 * The full-screen viewer is `@jeiger/ui`'s `Dialog`, which is Radix underneath
 * — so it already has the four things a hand-rolled lightbox gets wrong: the
 * focus trap, focus restored to the thumbnail that opened it, `aria-modal`, and
 * Escape. Arrow keys move between photos and are added here, because that is
 * the one thing a generic dialog does not know about.
 *
 * ## Every thumbnail is a button with a real name
 *
 * "Photo 3 of 12" when there is no caption, and the caption when there is. A
 * grid of twelve buttons all called "Photo" is a grid a screen-reader user
 * cannot navigate — and the caption is content the uploader wrote, which is
 * exactly what an accessible name should be.
 *
 * The `alt` on the image itself is empty when the button already carries the
 * name: repeating it would announce every photo twice.
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Button,
  Icon,
  SensitiveCover,
} from '@jeiger/ui';

import { PhotoSafetyRow, type PhotoSafety } from '@/components/media/sensitive-photo';

export interface GalleryPhoto {
  readonly id: string;
  readonly url: string;
  /** The whole variant ladder, so a thumbnail does not fetch a full-size image. */
  readonly srcSet: string;
  readonly width: number;
  readonly height: number;
  readonly caption: string | null;
  /** The Private Detector's answer (`MED-1`, P85a). */
  readonly sensitive: boolean;
  /** The narrowest rung, which is what the cover draws blurred. */
  readonly previewUrl: string;
}

export interface PhotoGalleryProps {
  readonly photos: readonly GalleryPhoto[];
  /** Heading level, so the page's outline does not skip. */
  readonly headingLevel?: 2 | 3;
  /**
   * The controls a covered photograph carries, by media id (`MED-1`).
   *
   * Only report is drawn here, and that is the honest set for this surface: a
   * business gallery's items hang off a *business*, so there is no account to
   * block, and the wire does not say whether this viewer may delete — which on
   * somebody else's listing they almost never may. P54's rule.
   */
  readonly safety?: ReadonlyMap<string, PhotoSafety>;
}

export function PhotoGallery({
  photos,
  headingLevel = 2,
  safety,
}: PhotoGalleryProps): React.JSX.Element | null {
  const t = useTranslations('business.photos');
  const cover = useTranslations('media.sensitive');
  const Heading = `h${headingLevel}` as const;

  const [openIndex, setOpenIndex] = useState<number | null>(null);
  /*
   * Which covered photographs this viewer has asked to see.
   *
   * Held here rather than inside each tile so the grid and the full-screen
   * viewer agree: uncovering a thumbnail and then having the lightbox cover it
   * again would read as the control not working. It is still only this page
   * view — nothing writes it down (P85f).
   */
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const reveal = useCallback((id: string) => {
    setRevealed((current) => new Set(current).add(id));
  }, []);
  const shown = (photo: GalleryPhoto): boolean => !photo.sensitive || revealed.has(photo.id);

  const move = useCallback(
    (delta: number) => {
      setOpenIndex((current) => {
        if (current === null) return current;
        // Wraps, because a viewer that stops at the end makes somebody guess
        // whether they have reached it or whether the control is broken.
        return (current + delta + photos.length) % photos.length;
      });
    },
    [photos.length],
  );

  useEffect(() => {
    if (openIndex === null) return;

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'ArrowRight') move(1);
      if (event.key === 'ArrowLeft') move(-1);
    }

    // On the document, not the dialog: Radix moves focus into the content and
    // the arrow keys should work wherever it landed.
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [move, openIndex]);

  if (photos.length === 0) return null;

  // `?? null` because indexing an array yields `T | undefined` under
  // `noUncheckedIndexedAccess`, and an out-of-range index is the same closed
  // dialog as no index at all.
  const open = openIndex === null ? null : (photos[openIndex] ?? null);

  return (
    <section aria-labelledby="photos-heading" className="flex flex-col gap-3">
      <Heading id="photos-heading" className="type-h3">
        {t('heading', { count: photos.length })}
      </Heading>

      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {photos.map((photo, index) =>
          shown(photo) ? (
            <li key={photo.id}>
              <button
                type="button"
                onClick={() => setOpenIndex(index)}
                className="block w-full overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <img
                  src={photo.url}
                  srcSet={photo.srcSet}
                  // Two to four per row, so the browser fetches a thumbnail for a
                  // thumbnail rather than the widest rung.
                  sizes="(min-width: 1024px) 22vw, (min-width: 640px) 30vw, 45vw"
                  // Empty: the button below carries the name, and repeating it
                  // would announce every photo twice.
                  alt=""
                  width={photo.width}
                  height={photo.height}
                  loading="lazy"
                  decoding="async"
                  className="aspect-square w-full object-cover"
                />
                <span className="sr-only">
                  {photo.caption ?? t('photoNumber', { index: index + 1, count: photos.length })}
                </span>
              </button>
            </li>
          ) : (
            /*
             * A covered tile is **not** the button that opens the viewer.
             *
             * It cannot be: the cover's "View anyway" is itself a `<button>`,
             * and a button inside a button is invalid HTML that browsers
             * recover from by dropping one of them — which one being anybody's
             * guess. It should not be either. Opening the full-screen viewer on
             * a photograph somebody has not asked to see is the exact thing the
             * cover exists to prevent, so uncovering is the step that turns the
             * tile into a thumbnail you can open.
             */
            <li key={photo.id}>
              <SensitiveCover
                revealed={false}
                onReveal={() => reveal(photo.id)}
                previewUrl={photo.previewUrl}
                className="aspect-square w-full"
                labels={{
                  notice: cover('notice'),
                  reveal: cover('reveal'),
                  hidden: cover('hidden'),
                }}
                /*
                 * The controls belong to the **covered tile**, not only to the
                 * viewer behind it. A covered tile cannot open the viewer (the
                 * whole point), so putting the report there and nowhere else
                 * left the one person most likely to want it — somebody who
                 * does not want to look — with no way to say so. Found by the
                 * browser spec, which could not find a Report button.
                 */
                actions={
                  safety?.get(photo.id) === undefined ? null : (
                    <PhotoSafetyRow safety={safety.get(photo.id)!} />
                  )
                }
              >
                {null}
              </SensitiveCover>
            </li>
          ),
        )}
      </ul>

      <Dialog
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpenIndex(null);
        }}
      >
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {t('viewerTitle', { index: (openIndex ?? 0) + 1, count: photos.length })}
            </DialogTitle>
            <DialogDescription>{open?.caption ?? t('noCaption')}</DialogDescription>
          </DialogHeader>

          {open === null ? null : !shown(open) ? (
            /*
             * Reachable by the arrow keys: the viewer moves by index and the
             * next photograph may be one nobody has asked to see. The cover
             * travels with the item rather than with the way it was opened.
             */
            <SensitiveCover
              revealed={false}
              onReveal={() => reveal(open.id)}
              previewUrl={open.previewUrl}
              className="aspect-square max-h-[70vh] w-full"
              labels={{ notice: cover('notice'), reveal: cover('reveal'), hidden: cover('hidden') }}
              actions={
                safety?.get(open.id) === undefined ? null : (
                  <PhotoSafetyRow safety={safety.get(open.id)!} />
                )
              }
            >
              {null}
            </SensitiveCover>
          ) : (
            <>
              <img
                src={open.url}
                srcSet={open.srcSet}
                // Full width of the dialog, which is capped at `max-w-4xl`.
                sizes="(min-width: 896px) 896px, 100vw"
                alt={open.caption ?? ''}
                width={open.width}
                height={open.height}
                className="max-h-[70vh] w-full object-contain"
              />
              {/*
                The cover's controls, where there is room for them. A covered
                photograph is only reachable here by having been uncovered, so
                this is where somebody who looked and wishes they had not can
                act — and the grid stays a grid of pictures.
              */}
              {open.sensitive && safety?.get(open.id) !== undefined ? (
                <PhotoSafetyRow safety={safety.get(open.id)!} />
              ) : null}
            </>
          )}

          {photos.length < 2 ? null : (
            <div className="flex justify-between">
              <Button type="button" variant="secondary" onClick={() => move(-1)}>
                <Icon name="chevron-left" className="size-4" />
                {t('previous')}
              </Button>
              <Button type="button" variant="secondary" onClick={() => move(1)}>
                {t('next')}
                <Icon name="chevron-right" className="size-4" />
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
