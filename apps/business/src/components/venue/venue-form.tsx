'use client';

/**
 * The venue block (`BIZ-4`, feature map §7's venue row).
 *
 * ## The availability calendar is the hours grid again
 *
 * `VenueAvailabilitySchema` reuses `WeeklyHoursSchema` deliberately: a venue
 * that takes bookings on Friday evenings is saying the same kind of thing as a
 * shop that opens on Friday evenings. So the field names are the hours grid's —
 * `day-5-opens-0` — and `parseWeeklyHours` reads them. One editor, one parser,
 * one set of rules about what `24:00` means.
 *
 * ## Turning it off hides the numbers and sends none of them
 *
 * The API clears capacity, pricing and availability when the capability goes
 * off. The form matches: unticking collapses the block, and
 * `parseVenueForm` sends the flag alone — a hidden field carrying last month's
 * prices into an "off" request is how they come back.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  VENUE_BOOKING_URL_MAX,
  VENUE_MAX_PER_UNIT_MAX,
  VENUE_TEXT_MAX,
  VENUE_TURNAROUND_MAX,
  VENUE_TYPE_KINDS,
  VENUE_UNIT_ADJACENCIES,
  VENUE_CANCELLATION_POLICIES,
  defaultVenueCancellationPolicy,
  VENUE_UNITS_MAX,
  venueBookingModelOf,
  type VenueDetailValue,
  type VenueFieldDef,
  type VenueOffersView,
} from '@jeiger/contracts';
import { Button, Checkbox, Input, RadioGroup, Select, Switch } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setVenueAction, setVenueTypesAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import { rowsForDay, WEEKDAYS, type WeeklyHoursForm } from '@/lib/hours-form';
import { priceText, VENUE_TYPE_FIELD, venueTypeControl } from '@/lib/venue-form';

/** Venues take one booking window a day. The hours grid's argument, narrowed. */
const ROWS = 1;

export function VenueForm({
  businessId,
  venueCapable,
  venueCapacity,
  pricing,
  availability,
  csrfField,
}: {
  readonly businessId: string;
  readonly venueCapable: boolean;
  readonly venueCapacity: number | null;
  readonly pricing: Record<string, unknown> | null;
  readonly availability: Record<string, unknown> | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue');
  const tHours = useTranslations('hours');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ venueCapable: boolean }> | undefined,
    FormData
  >(setVenueAction, IDLE);

  const [enabled, setEnabled] = useState(venueCapable);
  const weekly = (availability?.['weekly'] ?? {}) as WeeklyHoursForm;
  const blackouts = (availability?.['blackoutDates'] ?? []) as string[];

  return (
    <form action={action} className="space-y-5">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />

      <Switch
        name="venueCapable"
        label={t('capable')}
        checked={enabled}
        onCheckedChange={setEnabled}
      />

      {enabled ? (
        <>
          <Input
            name="venueCapacity"
            label={t('capacity')}
            inputMode="numeric"
            required
            defaultValue={venueCapacity ?? ''}
          />

          <fieldset className="space-y-3">
            <legend className="type-label">{t('pricing')}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                name="venueCurrency"
                label="Currency"
                mono
                maxLength={3}
                defaultValue={asText(pricing?.['currency'])}
              />
              <Input
                name="venueFlat"
                label={t('flat')}
                mono
                inputMode="decimal"
                defaultValue={asMinor(pricing?.['flat'])}
              />
              <Input
                name="venuePerPerson"
                label={t('perPerson')}
                mono
                inputMode="decimal"
                defaultValue={asMinor(pricing?.['perPerson'])}
              />
              <Input
                name="venueMinimumSpend"
                label={t('minimumSpend')}
                mono
                inputMode="decimal"
                defaultValue={asMinor(pricing?.['minimumSpend'])}
              />
              <Input
                name="venueDepositPct"
                label={t('depositPct')}
                mono
                inputMode="numeric"
                defaultValue={asText(pricing?.['depositPct'])}
              />
            </div>
            <label className="block space-y-1.5">
              <span className="type-label block">{t('notes')}</span>
              <textarea
                name="venueNotes"
                rows={2}
                defaultValue={asText(pricing?.['notes'])}
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
              />
            </label>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="type-label">{t('availability')}</legend>
            <p className="text-sm text-foreground-muted">{t('availabilityHint')}</p>
            <div className="-mx-2 overflow-x-auto px-2">
              <table className="w-full border-collapse text-sm max-md:block md:min-w-[24rem]">
                <caption className="sr-only">{t('availability')}</caption>
                <thead className="max-md:hidden">
                  <tr className="border-b border-border text-left">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      {tHours('weekly')}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {`${tHours('opens')} / ${tHours('closes')}`}
                    </th>
                  </tr>
                </thead>
                <tbody className="max-md:block">
                  {WEEKDAYS.map((day) => {
                    const [interval] = rowsForDay(weekly, day, ROWS);
                    return (
                      <tr
                        key={day}
                        className="border-b border-border last:border-0 max-md:block max-md:py-2"
                      >
                        <th
                          scope="row"
                          className="py-2 pr-4 text-left font-normal max-md:block max-md:py-1 max-md:font-medium"
                        >
                          {tHours(`days.${day}`)}
                        </th>
                        <td className="py-2 max-md:block max-md:py-1">
                          <div className="flex items-center gap-1">
                            <input
                              name={`day-${day}-opens-0`}
                              type="time"
                              defaultValue={interval?.opens ?? ''}
                              aria-label={`${tHours(`days.${day}`)} ${tHours('opens')}`}
                              className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-sm max-md:w-full max-md:min-w-0"
                            />
                            <span aria-hidden="true">–</span>
                            <input
                              name={`day-${day}-closes-0`}
                              type="time"
                              defaultValue={interval?.closes ?? ''}
                              aria-label={`${tHours(`days.${day}`)} ${tHours('closes')}`}
                              className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-sm max-md:w-full max-md:min-w-0"
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <label className="block space-y-1.5">
              <span className="type-label block">{t('blackouts')}</span>
              <textarea
                name="blackoutDates"
                rows={3}
                defaultValue={blackouts.join('\n')}
                placeholder="2026-12-25"
                className="w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm"
              />
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                name="maxAdvanceDays"
                label={t('maxAdvanceDays')}
                inputMode="numeric"
                defaultValue={asText(availability?.['maxAdvanceDays'])}
              />
              <Input
                name="minNoticeHours"
                label={t('minNoticeHours')}
                inputMode="numeric"
                defaultValue={asText(availability?.['minNoticeHours'])}
              />
            </div>
          </fieldset>
        </>
      ) : null}

      <FormMessage state={state} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {tApp('save')}
      </Button>
    </form>
  );
}

function asText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** Minor units back to the decimal the form takes. Empty stays empty. */
function asMinor(value: unknown): string {
  return typeof value === 'number' ? (value / 100).toFixed(2) : '';
}

/**
 * What the venue offers (TASK-240, BIZ-8): one checkable card per venue type
 * the listing may offer, grouped Sports / Hospitality. A ticked card asks how
 * many units (courts, tables, rooms) and the type's facility questions, drawn
 * from the field list an administrator keeps — nothing here knows what a
 * pickleball court is. One Save replaces the whole set, so unticking a card
 * and saving is how a type is withdrawn.
 *
 * Every control is named by its type's id (`type.<id>.detail.<key>`) and the
 * action returns its refusals by that name, so an error lands beside the card
 * it belongs to whatever order the cards were ticked in.
 */
export function VenueTypesForm({
  businessId,
  offers,
  csrfField,
  instantOpen = false,
  paymentsOpen = false,
  externalOpen = false,
  currency = null,
}: {
  readonly businessId: string;
  readonly offers: VenueOffersView;
  readonly csrfField: React.ReactNode;
  /** TASK-241c: `venue_instant_book` is on, so each type may offer instant booking. */
  readonly instantOpen?: boolean;
  /** TASK-241d: `venue_facility_payment` is on, so each type may price its courts. */
  readonly paymentsOpen?: boolean;
  /** TASK-243g: `venue_external_booking` is on, so each type may be booked on the venue's own site. */
  readonly externalOpen?: boolean;
  /** TASK-241d: the venue's pricing currency, which a court price is in. */
  readonly currency?: string | null;
}): React.JSX.Element {
  const t = useTranslations('venue.types');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ count: number }> | undefined,
    FormData
  >(setVenueTypesAction, IDLE);

  const offered = new Map(offers.items.map((item) => [item.venueTypeId, item]));
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(offers.items.map((item) => item.venueTypeId)),
  );
  const errorOf = (name: string): string | undefined =>
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((error) => error.path === name)?.message;

  const availableIds = new Set(offers.available.map((type) => type.id));
  const withdrawn = offers.items.filter((item) => !availableIds.has(item.venueTypeId)).length;

  const toggle = (typeId: string, on: boolean): void => {
    setChecked((previous) => {
      const next = new Set(previous);
      if (on) next.add(typeId);
      else next.delete(typeId);
      return next;
    });
  };

  return (
    // Dispatched from `onSubmit` (`submitWithoutReset`): a refused save keeps
    // every ticked card and typed answer rather than React's post-action reset.
    <form action={action} onSubmit={submitWithoutReset(action)} className="space-y-6">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />

      {withdrawn > 0 ? (
        <p className="text-sm text-foreground-muted">{t('withdrawn', { count: withdrawn })}</p>
      ) : null}
      {offers.available.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : null}

      {VENUE_TYPE_KINDS.map((kind) => {
        const types = offers.available.filter((type) => type.kind === kind);
        if (types.length === 0) return null;
        return (
          <fieldset key={kind} className="space-y-3">
            <legend className="type-label">{t(`kinds.${kind}`)}</legend>
            <div className="grid gap-3">
              {types.map((type) => {
                const on = checked.has(type.id);
                const offer = offered.get(type.id);
                const cardError = errorOf(venueTypeControl(type.id));
                return (
                  <div
                    key={type.id}
                    data-venue-type={type.key}
                    className="space-y-4 rounded-md border border-border bg-surface-muted p-4"
                  >
                    <Checkbox
                      name={VENUE_TYPE_FIELD}
                      value={type.id}
                      checked={on}
                      onCheckedChange={(value) => toggle(type.id, value === true)}
                      label={type.name}
                      description={type.description ?? undefined}
                    />
                    {cardError === undefined ? null : <FieldErrorText message={cardError} />}
                    {on ? (
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Input
                          name={venueTypeControl(type.id, 'units')}
                          type="number"
                          min={1}
                          max={VENUE_UNITS_MAX}
                          inputMode="numeric"
                          label={t('units', { noun: type.unitNoun })}
                          defaultValue={offer?.units ?? 1}
                          error={errorOf(venueTypeControl(type.id, 'units'))}
                        />
                        {instantOpen ? (
                          <>
                            <Checkbox
                              name={venueTypeControl(type.id, 'instant')}
                              value="on"
                              defaultChecked={offer?.instantBook ?? false}
                              label={t('instant')}
                              description={t('instantHint')}
                            />
                            <Input
                              name={venueTypeControl(type.id, 'notice')}
                              type="number"
                              min={0}
                              max={720}
                              inputMode="numeric"
                              label={t('notice')}
                              defaultValue={offer?.minNoticeHours ?? 24}
                              error={
                                errorOf(venueTypeControl(type.id, 'notice')) ??
                                errorOf(venueTypeControl(type.id, 'instant'))
                              }
                            />
                          </>
                        ) : null}
                        {externalOpen ? (
                          <>
                            <Input
                              name={venueTypeControl(type.id, 'external')}
                              type="url"
                              inputMode="url"
                              autoComplete="off"
                              maxLength={VENUE_BOOKING_URL_MAX}
                              label={t('external')}
                              hint={t('externalHint')}
                              defaultValue={offer?.externalBookingUrl ?? ''}
                              error={errorOf(venueTypeControl(type.id, 'external'))}
                            />
                            <Checkbox
                              name={venueTypeControl(type.id, 'integrationDown')}
                              value="on"
                              defaultChecked={offer?.integrationUnavailable ?? false}
                              label={t('integrationDown')}
                              description={t('integrationDownHint')}
                            />
                          </>
                        ) : null}
                        {paymentsOpen ? (
                          <>
                            <Input
                              name={venueTypeControl(type.id, 'price')}
                              inputMode="decimal"
                              autoComplete="off"
                              label={t('price', { noun: type.unitNoun, currency: currency ?? '—' })}
                              hint={t('priceHint')}
                              defaultValue={priceText(offer?.unitPriceMinor ?? null, currency)}
                              error={errorOf(venueTypeControl(type.id, 'price'))}
                            />
                            <Input
                              name={venueTypeControl(type.id, 'cutoff')}
                              type="number"
                              min={0}
                              max={720}
                              inputMode="numeric"
                              label={t('cutoff')}
                              hint={t('cutoffHint')}
                              defaultValue={offer?.cancelCutoffHours ?? ''}
                              error={errorOf(venueTypeControl(type.id, 'cutoff'))}
                            />
                            <Select
                              name={venueTypeControl(type.id, 'policy')}
                              label={t('policy')}
                              hint={t('policyHint')}
                              defaultValue={
                                offer?.cancellationPolicy ??
                                (offer === undefined
                                  ? defaultVenueCancellationPolicy(type.kind)
                                  : 'cutoff')
                              }
                              options={VENUE_CANCELLATION_POLICIES.map((value) => ({
                                value,
                                label: t(`policyOption.${value}`),
                              }))}
                            />
                          </>
                        ) : null}
                        {venueBookingModelOf(type) === 'exclusive' ? (
                          <>
                            <Input
                              name={venueTypeControl(type.id, 'turnaround')}
                              type="number"
                              min={0}
                              max={VENUE_TURNAROUND_MAX}
                              inputMode="numeric"
                              label={t('turnaround')}
                              hint={t('turnaroundHint', { noun: type.unitNoun })}
                              defaultValue={offer?.turnaroundMinutes ?? 0}
                              error={errorOf(venueTypeControl(type.id, 'turnaround'))}
                            />
                            <Input
                              name={venueTypeControl(type.id, 'perUnit')}
                              type="number"
                              min={1}
                              max={VENUE_MAX_PER_UNIT_MAX}
                              inputMode="numeric"
                              label={t('perUnit', { noun: type.unitNoun })}
                              hint={t('perUnitHint')}
                              defaultValue={offer?.maxPerUnit ?? ''}
                              error={errorOf(venueTypeControl(type.id, 'perUnit'))}
                            />
                            <Select
                              name={venueTypeControl(type.id, 'adjacency')}
                              label={t('adjacency', { noun: type.unitNoun })}
                              defaultValue={offer?.adjacency ?? 'none'}
                              options={VENUE_UNIT_ADJACENCIES.map((value) => ({
                                value,
                                label: t(`adjacencyOption.${value}`),
                              }))}
                            />
                          </>
                        ) : (
                          <p className="type-caption text-foreground-muted sm:col-span-2">
                            {t('placesNote')}
                          </p>
                        )}
                        {type.facilityFields.map((field) => {
                          const name = venueTypeControl(type.id, `detail.${field.key}`);
                          return (
                            <VenueFieldControl
                              key={field.key}
                              field={field}
                              name={name}
                              answer={offer?.details[field.key]}
                              error={errorOf(name)}
                            />
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </fieldset>
        );
      })}

      <FormMessage state={state} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {tApp('save')}
      </Button>
    </form>
  );
}

/**
 * One facility question, shaped by its type. A yes/no question is a radio
 * group with a third "not stated" answer unless it is required, because a
 * radio cannot be unticked and an optional question must be leavable; a
 * multiple choice is checkboxes, which a phone can use and which show what is
 * selected.
 */
function VenueFieldControl({
  field,
  name,
  answer,
  error,
}: {
  readonly field: VenueFieldDef;
  readonly name: string;
  readonly answer: VenueDetailValue | undefined;
  readonly error: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('venue.types');
  const label = field.required ? `${field.label} ${t('requiredMark')}` : field.label;

  if (field.type === 'number' || field.type === 'text') {
    const number = field.type === 'number';
    return (
      <Input
        name={name}
        type={number ? 'number' : 'text'}
        inputMode={number ? 'numeric' : undefined}
        min={number ? field.min : undefined}
        max={number ? field.max : undefined}
        maxLength={number ? undefined : (field.maxLength ?? VENUE_TEXT_MAX)}
        label={number && field.unit !== undefined ? `${label} (${field.unit})` : label}
        hint={field.help}
        defaultValue={typeof answer === 'number' || typeof answer === 'string' ? answer : ''}
        error={error}
      />
    );
  }

  if (field.type === 'single_select') {
    return (
      <div className="space-y-1">
        <Select
          name={name}
          label={label}
          hint={field.help}
          aria-invalid={error === undefined ? undefined : true}
          defaultValue={typeof answer === 'string' ? answer : ''}
          options={[
            { value: '', label: t('unanswered') },
            ...(field.options ?? []).map((option) => ({ value: option.key, label: option.label })),
          ]}
        />
        {error === undefined ? null : <FieldErrorText message={error} />}
      </div>
    );
  }

  if (field.type === 'multi_select') {
    const selected = Array.isArray(answer) ? answer : [];
    return (
      <fieldset className="space-y-2 sm:col-span-2">
        <legend className="type-caption text-foreground-muted">{label}</legend>
        {field.help === undefined ? null : (
          <p className="type-caption text-foreground-subtle">{field.help}</p>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {(field.options ?? []).map((option) => (
            <Checkbox
              key={option.key}
              name={name}
              value={option.key}
              label={option.label}
              defaultChecked={selected.includes(option.key)}
            />
          ))}
        </div>
        {error === undefined ? null : <FieldErrorText message={error} />}
      </fieldset>
    );
  }

  // `boolean`: yes, no, or (unless required) not stated.
  const current = answer === true ? 'yes' : answer === false ? 'no' : 'unset';
  return (
    <fieldset className="space-y-2">
      <legend className="type-caption text-foreground-muted">{label}</legend>
      {field.help === undefined ? null : (
        <p className="type-caption text-foreground-subtle">{field.help}</p>
      )}
      <RadioGroup
        name={name}
        layout="row"
        defaultValue={field.required && current === 'unset' ? undefined : current}
        aria-label={field.label}
        options={[
          { value: 'yes', label: t('yes') },
          { value: 'no', label: t('no') },
          ...(field.required ? [] : [{ value: 'unset', label: t('unanswered') }]),
        ]}
      />
      {error === undefined ? null : <FieldErrorText message={error} />}
    </fieldset>
  );
}

function FieldErrorText({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <p role="alert" className="type-caption text-danger">
      {message}
    </p>
  );
}
