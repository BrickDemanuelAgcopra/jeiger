'use client';

/**
 * Photo and ID verification (P72 · `VER-1`; feature map §30; P70's API).
 *
 * ## What is shown comes from `GET /me/verification`
 *
 * Per kind: whether it is offered here (`available`, the kind's flag), whether
 * the badge is held, the latest attempt and — when a new one cannot start —
 * why (`blockedReason`) and when the window reopens (`retryAt`). A rejection is
 * said with `VERIFICATION_REJECTION_MESSAGES`, the same table the notice uses,
 * so the screen and the inbox cannot word one refusal two ways.
 *
 * ## The selfie
 *
 * Taken with the device camera where there is one (`capture="user"`), uploaded
 * through `/api/media` as `verification` media owned by the person, then named
 * to `POST /me/verification/photo`. A reviewer decides it (no automatic
 * comparison until a vendor and thresholds are chosen, PRD §12 q408).
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { VERIFICATION_REJECTION_MESSAGES, type MyVerification } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { startIdVerification, startPhotoVerification } from '@/actions/verification.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { uploadMedia } from '@/lib/client/upload-media';
import { CSRF_FIELD } from '@/lib/csrf-field';

type Kind = MyVerification['photo'] | MyVerification['id'];

export function VerificationPanel({
  view,
  userId,
  csrf,
}: {
  readonly view: MyVerification;
  readonly userId: string;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('settings.verification');

  const [uploadError, setUploadError] = useState<string | undefined>(undefined);
  const [photoResult, photoAction, photoPending] = useActionState(
    async (previous: ActionResult<unknown> | undefined, form: FormData) => {
      setUploadError(undefined);
      const file = form.get('selfie');
      if (!(file instanceof File) || file.size === 0) {
        setUploadError(t('photo.pick'));
        return previous;
      }
      const uploaded = await uploadMedia({
        file,
        fileName: file.name,
        ownerType: 'verification',
        ownerId: userId,
      });
      if (!uploaded.ok) {
        setUploadError(uploaded.message ?? t('photo.uploadFailed'));
        return previous;
      }
      const next = new FormData();
      next.set(CSRF_FIELD, String(form.get(CSRF_FIELD) ?? ''));
      next.set('selfieMediaId', uploaded.id);
      return startPhotoVerification(undefined, next);
    },
    undefined,
  );

  const [idResult, idAction, idPending] = useActionState(startIdVerification, undefined);

  return (
    <div className="flex flex-col gap-8">
      <section
        aria-labelledby="photo-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="photo-heading" className="type-h3">
          {t('photo.heading')}
        </h2>
        <p className="type-body-sm text-foreground-muted">{t('photo.explain')}</p>
        {view.photo.requiredForDateMode ? (
          <p className="type-body-sm font-semibold">{t('photo.required')}</p>
        ) : null}
        <KindStatus kind={view.photo} />

        {photoResult?.ok === true ? (
          <output className="text-sm">{t('photo.submitted')}</output>
        ) : view.photo.canStart ? (
          <form action={photoAction} className="flex flex-col gap-2">
            <CsrfField token={csrf} />
            <label className="flex flex-col gap-1 text-sm">
              {t('photo.label')}
              <input name="selfie" type="file" accept="image/*" capture="user" required />
            </label>
            {uploadError === undefined ? null : (
              <p role="alert" className="text-sm">
                {uploadError}
              </p>
            )}
            <FormError result={photoResult} />
            <Button type="submit" disabled={photoPending} className="self-start">
              {photoPending ? t('sending') : t('photo.submit')}
            </Button>
          </form>
        ) : null}
      </section>

      <section
        aria-labelledby="id-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="id-heading" className="type-h3">
          {t('id.heading')}
        </h2>
        <p className="type-body-sm text-foreground-muted">{t('id.explain')}</p>
        <KindStatus kind={view.id} />

        {idResult?.ok === true ? (
          <p className="text-sm">
            {t('id.continue')}{' '}
            <a
              href={idResult.data.url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2"
            >
              {t('id.open')}
            </a>
          </p>
        ) : view.id.canStart && view.id.acceptedDocuments.length > 0 ? (
          <form action={idAction} className="flex flex-wrap items-end gap-3">
            <CsrfField token={csrf} />
            <label className="flex flex-col gap-1 text-sm">
              {t('id.document')}
              <select
                name="documentType"
                required
                defaultValue=""
                className="rounded-input border border-border bg-surface-sunken px-2 py-1"
              >
                <option value="" disabled>
                  {t('id.choose')}
                </option>
                {view.id.acceptedDocuments.map((type) => (
                  <option key={type} value={type}>
                    {t(`id.documents.${type}`)}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" disabled={idPending}>
              {idPending ? t('sending') : t('id.start')}
            </Button>
          </form>
        ) : null}
        <FormError result={idResult} />
      </section>
    </div>
  );
}

function KindStatus({ kind }: { readonly kind: Kind }): React.JSX.Element {
  const t = useTranslations('settings.verification');

  if (!kind.available) return <p className="text-sm">{t('unavailable')}</p>;
  if (kind.verified) {
    return (
      <p className="text-sm font-semibold" data-testid="verified">
        {t('verified')}
      </p>
    );
  }

  const latest = kind.latest;
  return (
    <div className="flex flex-col gap-1 text-sm">
      {latest === null ? null : (
        <p>
          {t(`status.${latest.status}`)}
          {latest.rejectionCode === null
            ? null
            : ` ${VERIFICATION_REJECTION_MESSAGES[latest.rejectionCode]}`}
        </p>
      )}
      {kind.blockedReason === null || kind.blockedReason === 'already_verified' ? null : (
        <p className="text-foreground-muted">
          {kind.retryAt === null
            ? t(`blocked.${kind.blockedReason}`)
            : t('blocked.retryAt', { at: new Date(kind.retryAt) })}
        </p>
      )}
    </div>
  );
}
