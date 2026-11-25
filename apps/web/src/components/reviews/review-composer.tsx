'use client';
/* oxlint-disable no-await-in-loop -- the uploads are sequential on purpose.
   Each one is a full server-side re-encode (`MED-1` strips EXIF and builds a
   thumbnail ladder), so `Promise.all` would start five image pipelines at once
   for one person — and its failure mode is worse: a rejected file's message is
   lost among the successes. */

/**
 * Writing a review, with photos (`REV-1`, feature map §16, `MED-1`).
 *
 * ## Three calls, in a forced order
 *
 * `ReviewMediaOwnerContributor` in `apps/api` sets the rule: photos are
 * uploaded to `(review, <id>)` and `ReviewService` refuses a `mediaIds` naming
 * anything that does not already belong to that review. A photo therefore
 * cannot exist before the review does:
 *
 * 1. `writeReview` with the rating and the text → the review's id;
 * 2. `POST /api/media` per file, owned by that review;
 * 3. `writeReview` again, now naming the ids.
 *
 * That is one extra round trip and it is what keeps "you may only name photos
 * that are yours" true. The composer does all three from one submit, so the
 * person sees one action.
 *
 * ## The upload is a fetch, not part of the Server Action
 *
 * A Server Action can take a `File`, but the bytes then travel inside React's
 * action payload. `MED-1`'s first rule is that the file's **magic bytes** decide
 * what it is, so the bytes that reach the API must be the ones the browser
 * picked — which means a real multipart POST. `/api/media` is that route.
 *
 * ## Nothing about the file is validated here
 *
 * Not the extension, not the declared type, not the size. Each is a lie a
 * client can tell, and `apps/api` answers all three from the bytes. A size
 * check here would duplicate `upload.max_image_bytes` — a config row this app
 * cannot read — and would eventually disagree with it. What the composer does
 * instead is report each file's outcome, so a refused photo is visibly refused
 * rather than silently missing.
 *
 * ## One review per person per entity
 *
 * `REV-1` is explicit and the API's `POST` is an upsert, so this is "write" or
 * "edit" and never "add another". An existing review pre-fills the form.
 */

import { useCallback, useId, useMemo, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Icon, cn } from '@jeiger/ui';
import {
  DEFAULT_RATING_SCALE_MAX,
  REVIEW_TEXT_CEILING,
  type ReviewCriteriaEligibility,
  type ReviewEntityType,
} from '@jeiger/contracts';

import { CSRF_FIELD, CSRF_HEADER } from '@/lib/csrf-field';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { writeReview } from '@/actions/review.actions';
import type { ApiReview } from '@/lib/server/content';
import { FeedStatus } from '@/components/feed/feed-status';
import { glassPanel } from '@/lib/glass';

export interface ReviewComposerProps {
  readonly csrf: string;
  readonly entityType: ReviewEntityType;
  readonly entityId: string;
  /** The viewer's existing review, which this edits. */
  readonly existing: ApiReview | null;
  /** The path to re-render after the write. */
  readonly returnTo: string;
  /** `review.rating_scale_max` when the page has it (the product view does, q1292). */
  readonly scaleMax?: number;
  /**
   * TASK-243h: the golf or bowling criteria this writer's bookings open here.
   * Absent or empty: none are shown.
   */
  readonly criteria?: ReviewCriteriaEligibility;
}

interface UploadOutcome {
  readonly name: string;
  readonly mediaId?: string;
  readonly error?: string;
}

export function ReviewComposer({
  csrf,
  entityType,
  entityId,
  existing,
  scaleMax = DEFAULT_RATING_SCALE_MAX,
  returnTo,
  criteria,
}: ReviewComposerProps): React.JSX.Element {
  const t = useTranslations('reviews.composer');
  const tc = useTranslations('reviews.criteria');
  const criteriaId = useId();
  const offered = useMemo(() => criteria?.criteria ?? [], [criteria]);
  const ratedBefore = new Map((existing?.criteria ?? []).map((rated) => [rated.key, rated.rating]));
  const ratingName = useId();
  const textId = useId();
  const filesId = useId();

  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' }>({
    text: '',
    tone: 'info',
  });
  const [uploads, setUploads] = useState<readonly UploadOutcome[]>([]);
  const [pending, startTransition] = useTransition();

  const files = useRef<HTMLInputElement>(null);

  const submit = useCallback(
    (form: FormData) => {
      startTransition(async () => {
        setStatus({ text: t('saving'), tone: 'info' });
        setUploads([]);

        const base = new FormData();
        base.set(CSRF_FIELD, csrf);
        base.set('entityType', entityType);
        base.set('entityId', entityId);
        base.set('returnTo', returnTo);
        base.set('rating', String(form.get('rating') ?? ''));
        const text = form.get('text');
        if (typeof text === 'string' && text.trim().length > 0) base.set('text', text);
        // TASK-243h: the criteria shown are sent whole (an unrated one is left
        // out), so clearing one clears it.
        if (offered.length > 0) {
          base.set('criteriaShown', '1');
          for (const key of offered) {
            const value = form.get(`criterion.${key}`);
            if (typeof value === 'string' && value.length > 0) {
              base.append('criteria', `${key}:${value}`);
            }
          }
        }

        // Photos already on the review survive an edit: they are re-named in
        // step 3, because `mediaIds` replaces the list rather than appending.
        for (const id of existing?.mediaIds ?? []) base.append('mediaIds', id);

        const written = await writeReview(undefined, base);
        if (!written.ok) {
          setStatus({ text: written.message, tone: 'error' });
          return;
        }

        const chosen = [...(files.current?.files ?? [])];
        if (chosen.length === 0) {
          setStatus({ text: t('saved'), tone: 'info' });
          return;
        }

        setStatus({ text: t('uploading', { count: chosen.length }), tone: 'info' });

        /*
         * Sequential, not `Promise.all`. Each upload is re-encoded server-side
         * (`MED-1` strips EXIF and produces a thumbnail ladder), so five at once
         * is five simultaneous image pipelines for one person — and the failure
         * mode of the parallel version is that a rejected file's error is lost
         * among four successes.
         */
        const outcomes: UploadOutcome[] = [];
        for (const file of chosen) {
          const upload = new FormData();
          upload.set('file', file);
          upload.set('ownerType', 'review');
          upload.set('ownerId', written.data.id);

          try {
            const response = await fetch('/api/media', {
              method: 'POST',
              body: upload,
              /*
               * The token alone, not `mutationHeaders()` — that helper also
               * sets `Content-Type: application/json`, which would override the
               * multipart boundary `fetch` derives from the `FormData` and
               * leave the API unable to parse the upload at all.
               */
              headers: { [CSRF_HEADER]: readCsrfCookie() },
            });
            const payload = (await response.json()) as { id?: string; message?: string };

            outcomes.push(
              response.ok && payload.id !== undefined
                ? { name: file.name, mediaId: payload.id }
                : { name: file.name, error: payload.message ?? t('uploadFailed') },
            );
          } catch {
            outcomes.push({ name: file.name, error: t('uploadFailed') });
          }
        }

        setUploads(outcomes);

        const uploaded = outcomes
          .map((outcome) => outcome.mediaId)
          .filter((id): id is string => id !== undefined);

        if (uploaded.length === 0) {
          setStatus({ text: t('savedWithoutPhotos'), tone: 'error' });
          return;
        }

        /*
         * Step 3: name the ids. The review already exists, so a failure here
         * loses the photos rather than the review — which is the right way
         * round for the person who wrote it.
         *
         * Copied entry by entry: `new FormData(x)` takes an `HTMLFormElement`,
         * not another `FormData`, and passing one silently yields an empty body
         * — which would blank the rating and the text this is meant to preserve.
         */
        const withPhotos = new FormData();
        for (const [name, value] of base) withPhotos.append(name, value);
        for (const id of uploaded) withPhotos.append('mediaIds', id);

        const finished = await writeReview(undefined, withPhotos);
        setStatus(
          finished.ok
            ? { text: t('saved'), tone: 'info' }
            : { text: finished.message, tone: 'error' },
        );
      });
    },
    [csrf, entityId, entityType, existing?.mediaIds, offered, returnTo, t],
  );

  return (
    <form
      action={submit}
      className={glassPanel('flex flex-col gap-4 p-4')}
      aria-label={existing === null ? t('writeHeading') : t('editHeading')}
    >
      <h2 className="type-h3">{existing === null ? t('writeHeading') : t('editHeading')}</h2>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t('ratingLegend')}</legend>

        {/* The same reversed radio row the feed's Rate dialog uses, and for
            the same reason — see `components/feed/rate-dialog.tsx`. */}
        <div className="flex flex-row-reverse justify-end gap-1">
          {Array.from({ length: scaleMax }, (_, index) => {
            const value = scaleMax - index;
            const id = `${ratingName}-${value}`;

            return (
              <span key={value} className="contents">
                <input
                  type="radio"
                  id={id}
                  name="rating"
                  value={value}
                  required
                  defaultChecked={existing?.rating === value}
                  className="peer sr-only"
                />
                <label
                  htmlFor={id}
                  className={cn(
                    'jg-star cursor-pointer rounded-sm p-1 text-border transition-colors',
                    'peer-checked:text-brand hover:text-brand [&:hover~.jg-star]:text-brand',
                    'peer-focus-visible:ring-2 peer-focus-visible:ring-ring',
                    'motion-reduce:transition-none',
                  )}
                >
                  <Icon name="star" className="size-7" fill="currentColor" />
                  <span className="sr-only">{t('star', { value })}</span>
                </label>
              </span>
            );
          })}
        </div>
      </fieldset>

      {offered.length === 0 ? null : (
        <fieldset className="flex flex-col gap-2" data-testid="review-criteria">
          <legend className="text-sm font-medium">{tc('legend')}</legend>
          <p className="text-xs text-foreground-subtle">
            {criteria?.played === true ? tc('playedHint') : tc('serviceHint')}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {offered.map((key) => (
              <div key={key} className="flex items-center justify-between gap-3 text-sm">
                <label htmlFor={`${criteriaId}-${key}`}>{tc(`names.${key}`)}</label>
                <select
                  id={`${criteriaId}-${key}`}
                  name={`criterion.${key}`}
                  defaultValue={String(ratedBefore.get(key) ?? '')}
                  className="rounded-md border border-border bg-surface px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">{tc('unrated')}</option>
                  {Array.from({ length: scaleMax }, (_, index) => index + 1).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </fieldset>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={textId} className="text-sm font-medium">
          {t('textLabel')}
        </label>
        <textarea
          id={textId}
          name="text"
          rows={6}
          maxLength={REVIEW_TEXT_CEILING}
          defaultValue={existing?.text ?? ''}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={filesId} className="text-sm font-medium">
          {t('photosLabel')}
        </label>
        <input
          ref={files}
          id={filesId}
          type="file"
          multiple
          // A hint to the file picker, never a check: the bytes decide, and the
          // API is what reads them.
          accept="image/*"
          className="text-sm"
        />
        <p className="text-xs text-foreground-subtle">{t('photosHint')}</p>
      </div>

      <FeedStatus message={status.text} tone={status.tone} />

      {uploads.length === 0 ? null : (
        <ul className="flex flex-col gap-1 text-xs">
          {uploads.map((outcome) => (
            <li
              key={outcome.name}
              className={outcome.error === undefined ? 'text-foreground-muted' : 'text-danger'}
            >
              {outcome.name}
              {outcome.error === undefined ? ` — ${t('uploaded')}` : ` — ${outcome.error}`}
            </li>
          ))}
        </ul>
      )}

      <Button type="submit" loading={pending} className="self-start">
        {existing === null ? t('submit') : t('update')}
      </Button>
    </form>
  );
}
