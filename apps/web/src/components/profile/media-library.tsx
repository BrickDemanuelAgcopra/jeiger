'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { MediaLibraryGrid, type MediaLibraryItem } from '@jeiger/ui';

import { deleteProfileMedia, reorderProfileMedia } from '@/actions/profile.actions';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { CSRF_FIELD, CSRF_HEADER } from '@/lib/csrf-field';

export interface MediaLibraryProps {
  readonly userId: string;
  readonly items: readonly MediaLibraryItem[];
  readonly csrf: string;
}

/**
 * The profile's photos and videos — `PROF-1`, feature map §2.
 *
 * ## The order is optimistic and the server is the arbiter
 *
 * A reorder that waited for a round trip would feel broken, so the new order is
 * applied locally and reverted if the save fails. What is *sent* is the complete
 * sequence, because `PATCH .../order` rejects a partial list: "a server cannot
 * tell a stale client from a deliberate subset".
 *
 * ## Uploading goes through the BFF, not the API
 *
 * `POST /api/media` is P29's multipart route, which rebuilds the `FormData`
 * field by field (the API's `ValidationPipe` runs `forbidNonWhitelisted`) and
 * forwards it with the session token. `ownerType=profile` is on the allow-list
 * there already.
 *
 * The upload is a `fetch` rather than a Server Action because a Server Action
 * cannot report progress or stream a file, and because the `Content-Type`
 * boundary must not be overwritten — which is why the CSRF header is set by
 * hand rather than through `mutationHeaders()`.
 */
export function MediaLibrary({ userId, items, csrf }: MediaLibraryProps): React.JSX.Element {
  const t = useTranslations('profile.media');
  const cover = useTranslations('media.sensitive');
  const [order, setOrder] = useState<readonly MediaLibraryItem[]>(items);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [, startTransition] = useTransition();

  const reorder = (mediaIds: readonly string[]): void => {
    const previous = order;
    const byId = new Map(order.map((item) => [item.id, item]));
    setOrder(mediaIds.flatMap((id) => (byId.get(id) === undefined ? [] : [byId.get(id)!])));

    startTransition(async () => {
      const form = new FormData();
      form.set(CSRF_FIELD, csrf);
      form.set('userId', userId);
      for (const id of mediaIds) form.append('mediaIds', id);

      const outcome = await reorderProfileMedia(undefined, form);
      if (!outcome.ok) {
        setOrder(previous);
        setError(outcome.message);
      }
    });
  };

  const remove = (mediaId: string): void => {
    const previous = order;
    setOrder((current) => current.filter((item) => item.id !== mediaId));

    startTransition(async () => {
      const form = new FormData();
      form.set(CSRF_FIELD, csrf);
      form.set('mediaId', mediaId);

      const outcome = await deleteProfileMedia(undefined, form);
      if (!outcome.ok) {
        setOrder(previous);
        setError(outcome.message);
      }
    });
  };

  const upload = async (file: File): Promise<void> => {
    setUploading(true);
    setError(undefined);

    const form = new FormData();
    form.set('ownerType', 'profile');
    form.set('ownerId', userId);
    form.set('file', file);

    try {
      const response = await fetch('/api/media', {
        method: 'POST',
        body: form,
        // Not `mutationHeaders()`: its `Content-Type: application/json` would
        // clobber the multipart boundary. The same reason `review-composer`
        // sets this header by hand.
        headers: { [CSRF_HEADER]: readCsrfCookie() },
      });

      if (!response.ok) {
        setError(t('uploadFailed'));
        return;
      }

      const created = (await response.json()) as { id: string; status: MediaLibraryItem['status'] };
      // No URL yet: an upload is `pending` until the pipeline has re-encoded
      // and moderation has looked at it. The tile renders the placeholder and
      // the label, which is the honest state.
      setOrder((current) => [
        ...current,
        { id: created.id, url: undefined, status: created.status, alt: file.name },
      ]);
    } catch {
      setError(t('uploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <MediaLibraryGrid
        items={order}
        onReorder={reorder}
        onRemove={remove}
        disabled={uploading}
        labels={{
          gridLabel: t('gridLabel'),
          moveEarlier: t('moveEarlier'),
          moveLater: t('moveLater'),
          remove: t('remove'),
          position: t('position'),
          pending: t('pending'),
          rejected: t('rejected'),
          empty: t('empty'),
          sensitiveNotice: cover('notice'),
          sensitiveReveal: cover('reveal'),
          sensitiveHidden: cover('hidden'),
        }}
        uploader={
          <div className="flex flex-col gap-1.5">
            <label htmlFor="profile-media-upload" className="type-caption text-foreground">
              {t('addLabel')}
            </label>
            <input
              id="profile-media-upload"
              type="file"
              accept="image/*,video/*"
              disabled={uploading}
              className="type-body-sm text-foreground"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file !== undefined) void upload(file);
              }}
            />
            <p className="type-caption text-foreground-subtle">{t('addHint')}</p>
          </div>
        }
      />

      {uploading ? (
        <output aria-live="polite" className="type-body-sm text-foreground-muted">
          {t('uploading')}
        </output>
      ) : null}

      {error === undefined ? null : (
        <p role="alert" className="type-body-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
