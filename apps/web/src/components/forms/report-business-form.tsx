'use client';

/**
 * `BIZ-7` — "Suggested edits, duplicate/fraud reports" (feature map §8).
 *
 * ## Three payloads, one endpoint, and the queue is not the reporter's choice
 *
 * `POST /businesses/:id/reports` takes a duplicate report, a fraud report or a
 * suggested edit. Which moderation queue it lands in is **derived from the
 * kind** — `reportQueueOf` in `@jeiger/contracts` — and the API's own header
 * says why that is not offered as a field: "otherwise a spammer would choose
 * the shorter one". This form therefore has no queue control, only a kind.
 *
 * ## A suggested edit proposes the fields it fills in, and no others
 *
 * `BusinessReportPayloadSchema` carries `changes: BusinessWrite`, which is "the
 * same shape a `PATCH` would take — so an administrator working the edit-review
 * queue can apply it rather than retype it". An empty field therefore means
 * "no opinion" and is omitted, rather than being sent as a proposal to blank
 * that column.
 *
 * ## Without JavaScript it still submits, and it submits one kind
 *
 * A `<form action={serverAction}>`, so the post works with scripting off. What
 * needs script is only the *reveal*: the radio group swaps which fields are
 * shown, and without it the form renders the section it starts on — a suggested
 * edit, which is the common case and the harmless one. Somebody reporting fraud
 * from a restricted browser is worse served, and that is recorded rather than
 * papered over: the alternative is rendering all three sections at once, which
 * is three sets of required fields nobody can satisfy simultaneously.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { BUSINESS_REPORT_KINDS, type BusinessReportKind } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { reportBusiness } from '@/actions/business.actions';
import { CsrfField, FormError, FormSuccess } from '@/components/forms/form-parts';

export interface ReportBusinessFormProps {
  readonly csrf: string;
  readonly businessId: string;
  readonly businessName: string;
  /** Pre-fills a suggested edit with what the listing says now. */
  readonly current: {
    readonly name: string;
    readonly phone: string | null;
    readonly website: string | null;
  };
}

export function ReportBusinessForm({
  csrf,
  businessId,
  businessName,
  current,
}: ReportBusinessFormProps): React.JSX.Element {
  const t = useTranslations('business.report');
  const groupId = useId();

  const [kind, setKind] = useState<BusinessReportKind>('suggested_edit');
  const [result, formAction, pending] = useActionState(reportBusiness, undefined);

  if (result?.ok === true) {
    return <FormSuccess>{t('sent')}</FormSuccess>;
  }

  return (
    <form action={formAction} className={glassPanel('flex max-w-xl flex-col gap-5 p-5 sm:p-6')}>
      <CsrfField token={csrf} />
      <input type="hidden" name="businessId" value={businessId} />

      <FormError result={result} />

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t('kindLegend', { name: businessName })}</legend>

        {BUSINESS_REPORT_KINDS.map((option) => (
          <label key={option} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="kind"
              value={option}
              defaultChecked={option === 'suggested_edit'}
              onChange={() => setKind(option)}
            />
            {t(`kind.${option}`)}
          </label>
        ))}
      </fieldset>

      {kind === 'duplicate' ? (
        <div className="flex flex-col gap-3">
          <Input
            label={t('duplicateOfLabel')}
            name="duplicateOfId"
            required
            hint={t('duplicateOfHint')}
          />
          <Input label={t('noteLabel')} name="note" />
        </div>
      ) : null}

      {kind === 'fraud' ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${groupId}-reason`} className="text-sm font-medium">
            {t('fraudReasonLabel')}
          </label>
          <textarea
            id={`${groupId}-reason`}
            name="reason"
            required
            rows={4}
            maxLength={2_000}
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      ) : null}

      {kind === 'suggested_edit' ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-foreground-muted">{t('editHint')}</p>
          <Input label={t('nameLabel')} name="name" defaultValue={current.name} />
          <Input label={t('phoneLabel')} name="phone" defaultValue={current.phone ?? ''} />
          <Input
            label={t('websiteLabel')}
            name="website"
            type="url"
            defaultValue={current.website ?? ''}
          />
          <Input label={t('line1Label')} name="line1" />
          <Input label={t('cityLabel')} name="city" />
          <Input label={t('noteLabel')} name="note" />
        </div>
      ) : null}

      <Button type="submit" loading={pending} className="self-start">
        {pending ? t('sending') : t('submit')}
      </Button>
    </form>
  );
}
