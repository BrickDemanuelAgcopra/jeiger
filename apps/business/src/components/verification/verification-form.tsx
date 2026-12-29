'use client';

/**
 * Business and licence verification (`BIZ-2`, `VER-2`; feature map §7, §30).
 *
 * ## Documents are uploaded before the form is submitted
 *
 * The uploader posts to `POST /api/media`, where the pipeline reads the magic
 * bytes, caps the pixel count and **strips EXIF** — which matters more here
 * than anywhere else in this app, because a photograph of a trade licence taken
 * at home carries the GPS tag of somebody's home. What the form submits is the
 * list of ids.
 *
 * ## The expiry is the document's, not a review deadline
 *
 * The platform sweeps expired verifications and drops the badge, so stating the
 * licence's own expiry is how a business avoids being asked to re-verify at an
 * arbitrary interval. Left empty, the badge does not expire.
 */

import { useActionState, useState, useTransition } from 'react';
import { useTranslations, useFormatter } from 'next-intl';
import type { Verification } from '@jeiger/contracts';
import { Badge, Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { submitVerificationAction } from '@/actions/verification.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { EmptyNotice } from '@/components/panel';

export function VerificationForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('verification');
  const [state, action, pending] = useActionState<
    ActionResult<{ verificationId: string }> | undefined,
    FormData
  >(submitVerificationAction, IDLE);
  const [documents, setDocuments] = useState<readonly string[]>([]);
  const [kind, setKind] = useState<string>('business');
  const fieldError = (path: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((entry) => entry.path === path)?.message;
  const [, startTransition] = useTransition();

  /*
   * Dispatched from onSubmit so a refusal keeps the reference and dates that
   * were typed (React resets a `<form action>` after every answer).
   */
  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };

  return (
    <form action={action} onSubmit={submit} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      {documents.map((id) => (
        <input key={id} type="hidden" name="documentMediaIds" value={id} />
      ))}

      <Select
        name="kind"
        label={t('kind')}
        value={kind}
        onChange={setKind}
        /*
         * Two of the catalogue's three. `organizer` verifies a *person* running
         * groups and its subject is a user rather than a business, so a
         * listing's verification screen has nothing to do with it.
         */
        options={[
          { value: 'business', label: t('kinds.business') },
          { value: 'license', label: t('kinds.license') },
        ]}
      />

      {/*
       * TASK-327 · `PAGE-2`. A licence is fields, not only a file: what it
       * permits, who issued it, where it is valid, its number and the day it
       * runs out. They are what a reviewer checks against the document and
       * what a customer sees behind the badge.
       */}
      {kind === 'license' ? (
        <fieldset className="space-y-4" data-testid="licence-fields">
          <legend className="text-sm text-foreground-muted">{t('licence.hint')}</legend>
          <Input
            name="trade"
            label={t('licence.trade')}
            maxLength={120}
            {...(fieldError('trade') === undefined ? {} : { error: fieldError('trade') })}
          />
          <Input
            name="issuingAuthority"
            label={t('licence.issuingAuthority')}
            maxLength={160}
            {...(fieldError('issuingAuthority') === undefined
              ? {}
              : { error: fieldError('issuingAuthority') })}
          />
          <Input
            name="region"
            label={t('licence.region')}
            maxLength={120}
            {...(fieldError('region') === undefined ? {} : { error: fieldError('region') })}
          />
        </fieldset>
      ) : null}

      <Input
        name="reference"
        label={kind === 'license' ? t('licence.number') : t('reference')}
        mono
        {...(fieldError('reference') === undefined ? {} : { error: fieldError('reference') })}
      />
      <Input
        name="expiresAt"
        type="date"
        label={t('expiresAt')}
        {...(fieldError('expiresAt') === undefined ? {} : { error: fieldError('expiresAt') })}
      />

      <MediaUploader
        ownerType="business"
        ownerId={businessId}
        label={t('documents')}
        accept="image/*,application/pdf"
        onUploaded={(media) => setDocuments((current) => [...current, media.id])}
      />
      <p className="text-sm text-foreground-muted">
        {documents.length === 0
          ? t('documentsNeeded')
          : t('documentsAdded', { count: documents.length })}
      </p>

      <FormMessage state={state} success={t('statuses.pending')} />
      <Button type="submit" loading={pending} disabled={documents.length === 0}>
        {t('submit')}
      </Button>
    </form>
  );
}

export function VerificationList({
  rows,
}: {
  readonly rows: readonly Verification[];
}): React.JSX.Element {
  const t = useTranslations('verification');
  const format = useFormatter();

  if (rows.length === 0) return <EmptyNotice>{t('empty')}</EmptyNotice>;

  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
          <span>
            {t(`kinds.${row.kind}`)} · {format.dateTime(new Date(row.createdAt), 'short')}
            {row.expiresAt === null
              ? ''
              : ` · ${t('expiresAt')} ${format.dateTime(new Date(row.expiresAt), 'short')}`}
          </span>
          <Badge size="sm">{t(`statuses.${row.status}`)}</Badge>
        </li>
      ))}
    </ul>
  );
}
