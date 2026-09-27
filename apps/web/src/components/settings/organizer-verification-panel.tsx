'use client';

/**
 * Organizer verification (TASK-094b · `VER-2`; feature map §30 row 3
 * "Business/Organizer | Submit"; P70's `/me/verification/organizer`).
 *
 * ## The documents are the organizer's own `verification` media (q436)
 *
 * Each file goes through `/api/media` as `ownerType: 'verification'` owned by
 * the account — the private owner type P70 made for identity evidence, served
 * only through short-TTL signed URLs to its owner and a reviewer — and the
 * action names the ids that came back. The API refuses any id that is not the
 * caller's own verification media (`invalid_documents`), so nothing here
 * decides whose files these are. The media pipeline takes images only, so the
 * picker asks for photos or scans.
 *
 * ## Uploads first, then one dispatch
 *
 * The files are uploaded in the submit handler, then the Server Action is
 * dispatched by React with their ids, so its `redirect()` is an ordinary
 * action navigation. The reference and expiry are held in state and the
 * dispatch happens in a transition from `onSubmit` (P88e): a refusal must not
 * empty what the organizer typed. A file input cannot be refilled, so after a
 * refused submit the ids already uploaded are kept and re-sent — uploading
 * the same scan twice would leave an orphan behind every retry.
 */

import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState } from 'react';
import { Button, Input } from '@jeiger/ui';
import type { OrganizerVerification } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { submitOrganizerVerification } from '@/actions/verification.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';
import { uploadMedia } from '@/lib/client/upload-media';
import { ORGANIZER_DOCUMENTS_MAX } from '@/lib/organizer-verification-view';

export function OrganizerVerificationForm({
  userId,
  csrf,
}: {
  readonly userId: string;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('settings.organizerVerification');
  const [result, dispatch, submitting] = useActionState<
    ActionResult<OrganizerVerification> | undefined,
    FormData
  >(submitOrganizerVerification, IDLE);
  const [reference, setReference] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  /** Ids already uploaded for the files currently chosen, kept across a refused submit. */
  const uploaded = useRef<{ files: readonly File[]; ids: readonly string[] } | null>(null);

  const expiryError = errorFor(result, 'expiresOn') ?? errorFor(result, 'expiresAt');
  const referenceError = errorFor(result, 'reference');

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const picker = form.elements.namedItem('documents');
        const files = Array.from(picker instanceof HTMLInputElement ? (picker.files ?? []) : []);
        data.delete('documents');
        setProblem(undefined);
        if (files.length === 0) {
          setProblem(t('pick'));
          return;
        }
        if (files.length > ORGANIZER_DOCUMENTS_MAX) {
          setProblem(t('tooMany', { max: ORGANIZER_DOCUMENTS_MAX }));
          return;
        }
        void (async () => {
          let ids = sameFiles(uploaded.current?.files, files) ? uploaded.current?.ids : undefined;
          if (ids === undefined) {
            setUploading(true);
            const outcomes = await Promise.all(
              files.map((file) =>
                uploadMedia({
                  file,
                  fileName: file.name,
                  ownerType: 'verification',
                  ownerId: userId,
                }),
              ),
            );
            const failed = outcomes.findIndex((outcome) => !outcome.ok);
            if (failed !== -1) {
              const outcome = outcomes[failed];
              setUploading(false);
              setProblem(
                (outcome?.ok === false ? outcome.message : undefined) ??
                  t('uploadFailed', { name: files[failed]?.name ?? '' }),
              );
              return;
            }
            const next = outcomes.flatMap((outcome) => (outcome.ok ? [outcome.id] : []));
            setUploading(false);
            ids = next;
            uploaded.current = { files, ids };
          }
          for (const id of ids) data.append('documentMediaId', id);
          startTransition(() => dispatch(data));
        })();
      }}
      className="flex flex-col gap-4"
      data-testid="organizer-verification-form"
    >
      <CsrfField token={csrf} />
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor="organizer-documents" className="font-medium">
          {t('documents')}
        </label>
        <input
          id="organizer-documents"
          name="documents"
          type="file"
          accept="image/*"
          multiple
          aria-describedby="organizer-documents-hint"
          onChange={() => {
            uploaded.current = null;
          }}
        />
        <p id="organizer-documents-hint" className="text-foreground-muted">
          {t('documentsHint', { max: ORGANIZER_DOCUMENTS_MAX })}
        </p>
      </div>
      <Input
        name="reference"
        label={t('reference')}
        hint={t('referenceHint')}
        value={reference}
        onChange={(event) => setReference(event.target.value)}
        maxLength={120}
        {...(referenceError === undefined ? {} : { error: referenceError })}
      />
      <Input
        name="expiresOn"
        type="date"
        label={t('expiresOn')}
        hint={t('expiresOnHint')}
        value={expiresOn}
        onChange={(event) => setExpiresOn(event.target.value)}
        {...(expiryError === undefined ? {} : { error: expiryError })}
      />
      {problem === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      <FormError result={result} />
      <Button
        type="submit"
        loading={uploading || submitting}
        className="self-start"
        data-testid="organizer-verification-submit"
      >
        {uploading ? t('uploading') : submitting ? t('sending') : t('submit')}
      </Button>
    </form>
  );
}

function sameFiles(a: readonly File[] | undefined, b: readonly File[]): boolean {
  return (
    a !== undefined &&
    a.length === b.length &&
    a.every(
      (file, index) =>
        file.name === b[index]?.name &&
        file.size === b[index].size &&
        file.lastModified === b[index].lastModified,
    )
  );
}
