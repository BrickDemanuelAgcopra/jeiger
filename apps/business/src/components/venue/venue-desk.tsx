'use client';

/**
 * The venue's desk over its courts — TASK-284, TASK-285 and TASK-287
 * (`BIZ-11`; PRD §12 q1498, after OpenCourt's partner console and The Halo
 * Hub, read 2026-12-12):
 *
 * - **Court details**: each court's sports, indoor or not, VIP or regular and
 *   surface, shown to organizers above the calendar's columns.
 * - **Your own hours**: blocks the venue keeps on its courts (blocked,
 *   coaching, open play, tournament), which no organizer can book; hours
 *   already booked are refused, never taken back.
 * - **Promo codes**: a percentage or an amount off the courts, typed by an
 *   organizer when holding; stopping a code keeps what bookings took.
 */

import { useActionState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Checkbox, formatMoney, Input, Select } from '@jeiger/ui';
import {
  VENUE_BLOCK_KINDS,
  type VenueBlock,
  type VenuePromo,
  type VenueUnit,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  createVenueBlockAction,
  createVenuePromoAction,
  deleteVenueBlockAction,
  setVenuePromoStatusAction,
  setVenueUnitDetailsAction,
} from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';

function errorOf(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

/* ------------------------------------------------------------ court details */

export function VenueUnitDetailsForm({
  businessId,
  unit,
  csrfField,
}: {
  readonly businessId: string;
  readonly unit: VenueUnit;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.desk.units');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    setVenueUnitDetailsAction,
    IDLE,
  );
  const details = unit.details ?? null;
  return (
    <form
      action={action}
      onSubmit={submitWithoutReset(action)}
      className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-5"
      data-testid="venue-unit-details"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="unitId" value={unit.id} />
      <p className="text-sm font-medium sm:col-span-5">{unit.label}</p>
      <Input
        name="sports"
        label={t('sports')}
        hint={t('sportsHint')}
        defaultValue={details?.sports.join(', ') ?? ''}
        maxLength={200}
      />
      <Select
        name="indoor"
        label={t('indoor')}
        defaultValue={details?.indoor === true ? 'yes' : details?.indoor === false ? 'no' : ''}
        options={[
          { value: '', label: t('indoorUnsaid') },
          { value: 'yes', label: t('indoorYes') },
          { value: 'no', label: t('indoorNo') },
        ]}
      />
      <Select
        name="tier"
        label={t('tier')}
        defaultValue={details?.tier ?? 'regular'}
        options={[
          { value: 'regular', label: t('tierRegular') },
          { value: 'vip', label: t('tierVip') },
        ]}
      />
      <Input
        name="surface"
        label={t('surface')}
        defaultValue={details?.surface ?? ''}
        maxLength={40}
      />
      <div className="flex flex-col justify-end gap-1">
        <FormMessage state={state} success={tApp('saved')} />
        <Button type="submit" loading={pending} variant="secondary">
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/* --------------------------------------------------------- the venue's hours */

export function VenueBlocksPanel({
  businessId,
  blocks,
  types,
  units,
  timezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly blocks: readonly VenueBlock[];
  readonly types: readonly { readonly id: string; readonly name: string }[];
  readonly units: readonly VenueUnit[];
  readonly timezone: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.desk.blocks');
  const locale = useLocale();
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    createVenueBlockAction,
    IDLE,
  );
  const span = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const labelOf = new Map(units.map((unit) => [unit.id, unit.label]));
  const active = units.filter((unit) => unit.status === 'active');
  return (
    <div className="flex flex-col gap-4">
      {blocks.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="venue-blocks">
          {blocks.map((block) => (
            <li
              key={block.id}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <span>
                <strong>{t(`kind.${block.kind}`)}</strong> ·{' '}
                {block.unitIds.map((id) => labelOf.get(id) ?? t('aCourt')).join(', ')} ·{' '}
                {span.formatRange(new Date(block.start), new Date(block.end))}
                {block.note === null ? null : ` · ${block.note}`}
              </span>
              <RemoveBlock businessId={businessId} blockId={block.id} csrfField={csrfField} />
            </li>
          ))}
        </ul>
      )}
      <form
        action={action}
        onSubmit={submitWithoutReset(action)}
        className="flex flex-col gap-3"
        data-testid="venue-block-form"
      >
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <p className="text-sm font-medium">{t('add')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            name="venueTypeId"
            label={t('type')}
            options={types.map((type) => ({ value: type.id, label: type.name }))}
          />
          <Select
            name="kind"
            label={t('kindLabel')}
            options={VENUE_BLOCK_KINDS.map((kind) => ({ value: kind, label: t(`kind.${kind}`) }))}
          />
        </div>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="text-sm">{t('courts')}</legend>
          {active.map((unit) => (
            <Checkbox key={unit.id} name="unitId" value={unit.id} label={unit.label} />
          ))}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-4">
          <Input
            name="date"
            type="date"
            label={t('date')}
            required
            error={errorOf(state, 'date')}
          />
          <Input name="startTime" type="time" label={t('from')} required />
          <Input name="endDate" type="date" label={t('endDate')} hint={t('endDateHint')} />
          <Input name="endTime" type="time" label={t('until')} required />
        </div>
        <Input name="note" label={t('note')} maxLength={120} />
        <p className="type-caption text-foreground-muted">{t('zone', { zone: timezone })}</p>
        <FormMessage state={state} />
        <Button type="submit" loading={pending} className="self-start">
          {t('submit')}
        </Button>
      </form>
    </div>
  );
}

function RemoveBlock({
  businessId,
  blockId,
  csrfField,
}: {
  readonly businessId: string;
  readonly blockId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.desk.blocks');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    deleteVenueBlockAction,
    IDLE,
  );
  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="blockId" value={blockId} />
      <FormMessage state={state} />
      <Button type="submit" variant="ghost" size="sm" loading={pending}>
        {t('remove')}
      </Button>
    </form>
  );
}

/* --------------------------------------------------------------- promo codes */

export function VenuePromosPanel({
  businessId,
  promos,
  currency,
  types,
  open,
  csrfField,
}: {
  readonly businessId: string;
  readonly promos: readonly VenuePromo[];
  readonly currency: string | null;
  readonly types: readonly { readonly id: string; readonly name: string }[];
  /** `venue_promo_codes` on: codes can be made and stopped. */
  readonly open: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.desk.promos');
  const locale = useLocale();
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    createVenuePromoAction,
    IDLE,
  );
  const offOf = (promo: VenuePromo): string =>
    promo.kind === 'percent'
      ? t('percentOff', { percent: (promo.percentBp ?? 0) / 100 })
      : currency === null
        ? String(promo.amountMinor ?? 0)
        : t('amountOff', { amount: formatMoney(promo.amountMinor ?? 0, currency, locale) });
  return (
    <div className="flex flex-col gap-4">
      {promos.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="venue-promos">
          {promos.map((promo) => (
            <li
              key={promo.id}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <span>
                <strong className="font-mono">{promo.code}</strong> · {offOf(promo)} ·{' '}
                {promo.maxUses === null
                  ? t('usedOpen', { used: promo.used })
                  : t('used', { used: promo.used, max: promo.maxUses })}{' '}
                · {promo.active ? t('active') : t('stopped')}
              </span>
              {open ? (
                <PromoStatus
                  businessId={businessId}
                  promoId={promo.id}
                  active={promo.active}
                  csrfField={csrfField}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {open ? (
        <form
          action={action}
          onSubmit={submitWithoutReset(action)}
          className="flex flex-col gap-3"
          data-testid="venue-promo-form"
        >
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <p className="text-sm font-medium">{t('add')}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              name="code"
              label={t('code')}
              required
              maxLength={24}
              error={errorOf(state, 'code')}
            />
            <Select
              name="kind"
              label={t('kind')}
              options={[
                { value: 'percent', label: t('kindPercent') },
                { value: 'amount', label: t('kindAmount') },
              ]}
            />
            <Select
              name="venueTypeId"
              label={t('offer')}
              options={[
                { value: '', label: t('everyOffer') },
                ...types.map((type) => ({ value: type.id, label: type.name })),
              ]}
            />
            <Input
              name="percent"
              label={t('percent')}
              inputMode="decimal"
              error={errorOf(state, 'percentBp')}
            />
            <Input
              name="amount"
              label={t('amount', { currency: currency ?? '' })}
              inputMode="decimal"
              error={errorOf(state, 'amount') ?? errorOf(state, 'amountMinor')}
            />
            <Input name="maxUses" label={t('maxUses')} type="number" min={1} />
            <Input name="startsOn" type="date" label={t('startsOn')} />
            <Input name="endsOn" type="date" label={t('endsOn')} error={errorOf(state, 'endsAt')} />
          </div>
          <p className="type-caption text-foreground-muted">{t('hint')}</p>
          <FormMessage state={state} />
          <Button type="submit" loading={pending} className="self-start">
            {t('submit')}
          </Button>
        </form>
      ) : (
        <p className="type-caption text-foreground-muted">{t('closed')}</p>
      )}
    </div>
  );
}

function PromoStatus({
  businessId,
  promoId,
  active,
  csrfField,
}: {
  readonly businessId: string;
  readonly promoId: string;
  readonly active: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.desk.promos');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    setVenuePromoStatusAction,
    IDLE,
  );
  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="promoId" value={promoId} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
      <FormMessage state={state} />
      <Button type="submit" variant="ghost" size="sm" loading={pending}>
        {active ? t('stop') : t('restart')}
      </Button>
    </form>
  );
}
