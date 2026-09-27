'use client';

/**
 * A draft's photos (`SVC-1`, feature map §21 row 1: "photos"; TASK-094c).
 *
 * ## Upload, then save the draft with the new ids
 *
 * A photo is `service_project` media owned by the project, uploaded through
 * `/api/media` with the browser's own bytes (`MED-1`). The draft then has to
 * be told which of its uploads it shows — `PUT` rewrites it whole with
 * `photoMediaIds` — so the submit handler uploads first and dispatches the
 * Server Action with every id, old and new (TASK-094b's pattern). A refused
 * save keeps the ids already uploaded and re-sends them, rather than uploading
 * the same photo again and leaving an orphan behind every retry.
 *
 * ## Only while it is a draft
 *
 * Once sent, the API refuses to rewrite the project — a business has already
 * read it — so the page draws the photos without these controls.
 *
 * ## A covered photo stays covered
 *
 * A thumbnail the Private Detector flagged is not drawn unasked (`MED-1`,
 * q633): a strip of thumbnails has no room for the cover's controls, so the
 * tile says it is covered instead of showing the picture.
 */

import { startTransition, useActionState, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { ServiceProject } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setProjectPhotos } from '@/actions/services.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { uploadMedia } from '@/lib/client/upload-media';

export interface PhotoTile {
  readonly id: string;
  readonly url: string | undefined;
  readonly covered: boolean;
}

/** The project's own limit (`ServiceProjectWriteSchema`'s `photoMediaIds.max(20)`). */
const PHOTOS_MAX = 20;

export function ProjectPhotos({
  csrf,
  projectId,
  business,
  photos,
  attached,
  editable,
}: {
  readonly csrf: string;
  readonly projectId: string;
  readonly business: string | undefined;
  /** Every upload in the project's gallery. */
  readonly photos: readonly PhotoTile[];
  /** The ids the project shows, in order. */
  readonly attached: readonly string[];
  readonly editable: boolean;
}): React.JSX.Element {
  const t = useTranslations('services.project.photos');
  const [result, dispatch, pending] = useActionState<
    ActionResult<ServiceProject> | undefined,
    FormData
  >(setProjectPhotos, IDLE);
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const uploaded = useRef<{ files: readonly File[]; ids: readonly string[] } | null>(null);
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  const shown = attached.map((id) => byId.get(id) ?? { id, url: undefined, covered: false });

  function save(ids: readonly string[]): void {
    // The upload form's own hidden fields (the CSRF token, the project, the
    // listing it started from) — every photo control saves through them.
    const data = new FormData();
    const form = document.getElementById(`photos-${projectId}`);
    if (form instanceof HTMLFormElement) {
      for (const [key, value] of new FormData(form)) {
        if (key !== 'photos') data.append(key, value);
      }
    }
    for (const id of ids) data.append('photoMediaId', id);
    startTransition(() => dispatch(data));
  }

  return (
    <section aria-labelledby="project-photos" className="flex flex-col gap-3">
      <h2 id="project-photos" className="type-h3">
        {t('heading')}
      </h2>
      {shown.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="project-no-photos">
          {t('none')}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-3" data-testid="project-photo-list">
          {shown.map((photo) => (
            <li
              key={photo.id}
              className="flex flex-col items-start gap-1"
              data-testid="project-photo"
            >
              {photo.url === undefined || photo.covered ? (
                <span className="grid size-24 place-items-center rounded-md border border-border bg-surface-sunken px-2 text-center text-xs text-foreground-muted">
                  {photo.covered ? t('covered') : t('processing')}
                </span>
              ) : (
                // A signed URL of a private upload: not a `next/image` source
                // (its host and lifetime are the media service's).
                // oxlint-disable-next-line nextjs/no-img-element
                <img src={photo.url} alt={t('alt')} className="size-24 rounded-md object-cover" />
              )}
              {editable ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending || uploading}
                  onClick={() => save(attached.filter((id) => id !== photo.id))}
                  data-testid="project-photo-remove"
                >
                  {t('remove')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {editable ? (
        <form
          id={`photos-${projectId}`}
          action={dispatch}
          onSubmit={(event) => {
            event.preventDefault();
            const picker = event.currentTarget.elements.namedItem('photos');
            const files = Array.from(
              picker instanceof HTMLInputElement ? (picker.files ?? []) : [],
            );
            setProblem(undefined);
            if (files.length === 0) {
              setProblem(t('pick'));
              return;
            }
            if (attached.length + files.length > PHOTOS_MAX) {
              setProblem(t('tooMany', { max: PHOTOS_MAX }));
              return;
            }
            void (async () => {
              const same =
                uploaded.current !== null &&
                uploaded.current.files.length === files.length &&
                uploaded.current.files.every((file, index) => file === files[index]);
              let ids = same ? uploaded.current?.ids : undefined;
              if (ids === undefined) {
                setUploading(true);
                const outcomes = await Promise.all(
                  files.map((file) =>
                    uploadMedia({
                      file,
                      fileName: file.name,
                      ownerType: 'service_project',
                      ownerId: projectId,
                    }),
                  ),
                );
                setUploading(false);
                const failed = outcomes.find((outcome) => !outcome.ok);
                if (failed !== undefined && !failed.ok) {
                  setProblem(failed.message ?? t('uploadFailed'));
                  return;
                }
                ids = outcomes.flatMap((outcome) => (outcome.ok ? [outcome.id] : []));
                uploaded.current = { files, ids };
              }
              save([...attached, ...ids]);
            })();
          }}
          className="flex flex-col gap-2"
          data-testid="project-photos-form"
        >
          <CsrfField token={csrf} />
          <input type="hidden" name="projectId" value={projectId} />
          {business === undefined ? null : <input type="hidden" name="business" value={business} />}
          <label htmlFor="project-photo-files" className="text-sm font-medium">
            {t('add')}
          </label>
          <input
            id="project-photo-files"
            name="photos"
            type="file"
            accept="image/*"
            multiple
            aria-describedby="project-photo-hint"
            onChange={() => {
              uploaded.current = null;
            }}
            data-testid="project-photo-input"
          />
          <p id="project-photo-hint" className="text-xs text-foreground-muted">
            {t('hint', { max: PHOTOS_MAX })}
          </p>
          {problem === undefined ? null : (
            <p role="alert" className="text-sm text-danger">
              {problem}
            </p>
          )}
          <FormError result={result} />
          <Button
            type="submit"
            variant="secondary"
            loading={uploading || pending}
            className="self-start"
            data-testid="project-photos-upload"
          >
            {uploading ? t('uploading') : t('upload')}
          </Button>
        </form>
      ) : (
        <p className="text-xs text-foreground-muted">{t('locked')}</p>
      )}
    </section>
  );
}
