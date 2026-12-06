'use client';

/**
 * A product's photos, saved the moment they change (TASK-272, `BIZ-3`).
 *
 * The uploader used to sit inside the content form and only collect ids into
 * hidden inputs, so a photo was stored on the product when somebody pressed
 * **Save** — and Publish is a different form. On prod a merchant uploaded a
 * photo, pressed Publish, and the product went live with no photo and nothing
 * on screen to say why (the panel showed a bare "1").
 *
 * Here every upload, removal and "make main" posts the whole list at once
 * through `saveProductImagesAction` (`PATCH { images }`), each photo is drawn as
 * a thumbnail, the first is labelled as the one the card shows, and a photo
 * moderation still holds says so — it is saved, but the home feed shows only
 * approved photos.
 */

import { useActionState, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveProductImagesAction } from '@/actions/product.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';

export interface ProductPhoto {
  readonly id: string;
  readonly thumbnail?: string;
  readonly pending: boolean;
}

/** The API's `media.max_images_per_entity` ceiling on the wire. */
const MAX_PHOTOS = 20;

export function ProductPhotos({
  businessId,
  productId,
  photos,
  csrfField,
}: {
  readonly businessId: string;
  readonly productId: string;
  /** In the product's own order: the first is the card's photo. */
  readonly photos: readonly ProductPhoto[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('products');
  const formRef = useRef<HTMLFormElement>(null);
  const [known, setKnown] = useState<ReadonlyMap<string, ProductPhoto>>(
    () => new Map(photos.map((photo) => [photo.id, photo])),
  );
  const [order, setOrder] = useState<readonly string[]>(photos.map((photo) => photo.id));
  const [state, dispatch, saving] = useActionState<
    ActionResult<{ images: string[] }> | undefined,
    FormData
  >(saveProductImagesAction, IDLE);
  const [, startTransition] = useTransition();

  const save = (next: readonly string[]): void => {
    setOrder(next);
    const form = formRef.current;
    if (form === null) return;
    const data = new FormData(form);
    data.delete('images');
    for (const id of next) data.append('images', id);
    startTransition(() => dispatch(data));
  };

  return (
    <form ref={formRef} className="space-y-3" onSubmit={(event) => event.preventDefault()}>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="productId" value={productId} />

      <p className="text-sm text-foreground-muted">{t('photosHint')}</p>

      {order.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="product-photos-empty">
          {t('photosEmpty')}
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="product-photos">
          {order.map((id, index) => {
            const photo = known.get(id);
            return (
              <li key={id} className="space-y-1.5" data-photo-id={id}>
                {photo?.thumbnail === undefined ? (
                  <div className="flex aspect-square w-full items-center justify-center rounded-md border border-border text-xs text-foreground-muted">
                    {t('photoProcessing')}
                  </div>
                ) : (
                  /*
                   * A plain `<img>`, as `page-fields.tsx`'s `Thumbnail`: the
                   * media origin is a deployment decision, and a photo on a
                   * host nobody allow-listed should not fail the render.
                   */
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={photo.thumbnail}
                    alt={t('photoAlt', { position: index + 1 })}
                    loading="lazy"
                    decoding="async"
                    className="aspect-square w-full rounded-md object-cover"
                  />
                )}
                <div className="flex flex-wrap items-center gap-1">
                  {index === 0 ? (
                    <Badge size="sm">{t('photoMain')}</Badge>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={saving}
                      aria-label={t('photoMakeMainLabel', { position: index + 1 })}
                      onClick={() => save([id, ...order.filter((other) => other !== id)])}
                    >
                      {t('photoMakeMain')}
                    </Button>
                  )}
                  {photo?.pending === true ? (
                    <Badge size="sm" tone="warning">
                      {t('statuses.pending')}
                    </Badge>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={saving}
                    aria-label={t('photoRemoveLabel', { position: index + 1 })}
                    onClick={() => save(order.filter((other) => other !== id))}
                  >
                    {t('photoRemove')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {order.length >= MAX_PHOTOS ? (
        <p className="text-sm text-foreground-muted">{t('photosFull', { max: MAX_PHOTOS })}</p>
      ) : (
        <MediaUploader
          ownerType="product"
          ownerId={productId}
          label={order.length === 0 ? t('photoAdd') : t('photoAddAnother')}
          onUploaded={(media) => {
            setKnown((current) =>
              new Map(current).set(media.id, {
                id: media.id,
                ...(media.url === undefined ? {} : { thumbnail: media.url }),
                pending: media.status === 'pending',
              }),
            );
            save([...order, media.id]);
          }}
        />
      )}

      <FormMessage state={state} success={t('photosSaved')} />
    </form>
  );
}
