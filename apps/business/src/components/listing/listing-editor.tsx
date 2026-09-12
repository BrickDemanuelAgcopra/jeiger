'use client';

/**
 * The `BIZ-1` listing editor, as four independent forms.
 *
 * ## Four forms, not one
 *
 * Identity, contact, trading details and the owner block each post on their
 * own. One form would mean one save button for forty fields, one `pending`
 * state, and — the reason that actually matters — a `PATCH` carrying every
 * field on every save, which turns "I fixed a typo in the phone number" into a
 * write that could clobber a colleague's edit to the description.
 *
 * `parseListingForm` reads this: a field the form did not carry is left alone,
 * and a field carrying an empty string is cleared. Each form below therefore
 * submits its own section and nothing else.
 *
 * ## The name is read-only here
 *
 * Feature map §7 puts "Approve name changes" in the Super Admin column, so the
 * input is disabled and the sentence beside it points at the request form. A
 * name field that looked editable and silently did nothing would be worse than
 * one that says why it does not.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveListingAction } from '@/actions/listing.actions';
import { FormMessage } from '@/components/form-message';
import type { BusinessDetail } from '@/lib/server/business';

export function ListingEditor({
  businessId,
  detail,
  csrfField,
  readOnly,
}: {
  readonly businessId: string;
  readonly detail: BusinessDetail;
  readonly csrfField: React.ReactNode;
  /** True for a member who may read the section and not write it. */
  readonly readOnly: boolean;
}): React.JSX.Element {
  const t = useTranslations('listing');
  const address = (detail.address ?? {}) as Record<string, string | null | undefined>;
  const owner = (detail.meetTheOwner ?? {}) as Record<string, string | null | undefined>;
  const pin = (detail.coordinates ?? {}) as { latitude?: number; longitude?: number };

  return (
    <div className="space-y-8">
      <Section
        businessId={businessId}
        csrfField={csrfField}
        readOnly={readOnly}
        title={t('identity')}
      >
        <Input label={t('name')} defaultValue={detail.name} disabled hint={t('nameLocked')} />
        <Textarea name="description" label={t('description')} defaultValue={detail.description} />
        <Textarea
          name="specialties"
          label={t('specialties')}
          hint={t('specialtiesHint')}
          defaultValue={detail.specialties.join('\n')}
        />
        <Textarea name="history" label={t('history')} defaultValue={detail.history} />
      </Section>

      <Section
        businessId={businessId}
        csrfField={csrfField}
        readOnly={readOnly}
        title={t('contact')}
      >
        <Input name="line1" label={t('line1')} defaultValue={address['line1'] ?? ''} />
        <Input name="line2" label={t('line2')} defaultValue={address['line2'] ?? ''} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input name="locality" label={t('locality')} defaultValue={address['locality'] ?? ''} />
          <Input name="region" label={t('region')} defaultValue={address['region'] ?? ''} />
          <Input
            name="postalCode"
            label={t('postalCode')}
            defaultValue={address['postalCode'] ?? ''}
          />
          <Input
            name="country"
            label={t('country')}
            maxLength={2}
            mono
            defaultValue={address['country'] ?? ''}
          />
        </div>
        {/*
         * The pin as two numbers rather than a map. A draggable map needs a
         * tile provider and a key this deployment may not have, and the
         * platform validates the pin anyway — `validateBusinessCoordinates`
         * refuses Null Island and a point outside the named location. PRD §12
         * carries the map picker.
         */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            name="latitude"
            label={t('latitude')}
            mono
            inputMode="decimal"
            defaultValue={pin.latitude ?? ''}
          />
          <Input
            name="longitude"
            label={t('longitude')}
            mono
            inputMode="decimal"
            defaultValue={pin.longitude ?? ''}
          />
        </div>
        <Input name="phone" label={t('phone')} defaultValue={detail.phone ?? ''} />
        <Input name="website" label={t('website')} type="url" defaultValue={detail.website ?? ''} />
        <Input name="email" label={t('email')} type="email" defaultValue={detail.email ?? ''} />
      </Section>

      <Section
        businessId={businessId}
        csrfField={csrfField}
        readOnly={readOnly}
        title={t('trading')}
      >
        <Select
          name="priceLevel"
          label={t('priceLevel')}
          defaultValue={detail.priceLevel === null ? '' : String(detail.priceLevel)}
          options={[
            { value: '', label: '—' },
            { value: '1', label: '$' },
            { value: '2', label: '$$' },
            { value: '3', label: '$$$' },
            { value: '4', label: '$$$$' },
          ]}
        />
        <Input
          name="yearsInBusiness"
          label={t('yearsInBusiness')}
          inputMode="numeric"
          defaultValue={detail.yearsInBusiness ?? ''}
        />
      </Section>

      <Section businessId={businessId} csrfField={csrfField} readOnly={readOnly} title={t('owner')}>
        <Input name="ownerName" label={t('ownerName')} defaultValue={owner['name'] ?? ''} />
        <Input name="ownerRole" label={t('ownerRole')} defaultValue={owner['role'] ?? ''} />
        <Textarea name="ownerBio" label={t('ownerBio')} defaultValue={owner['bio'] ?? null} />
      </Section>
    </div>
  );
}

/**
 * One independently-saved block.
 *
 * Its own `useActionState`, so a failure in the contact block does not show a
 * red message under the description — which is the sort of thing that makes
 * somebody re-type a field that was fine.
 */
function Section({
  businessId,
  csrfField,
  readOnly,
  title,
  children,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly readOnly: boolean;
  readonly title: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(saveListingAction, IDLE);

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <h2 className="type-h4">{title}</h2>
      <fieldset disabled={readOnly} className="space-y-4">
        {children}
      </fieldset>
      <FormMessage state={state} success={t('saved')} />
      {readOnly ? null : (
        <Button type="submit" loading={pending}>
          {t('save')}
        </Button>
      )}
    </form>
  );
}

/**
 * A labelled textarea.
 *
 * `@jeiger/ui` has no `Textarea` — the design kit never needed one — so this is
 * the local equivalent, wired the same way `Input` is: the label is associated
 * by `htmlFor`, which is the half that matters.
 */
function Textarea({
  name,
  label,
  hint,
  defaultValue,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly defaultValue: string | null;
}): React.JSX.Element {
  const id = `field-${name}`;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="type-label block">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={4}
        defaultValue={defaultValue ?? ''}
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground"
      />
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="text-xs text-foreground-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
