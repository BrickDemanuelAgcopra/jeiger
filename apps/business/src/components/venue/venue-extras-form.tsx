'use client';

/**
 * An offer's priced extras — TASK-243d (`RST-6`, `RST-7`; ADR-181 §5).
 *
 * The venue lists what it sells beside the offer (a golf cart, bowling shoes,
 * rental clubs), how each is charged — per item, or per person with the people
 * one item serves — its price, and how many exist. An organizer's instant hold
 * then takes them for the slot while stock lasts, and they become lines of the
 * facility payment. Handedness is two extras, each with its own stock.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import { VENUE_EXTRA_CHARGES, type VenueExtra, type VenueExtrasView } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setVenueExtrasAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import { EXTRA_CONTROL, EXTRA_COUNT } from '@/lib/venue-extras-form';
import { priceText } from '@/lib/venue-form';

/** Empty rows drawn under the saved ones, for new extras. */
const BLANK_ROWS = 2;

export function VenueExtrasForm({
  businessId,
  view,
  csrfField,
}: {
  readonly businessId: string;
  readonly view: VenueExtrasView;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.extras');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    setVenueExtrasAction,
    IDLE,
  );
  const errorOf = (name: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((error) => error.path === name)?.message;
  const rows: (VenueExtra | null)[] = [
    ...view.extras,
    ...Array.from({ length: BLANK_ROWS }, () => null),
  ];
  const currency = view.currency;

  return (
    <form
      action={action}
      onSubmit={submitWithoutReset(action)}
      className="space-y-4"
      data-testid={`venue-extras-${view.venueTypeId}`}
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="venueTypeId" value={view.venueTypeId} />
      <input type="hidden" name={EXTRA_COUNT} value={String(rows.length)} />
      <p className="text-sm text-foreground-muted">
        {view.extras.length === 0 ? t('none') : t('removeHint')}
      </p>
      {rows.map((extra, row) => (
        <fieldset
          key={extra?.id ?? `new-${String(row)}`}
          className="grid items-end gap-3 border-t border-border pt-3 sm:grid-cols-6"
        >
          <legend className="sr-only">
            {extra === null ? t('newRow') : t('row', { name: extra.name })}
          </legend>
          {extra === null ? null : (
            <input type="hidden" name={EXTRA_CONTROL.id(row)} value={extra.id} />
          )}
          <Input
            name={EXTRA_CONTROL.name(row)}
            label={t('name')}
            defaultValue={extra?.name ?? ''}
            maxLength={60}
            error={errorOf(EXTRA_CONTROL.name(row))}
            containerClassName="sm:col-span-2"
          />
          <Select
            name={EXTRA_CONTROL.charge(row)}
            label={t('charge')}
            defaultValue={extra?.charge ?? 'per_item'}
            options={VENUE_EXTRA_CHARGES.map((charge) => ({
              value: charge,
              label: t(`chargeOption.${charge}`),
            }))}
          />
          <Input
            name={EXTRA_CONTROL.price(row)}
            label={t('price', { currency: currency ?? '' })}
            hint={currency === null ? t('noCurrency') : undefined}
            defaultValue={extra === null ? '' : priceText(extra.priceMinor, currency)}
            error={errorOf(EXTRA_CONTROL.price(row))}
            inputMode="decimal"
          />
          <Input
            name={EXTRA_CONTROL.persons(row)}
            type="number"
            min={1}
            max={8}
            label={t('persons')}
            hint={t('personsHint')}
            defaultValue={extra?.personsPerItem ?? ''}
            error={errorOf(EXTRA_CONTROL.persons(row))}
          />
          <Input
            name={EXTRA_CONTROL.stock(row)}
            type="number"
            min={0}
            max={999}
            label={t('stock')}
            hint={t('stockHint')}
            defaultValue={extra?.stock ?? ''}
            error={errorOf(EXTRA_CONTROL.stock(row))}
          />
          <Checkbox
            name={EXTRA_CONTROL.active(row)}
            defaultChecked={extra?.active ?? true}
            label={t('active')}
          />
        </fieldset>
      ))}
      {errorOf(EXTRA_COUNT) === undefined ? null : (
        <p className="text-sm text-danger">{errorOf(EXTRA_COUNT)}</p>
      )}
      <FormMessage state={state} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {tApp('save')}
      </Button>
    </form>
  );
}
