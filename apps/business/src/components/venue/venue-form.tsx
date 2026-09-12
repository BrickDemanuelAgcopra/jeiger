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
import { Button, Input, Switch } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setVenueAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { rowsForDay, WEEKDAYS, type WeeklyHoursForm } from '@/lib/hours-form';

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
              <table className="w-full min-w-[24rem] border-collapse text-sm">
                <caption className="sr-only">{t('availability')}</caption>
                <thead>
                  <tr className="border-b border-border text-left">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      {tHours('weekly')}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {`${tHours('opens')} / ${tHours('closes')}`}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {WEEKDAYS.map((day) => {
                    const [interval] = rowsForDay(weekly, day, ROWS);
                    return (
                      <tr key={day} className="border-b border-border last:border-0">
                        <th scope="row" className="py-2 pr-4 text-left font-normal">
                          {tHours(`days.${day}`)}
                        </th>
                        <td className="py-2">
                          <div className="flex items-center gap-1">
                            <input
                              name={`day-${day}-opens-0`}
                              type="time"
                              defaultValue={interval?.opens ?? ''}
                              aria-label={`${tHours(`days.${day}`)} ${tHours('opens')}`}
                              className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-sm"
                            />
                            <span aria-hidden="true">–</span>
                            <input
                              name={`day-${day}-closes-0`}
                              type="time"
                              defaultValue={interval?.closes ?? ''}
                              aria-label={`${tHours(`days.${day}`)} ${tHours('closes')}`}
                              className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-sm"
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
