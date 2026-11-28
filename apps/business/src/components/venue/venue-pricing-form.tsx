'use client';

/**
 * An offer's day-and-time rates and demand tiers — TASK-243p (`RST-6`,
 * `RST-7`, `MON-3`; PRD §12 q1465–q1469).
 *
 * Rates price one unit for one hour inside a window of the venue's own local
 * time on the days ticked (a Friday evening, a weekday morning); every minute
 * no rate covers costs the offer's single price. Demand pricing, when ticked,
 * multiplies the price by the tier the slot's occupancy reaches — clamped by
 * the platform's floor and maximum, which the form states. Bookings keep the
 * price they were held at.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input } from '@jeiger/ui';
import type { VenueDemandTier, VenueOfferPricing, VenueRate } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setVenuePricingAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import { priceText } from '@/lib/venue-form';
import {
  DEMAND_ON,
  RATE_CONTROL,
  RATE_COUNT,
  RATE_DAYS,
  TIER_CONTROL,
  TIER_COUNT,
} from '@/lib/venue-pricing-form';

/** Empty rows drawn under the saved ones, for new rates and tiers. */
const BLANK_ROWS = 2;

const percent = (bp: number): string => String(Math.round(bp / 100));

export function VenuePricingForm({
  businessId,
  view,
  csrfField,
}: {
  readonly businessId: string;
  readonly view: VenueOfferPricing;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.dynamicPricing');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    setVenuePricingAction,
    IDLE,
  );
  const errorOf = (name: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((error) => error.path === name)?.message;
  /** Refusals no box holds: the API's (`rates`, `rates.1.from`) and the lists' own. */
  const unplaced =
    state === undefined || state.ok
      ? []
      : state.fieldErrors.filter(
          (error) =>
            error.path === RATE_COUNT ||
            error.path === TIER_COUNT ||
            error.path.startsWith('rates') ||
            error.path.startsWith('demand'),
        );
  const rates: (VenueRate | null)[] = [
    ...view.rates,
    ...Array.from({ length: BLANK_ROWS }, () => null),
  ];
  const tiers: (VenueDemandTier | null)[] = [
    ...(view.demand?.tiers ?? []),
    ...Array.from({ length: BLANK_ROWS }, () => null),
  ];
  const { currency } = view;

  return (
    <form
      action={action}
      onSubmit={submitWithoutReset(action)}
      className="space-y-4"
      data-testid={`venue-pricing-${view.venueTypeId}`}
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="venueTypeId" value={view.venueTypeId} />
      <input type="hidden" name={RATE_COUNT} value={String(rates.length)} />
      <input type="hidden" name={TIER_COUNT} value={String(tiers.length)} />
      <p className="text-sm text-foreground-muted">
        {view.unitPriceMinor === null
          ? t('noBasePrice')
          : t('basePrice', {
              price: `${priceText(view.unitPriceMinor, currency)} ${currency ?? ''}`.trim(),
            })}{' '}
        {view.timezone === null ? t('noTimezone') : t('timezone', { zone: view.timezone })}
      </p>
      <h3 className="type-label">{t('ratesHeading')}</h3>
      <p className="text-sm text-foreground-muted">{t('ratesHint')}</p>
      {rates.map((rate, row) => (
        <fieldset
          key={`rate-${String(row)}`}
          className="grid items-end gap-3 border-t border-border pt-3 sm:grid-cols-4"
        >
          <legend className="sr-only">
            {rate === null ? t('newRate') : t('rate', { number: row + 1 })}
          </legend>
          <fieldset className="sm:col-span-4">
            <legend className="mb-1 text-sm">{t('days')}</legend>
            <div className="flex flex-wrap gap-3">
              {RATE_DAYS.map((day) => (
                <Checkbox
                  key={day}
                  name={RATE_CONTROL.day(row, day)}
                  defaultChecked={rate?.days.includes(day) ?? false}
                  label={t(`day.${String(day)}`)}
                />
              ))}
            </div>
            {errorOf(RATE_CONTROL.days(row)) === undefined ? null : (
              <p className="text-sm text-danger">{errorOf(RATE_CONTROL.days(row))}</p>
            )}
          </fieldset>
          <Input
            name={RATE_CONTROL.from(row)}
            type="time"
            label={t('from')}
            defaultValue={rate?.from ?? ''}
            error={errorOf(RATE_CONTROL.from(row))}
          />
          <Input
            name={RATE_CONTROL.to(row)}
            label={t('to')}
            hint={t('toHint')}
            defaultValue={rate?.to ?? ''}
            placeholder="22:00"
            error={errorOf(RATE_CONTROL.to(row))}
          />
          <Input
            name={RATE_CONTROL.price(row)}
            label={t('price', { currency: currency ?? '' })}
            defaultValue={rate === null ? '' : priceText(rate.priceMinor, currency)}
            error={errorOf(RATE_CONTROL.price(row))}
            inputMode="decimal"
            containerClassName="sm:col-span-2"
          />
        </fieldset>
      ))}
      <h3 className="type-label">{t('demandHeading')}</h3>
      <Checkbox
        name={DEMAND_ON}
        defaultChecked={view.demand !== null}
        label={t('demandOn')}
        description={t('demandHint', {
          floor: percent(view.demandFloorBp),
          max: percent(view.demandMaxBp),
        })}
      />
      {tiers.map((tier, row) => (
        <fieldset
          key={`tier-${String(row)}`}
          className="grid items-end gap-3 border-t border-border pt-3 sm:grid-cols-2"
        >
          <legend className="sr-only">
            {tier === null ? t('newTier') : t('tier', { number: row + 1 })}
          </legend>
          <Input
            name={TIER_CONTROL.from(row)}
            type="number"
            min={0}
            max={100}
            label={t('tierFrom')}
            defaultValue={tier?.fromOccupancyPct ?? ''}
            error={errorOf(TIER_CONTROL.from(row))}
          />
          <Input
            name={TIER_CONTROL.multiplier(row)}
            type="number"
            min={1}
            max={1000}
            label={t('tierMultiplier')}
            hint={t('tierMultiplierHint')}
            defaultValue={tier === null ? '' : percent(tier.multiplierBp)}
            error={errorOf(TIER_CONTROL.multiplier(row))}
          />
        </fieldset>
      ))}
      {unplaced.length === 0 ? null : (
        <ul className="list-disc pl-5 text-sm text-danger">
          {unplaced.map((error) => (
            <li key={`${error.path}:${error.code}`}>{error.message}</li>
          ))}
        </ul>
      )}
      <FormMessage state={state} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {tApp('save')}
      </Button>
    </form>
  );
}
