'use client';

/**
 * Uploading a file, wherever this app uploads one.
 *
 * ## It posts to a BFF route, not to a Server Action
 *
 * A Server Action would have to carry the bytes through the React boundary.
 * `POST /api/media` forwards them to the API's multipart route, where the
 * pipeline reads the **magic bytes** (never the extension or the declared
 * type), caps the pixel count against an image bomb, strips EXIF including the
 * GPS tag, and re-encodes to WebP/AVIF. Nothing about that is repeated here,
 * and nothing here can bypass it.
 *
 * ## The CSRF token travels in a header
 *
 * A fetch cannot rely on the hidden field a form posts, so it reads the cookie
 * and echoes it — the "double" in double-submit. `guarded()` on the route
 * checks both halves.
 *
 * ## It returns an id to its caller and renders nothing about it
 *
 * A gallery renders the gallery; a product form collects ids into hidden
 * inputs; a message composer attaches them. One uploader, three places, and the
 * component that owns the ids is the one that knows what to do with them.
 */

import { useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';

import { csrfHeader } from '@/lib/client/csrf-client';

export interface UploadedMedia {
  readonly id: string;
  readonly url: string | undefined;
  /** `pending` while moderation holds it; absent when the API did not say. */
  readonly status?: string;
}

interface UploadPayload {
  readonly id?: string;
  readonly message?: string;
  readonly status?: string;
  readonly variants?: Record<string, { url?: string; signedUrl?: string }>;
}

/**
 * The upload's answer, or `{}` when it is not JSON.
 *
 * Something in front of the app (NGINX's 413, a gateway's 502) answers with
 * HTML; `response.json()` would throw and the person would read "Something
 * went wrong" for a file that was simply too large.
 */
export async function uploadPayloadOf(response: Response): Promise<UploadPayload> {
  try {
    const parsed: unknown = JSON.parse(await response.text());
    return typeof parsed === 'object' && parsed !== null ? (parsed as UploadPayload) : {};
  } catch {
    return {};
  }
}

export function MediaUploader({
  ownerType,
  ownerId,
  label,
  onUploaded,
  accept = 'image/*',
}: {
  readonly ownerType: 'business' | 'product' | 'conversation' | 'group' | 'network';
  readonly ownerId: string;
  readonly label: string;
  readonly onUploaded: (media: UploadedMedia) => void;
  readonly accept?: string;
}): React.JSX.Element {
  const t = useTranslations('errors');
  const inputId = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | undefined>(undefined);

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="type-label block">
        {label}
      </label>
      <input
        id={inputId}
        type="file"
        accept={accept}
        disabled={pending}
        className="block w-full text-sm"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file === undefined) return;
          setError(undefined);

          const body = new FormData();
          body.set('file', file, file.name);
          body.set('ownerType', ownerType);
          body.set('ownerId', ownerId);

          startTransition(async () => {
            try {
              const response = await fetch('/api/media', {
                method: 'POST',
                body,
                headers: csrfHeader(),
                credentials: 'same-origin',
              });
              const payload = await uploadPayloadOf(response);

              if (!response.ok || payload.id === undefined) {
                // The API's own message: it names the actual reason — the
                // wrong bytes, too many pixels, over the size cap — which a
                // generic "upload failed" would throw away. A 413 with no
                // envelope is the ingress refusing the body before the API
                // saw it (its answer is an HTML page), and still means "too
                // large".
                setError(
                  payload.message ?? (response.status === 413 ? t('fileTooLarge') : t('generic')),
                );
                return;
              }

              const first = Object.values(payload.variants ?? {})[0];
              onUploaded({
                id: payload.id,
                url: first?.url ?? first?.signedUrl,
                ...(payload.status === undefined ? {} : { status: payload.status }),
              });
            } catch {
              setError(t('generic'));
            } finally {
              // So the same file can be chosen again after a failure; without
              // this the input keeps its value and `onChange` never fires.
              event.target.value = '';
            }
          });
        }}
      />
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
