'use client';

/**
 * Photos chosen before the product exists (TASK-276, `BIZ-3`).
 *
 * A product's media is owned by `(product, id)`, so nothing can be uploaded
 * until the row exists. Rather than send people to a second screen, the create
 * form holds the chosen files here, in the browser, and `ProductEditor` uploads
 * them against the new product the moment it is created, then saves them as
 * its photos in the order chosen (the first is the card's).
 */

import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button } from '@jeiger/ui';

/** The API's `media.max_images_per_entity` ceiling on the wire. */
export const MAX_STAGED_PHOTOS = 20;

export interface StagedPhoto {
  readonly key: string;
  readonly file: File;
  readonly preview: string;
}

let nextKey = 0;

/** Wrap chosen files, up to the ceiling with what is already held. */
export function stagePhotos(
  held: readonly StagedPhoto[],
  files: readonly File[],
  preview: (file: File) => string,
): StagedPhoto[] {
  const room = Math.max(0, MAX_STAGED_PHOTOS - held.length);
  return [
    ...held,
    ...files.slice(0, room).map((file) => {
      nextKey += 1;
      return { key: `staged-${String(nextKey)}`, file, preview: preview(file) };
    }),
  ];
}

export function StagedPhotos({
  photos,
  onChange,
  disabled,
}: {
  readonly photos: readonly StagedPhoto[];
  readonly onChange: (next: StagedPhoto[]) => void;
  readonly disabled: boolean;
}): React.JSX.Element {
  const t = useTranslations('products');
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const [held] = useState(() => new Set<string>());

  // Release every preview this component made when it goes away.
  useEffect(
    () => () => {
      for (const url of held) URL.revokeObjectURL(url);
    },
    [held],
  );

  const preview = (file: File): string => {
    const url = URL.createObjectURL(file);
    held.add(url);
    return url;
  };

  return (
    <div className="space-y-2" data-testid="staged-photos">
      <label htmlFor={inputId} className="type-label block">
        {t('stagedPhotos')}
      </label>
      <p id={hintId} className="type-caption text-foreground-muted">
        {t('stagedPhotosHint')}
      </p>
      <input
        id={inputId}
        type="file"
        accept="image/*"
        multiple
        disabled={disabled || photos.length >= MAX_STAGED_PHOTOS}
        aria-describedby={hintId}
        className="block w-full text-sm"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (files.length > 0) onChange(stagePhotos(photos, files, preview));
        }}
      />
      {photos.length === 0 ? null : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {photos.map((photo, index) => (
            <li key={photo.key} className="space-y-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview, never optimised */}
              <img
                src={photo.preview}
                alt={photo.file.name}
                className="aspect-square w-full rounded-md border border-border object-cover"
              />
              <div className="flex items-center justify-between gap-2">
                {index === 0 ? (
                  <Badge size="sm" tone="solid">
                    {t('photoMain')}
                  </Badge>
                ) : (
                  <span />
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={t('removeStagedPhoto', { name: photo.file.name })}
                  onClick={() => {
                    URL.revokeObjectURL(photo.preview);
                    held.delete(photo.preview);
                    onChange(photos.filter((other) => other.key !== photo.key));
                  }}
                >
                  {t('photoRemove')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
