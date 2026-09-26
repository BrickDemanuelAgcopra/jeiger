'use client';

/**
 * Choosing a picture for a CMS document, and uploading one (P90c · `CMS-1`).
 *
 * A body stores a `cms` media **id** (`image.mediaId`, `ogMediaId`, a band's
 * and each item's `mediaId`); the pictures offered are the document's own
 * gallery (`GET /galleries/cms/:documentId`), because the owner of a `cms`
 * upload is the document (`CmsMediaOwnerContributor`). A new picture is
 * uploaded through this console's `POST /api/media` BFF — the bytes are
 * forwarded untouched and the API decides what they are — and the page is
 * refreshed so it joins the list. The editor's state survives the refresh: it
 * is keyed on the document's `updatedAt`, which an upload does not change.
 *
 * A picture still pending moderation is offered with its status: the public
 * surfaces draw only approved media (`MEDIA_CARDS`), so choosing one that is
 * pending is allowed and shows nothing until it is approved.
 */

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { FieldError, MediaView } from '@jeiger/contracts';

import { cmsErrorAt } from '@/lib/cms-consoles';
import { CSRF_HEADER } from '@/lib/csrf-field';
import { previewUrl } from '@/lib/media-preview';

export function MediaPicker({
  label,
  path,
  errors,
  value,
  gallery,
  onChange,
}: {
  readonly label: string;
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly value: string | null;
  readonly gallery: readonly MediaView[];
  readonly onChange: (value: string | null) => void;
}): React.JSX.Element {
  const id = useId();
  const error = cmsErrorAt(errors, path);
  const chosen = gallery.find((item) => item.id === value);
  const src = chosen === undefined ? undefined : previewUrl(chosen);
  const known = value === null || chosen !== undefined;

  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      <div className="flex items-start gap-3">
        <select
          id={id}
          value={value ?? ''}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : `${id}-error`}
          className="w-full rounded-card border border-border bg-surface px-2 py-1.5 text-sm"
          onChange={(event) => {
            onChange(event.target.value === '' ? null : event.target.value);
          }}
        >
          <option value="">No picture</option>
          {known ? null : (
            <option value={value}>{`${value} (not in this document's gallery)`}</option>
          )}
          {gallery.map((item, index) => (
            <option key={item.id} value={item.id}>
              {`Picture ${String(gallery.length - index)} · ${item.status}`}
            </option>
          ))}
        </select>
        {src === undefined ? null : (
          // A signed or CDN URL the API chose; `<img>` for the reason every
          // console preview uses one (a bearer URL cannot be an optimiser
          // `remotePattern`, PRD §12 q447). Decorative here: the select names it.
          // eslint-disable-next-line @next/next/no-img-element -- see above.
          <img src={src} alt="" className="size-16 shrink-0 rounded object-cover" />
        )}
      </div>
      {error === undefined ? null : (
        <span id={`${id}-error`} className="text-sm text-danger">
          {error}
        </span>
      )}
    </div>
  );
}

/** Upload a picture against a document; the page refreshes so it can be chosen. */
export function CmsUploader({
  documentId,
  csrf,
}: {
  readonly documentId: string;
  readonly csrf: string;
}): React.JSX.Element {
  const id = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ readonly ok: boolean; readonly text: string }>();

  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        Upload a picture for this document
      </label>
      <input
        id={id}
        type="file"
        accept="image/*"
        disabled={pending}
        className="block w-full text-sm"
        onChange={(event) => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          if (file === undefined) return;
          setMessage(undefined);
          const body = new FormData();
          body.set('file', file, file.name);
          body.set('ownerType', 'cms');
          body.set('ownerId', documentId);
          startTransition(async () => {
            try {
              const response = await fetch('/api/media', {
                method: 'POST',
                body,
                headers: { [CSRF_HEADER]: csrf },
                credentials: 'same-origin',
              });
              const payload = (await response.json()) as { id?: string; message?: string };
              if (!response.ok || payload.id === undefined) {
                // The API's own sentence names the real reason (the bytes, the
                // pixel ceiling, the size cap).
                setMessage({ ok: false, text: payload.message ?? 'The picture was not uploaded.' });
                return;
              }
              setMessage({
                ok: true,
                text: 'Uploaded. Choose it from a picture field below; it shows publicly once approved.',
              });
              router.refresh();
            } catch {
              setMessage({ ok: false, text: 'The picture was not uploaded. Please try again.' });
            } finally {
              // So the same file can be chosen again after a failure.
              input.value = '';
            }
          });
        }}
      />
      {pending ? <output className="text-sm text-foreground-muted">Uploading…</output> : null}
      {message === undefined ? null : message.ok ? (
        <output className="text-sm text-success">{message.text}</output>
      ) : (
        <p role="alert" className="text-sm text-danger">
          {message.text}
        </p>
      )}
    </div>
  );
}
