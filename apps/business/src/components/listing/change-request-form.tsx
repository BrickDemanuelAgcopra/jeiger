'use client';

/**
 * Feature map §8's five listing-change flows, as one form.
 *
 * ## Why these are not just fields on the listing editor
 *
 * Each one is a *decision* somebody at JEIGER makes. A name change alters what
 * the listing is called everywhere it has ever been linked; a rebrand and a
 * relocation carry §8's "new-listing vs existing" call; a transfer moves
 * ownership of an asset. Feature map §7 and §8 put all five in the Super Admin
 * column, so the business *asks* and the answer arrives later.
 *
 * ## `preferredOutcome` is the business's opinion, not the decision
 *
 * On a rebrand or a relocation the form asks whether the business would rather
 * keep the listing or start a new one. An administrator may decide otherwise,
 * and the two are separate fields precisely so the record keeps the fact that
 * they were asked for one thing and got the other.
 *
 * ## The fields change with the kind, because the payloads do
 *
 * `BusinessSubmissionPayloadSchema` is a discriminated union: a `name_change`
 * has a name and a `relinquish` has a statement. Rendering every field for
 * every kind would produce payloads the union refuses, with the error landing
 * on a field the person cannot see.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import type { BusinessSubmission } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { requestListingChangeAction } from '@/actions/submission.actions';
import { FormMessage } from '@/components/form-message';

type Kind = 'name_change' | 'rebrand' | 'relocation' | 'transfer' | 'relinquish';

export function ChangeRequestForm({
  businessId,
  csrfField,
  readOnly,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly readOnly: boolean;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<BusinessSubmission> | undefined,
    FormData
  >(requestListingChangeAction, IDLE);

  const [kind, setKind] = useState<Kind>('name_change');
  const needsName = kind === 'name_change' || kind === 'rebrand';
  const needsOutcome = kind === 'rebrand' || kind === 'relocation';

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <p className="text-sm text-foreground-muted">{t('changesHint')}</p>

      <fieldset disabled={readOnly} className="space-y-4">
        <Select
          name="kind"
          label={t('kind')}
          value={kind}
          onChange={(value) => setKind(value as Kind)}
          options={[
            { value: 'name_change', label: t('nameChange') },
            { value: 'rebrand', label: t('kindRebrand') },
            { value: 'relocation', label: t('kindRelocation') },
            { value: 'transfer', label: t('kindTransfer') },
            { value: 'relinquish', label: t('kindRelinquish') },
          ]}
        />

        {needsName ? <Input name="name" label={t('nameChangeNew')} required /> : null}

        {kind === 'relocation' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Input name="line1" label={t('line1')} required />
            <Input name="line2" label={t('line2')} />
            <Input name="locality" label={t('locality')} />
            <Input name="region" label={t('region')} />
            <Input name="postalCode" label={t('postalCode')} />
            <Input name="country" label={t('country')} maxLength={2} mono required />
            <Input name="latitude" label={t('latitude')} mono inputMode="decimal" required />
            <Input name="longitude" label={t('longitude')} mono inputMode="decimal" required />
          </div>
        ) : null}

        {kind === 'transfer' ? (
          <Input
            name="toUserId"
            label={t('kindTransfer')}
            mono
            required
            hint="The JEIGER account id the listing moves to. It has to exist already."
          />
        ) : null}

        {needsOutcome ? (
          <Select
            name="preferredOutcome"
            label={t('kind')}
            defaultValue="update_existing"
            options={[
              { value: 'update_existing', label: 'Keep this listing and update it' },
              { value: 'new_listing', label: 'Start a new listing' },
            ]}
          />
        ) : null}

        <label className="block space-y-1.5">
          <span className="type-label block">{t('nameChangeReason')}</span>
          <textarea
            name="statement"
            rows={3}
            /*
             * Required for every kind but `name_change`, where the union marks
             * it `nullish()`. Mirrored here so the browser asks before the
             * round trip rather than after.
             */
            required={kind !== 'name_change'}
            className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground"
          />
        </label>
      </fieldset>

      <FormMessage state={state} success={t('nameChangePending')} />
      {readOnly ? null : (
        <Button type="submit" loading={pending} variant="secondary">
          {t('changesSubmit')}
        </Button>
      )}
      <p className="sr-only">{tApp('saving')}</p>
    </form>
  );
}
