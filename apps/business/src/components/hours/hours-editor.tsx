'use client';

/**
 * The weekly-hours grid, the dated overrides and the closure workflow
 * (`BIZ-1`, feature map §7).
 *
 * ## A fixed number of rows per day
 *
 * Three, always. The grid does not grow and shrink as intervals are added,
 * because the field names encode the row index — `day-1-opens-0` — and
 * renumbering under somebody mid-edit would move the row they were typing in.
 * Three covers a morning, an afternoon and an evening, which is what a split
 * shift actually looks like; the API allows six and
 * `parseWeeklyHours` reads however many are present.
 *
 * ## Clearing both fields deletes the interval
 *
 * There is no remove button, and there does not need to be one: an empty pair
 * is an absent pair. That is smaller, keyboard-reachable and impossible to
 * mis-click.
 *
 * ## The timezone sits with the grid, not on its own
 *
 * A shop is open by the clock on its own wall, so the hours and the zone they
 * are read in are one fact. They post together and the action sends the second
 * to its own route, which is the API's split rather than the form's.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveWeeklyHoursAction } from '@/actions/hours.actions';
import { FormMessage } from '@/components/form-message';
import { rowsForDay, WEEKDAYS, type WeeklyHoursForm } from '@/lib/hours-form';

/** Rows drawn per day. See the header. */
const ROWS = 3;

/** Column headers, keyed by name rather than by index. */
const COLUMNS = ['first', 'second', 'third'] as const;

export function WeeklyHoursEditor({
  businessId,
  weekly,
  timezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly weekly: WeeklyHoursForm;
  readonly timezone: string | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('hours');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(saveWeeklyHoursAction, IDLE);

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />

      {/*
       * On a phone each day is a block: its name, then its slots one under the
       * other (TASK-308). Every field names its own day, so nothing is lost
       * with the column headings.
       */}
      <div className="-mx-2 overflow-x-auto px-2">
        <table className="w-full border-collapse text-sm max-md:block md:min-w-[36rem]">
          <caption className="sr-only">{t('weekly')}</caption>
          <thead className="max-md:hidden">
            <tr className="border-b border-border text-left">
              <th scope="col" className="py-2 pr-4 font-medium">
                {t('weekly')}
              </th>
              {COLUMNS.map((column) => (
                <th key={column} scope="col" className="py-2 pr-4 font-medium">
                  {`${t('opens')} / ${t('closes')}`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="max-md:block">
            {WEEKDAYS.map((day) => (
              <tr
                key={day}
                className="border-b border-border last:border-0 max-md:block max-md:py-2"
              >
                <th
                  scope="row"
                  className="py-2 pr-4 text-left font-normal max-md:block max-md:py-1 max-md:font-medium"
                >
                  {t(`days.${day}`)}
                </th>
                {rowsForDay(weekly, day, ROWS).map((interval, index) => (
                  /*
                   * Keyed by day and slot, which is the row's actual identity:
                   * its field name is `day-1-opens-0`, so slot two is slot two
                   * whatever is typed in it. The grid is a fixed number of
                   * slots and never reorders.
                   */
                  <td
                    key={`${day}-${String(index)}`}
                    className="py-2 pr-4 max-md:block max-md:py-1 max-md:pr-0"
                  >
                    <div className="flex items-center gap-1">
                      <input
                        name={`day-${day}-opens-${String(index)}`}
                        type="time"
                        defaultValue={interval.opens}
                        aria-label={`${t(`days.${day}`)} ${t('opens')}`}
                        className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-sm max-md:w-full max-md:min-w-0"
                      />
                      <span aria-hidden="true">–</span>
                      <input
                        name={`day-${day}-closes-${String(index)}`}
                        type="time"
                        defaultValue={interval.closes}
                        aria-label={`${t(`days.${day}`)} ${t('closes')}`}
                        className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-sm max-md:w-full max-md:min-w-0"
                      />
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Input
        name="timezone"
        label={t('timezone')}
        hint={t('timezoneHint')}
        mono
        defaultValue={timezone ?? ''}
        placeholder="Europe/London"
      />

      <FormMessage state={state} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {tApp('save')}
      </Button>
    </form>
  );
}
