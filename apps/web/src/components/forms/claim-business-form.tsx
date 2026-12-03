'use client';
/* oxlint-disable no-await-in-loop -- the uploads are sequential on purpose.
   Each one is a full server-side re-encode (`MED-1` strips EXIF and builds a
   thumbnail ladder), so `Promise.all` would start five image pipelines at once
   for one person — and its failure mode is worse: a rejected file's message is
   lost among the successes. */

/**
 * `BIZ-2` — claiming a listing (feature map §8: "Claim existing, ownership
 * transfer").
 *
 * ## The evidence is uploaded before the claim, and owned by the listing
 *
 * `ClaimBusinessPayloadSchema` carries `evidenceMediaIds`, and media is owned
 * by `(business, <id>)` — so the files are uploaded through `/api/media` first
 * and their ids travel with the submission. The upload order is the reverse of
 * the review composer's, and for the opposite reason: a business already
 * exists, so there is something to own the file from the start.
 *
 * `MediaOwnerRegistry` decides whether this account may attach media to that
 * listing, which for an *unclaimed* one it permits — the whole point is that
 * nobody owns it yet. A claim on a listing somebody else already owns is
 * refused by the submission endpoint, not by the upload.
 *
 * ## Evidence is optional, and a claim without it is weaker
 *
 * The schema allows `max(10)` with no minimum. Whether a bare statement is
 * enough is an administrator's judgement in the claim queue, not this form's —
 * so it asks for documents and does not demand them.
 */

import { useCallback, useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { CSRF_FIELD, CSRF_HEADER } from '@/lib/csrf-field';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { claimBusiness } from '@/actions/business.actions';
import { CsrfField, FormError, FormSuccess } from '@/components/forms/form-parts';
import { FeedStatus } from '@/components/feed/feed-status';

export interface ClaimBusinessFormProps {
  readonly csrf: string;
  readonly businessId: string;
  readonly businessName: string;
}

export function ClaimBusinessForm({
  csrf,
  businessId,
  businessName,
}: ClaimBusinessFormProps): React.JSX.Element {
  const t = useTranslations('business.claim');
  const statementId = useId();
  const filesId = useId();

  const [done, setDone] = useState<false | 'emailed' | 'proven'>(false);
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' }>({
    text: '',
    tone: 'info',
  });
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [pending, startTransition] = useTransition();

  const files = useRef<HTMLInputElement>(null);

  const submit = useCallback(
    (form: FormData) => {
      startTransition(async () => {
        setFailure(undefined);

        const chosen = [...(files.current?.files ?? [])];
        const mediaIds: string[] = [];

        if (chosen.length > 0) {
          setStatus({ text: t('uploading', { count: chosen.length }), tone: 'info' });

          // Sequential, for the reason `ReviewComposer` gives: each upload is a
          // full re-encode server-side, and a rejected file's message is lost
          // among the successes when they race.
          for (const file of chosen) {
            const upload = new FormData();
            upload.set('file', file);
            upload.set('ownerType', 'business');
            upload.set('ownerId', businessId);

            try {
              const response = await fetch('/api/media', {
                method: 'POST',
                body: upload,
                // The token alone: `mutationHeaders()` would set a JSON
                // content type over the multipart boundary.
                headers: { [CSRF_HEADER]: readCsrfCookie() },
              });
              const payload = (await response.json()) as { id?: string };
              if (response.ok && payload.id !== undefined) mediaIds.push(payload.id);
            } catch {
              // Counted by the difference below rather than collected: a claim
              // whose evidence partly failed is still worth submitting, and the
              // submitter is told how much of it landed.
            }
          }

          if (mediaIds.length < chosen.length) {
            setStatus({
              text: t('someUploadsFailed', { uploaded: mediaIds.length, total: chosen.length }),
              tone: 'error',
            });
          }
        }

        const payload = new FormData();
        payload.set(CSRF_FIELD, csrf);
        payload.set('businessId', businessId);
        payload.set('contactEmail', String(form.get('contactEmail') ?? ''));
        payload.set('statement', String(form.get('statement') ?? ''));
        for (const id of mediaIds) payload.append('evidenceMediaIds', id);

        const outcome = await claimBusiness(undefined, payload);
        if (outcome.ok) {
          // TASK-254: no link is sent when the address is the account's own verified one.
          setDone(outcome.data.emailVerifiedAt === null ? 'emailed' : 'proven');
          return;
        }
        setFailure(outcome.message);
      });
    },
    [businessId, csrf, t],
  );

  if (done !== false) {
    return <FormSuccess>{t(done === 'emailed' ? 'submitted' : 'submittedProven')}</FormSuccess>;
  }

  return (
    <form action={submit} className={glassPanel('flex max-w-xl flex-col gap-5 p-5 sm:p-6')}>
      <CsrfField token={csrf} />

      {failure === undefined ? null : (
        <FormError result={{ ok: false, message: failure, fieldErrors: [] }} />
      )}

      <p className="text-sm text-foreground-muted">{t('intro', { name: businessName })}</p>

      <Input
        label={t('contactEmailLabel')}
        name="contactEmail"
        type="email"
        required
        hint={t('contactEmailHint')}
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={statementId} className="text-sm font-medium">
          {t('statementLabel')}
        </label>
        <textarea
          id={statementId}
          name="statement"
          required
          rows={5}
          maxLength={2_000}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={filesId} className="text-sm font-medium">
          {t('evidenceLabel')}
        </label>
        <input ref={files} id={filesId} type="file" multiple accept="image/*" className="text-sm" />
        <p className="text-xs text-foreground-subtle">{t('evidenceHint')}</p>
      </div>

      <FeedStatus message={status.text} tone={status.tone} />

      <Button type="submit" loading={pending} className="self-start">
        {pending ? t('submitting') : t('submit')}
      </Button>
    </form>
  );
}
