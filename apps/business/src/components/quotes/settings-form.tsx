'use client';

/**
 * Whether this business takes quote requests and Nearby Jobs, and how its
 * appointments are booked (P93b · feature map §21 rows 2 and 5).
 *
 * ## Saving is gated, stopping never is
 *
 * `PUT …/settings` carries `@Requires('raq')` — switching leads on is taking on
 * work — so a lapsed plan's save is refused with the pipeline's step. The
 * **Pause** form beside it posts `…/settings/pause`, which carries nothing, so
 * a business can always stop what reaches it (P80). It is drawn only while
 * something is on to stop.
 *
 * ## JEIGER's calendar needs the listing's zone
 *
 * The windows are read in the listing's IANA zone, and without one the API
 * answers `no_timezone` as a 503 whose reason the error filter strips (q680).
 * So the page passes whether the listing has one, the form says so beside the
 * choice, and the action checks it again before asking.
 *
 * ## The grid is the Hours grid
 *
 * Two intervals a day (a morning and an afternoon), `appt-day-1-opens-0`, read
 * by `parseWeeklyHours` — one parser for every weekly grid in this app.
 */

import { useActionState, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import { APPOINTMENT_MODES, type AppointmentMode, type ServiceSettings } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { pauseServiceLeads, saveServiceSettings } from '@/actions/quotes.actions';
import { errorAt, FieldAlert, QuotesRefusal } from '@/components/quotes/quotes-parts';
import { rowsForDay, WEEKDAYS, type WeeklyHoursForm } from '@/lib/hours-form';
import { SETTINGS_FIELDS as F, WINDOW_PREFIX } from '@/lib/quotes-form';

const ROWS = 2;

export function ServiceSettingsForm({
  businessId,
  settings,
  hasTimezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly settings: ServiceSettings;
  readonly hasTimezone: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('quotes');
  const tDays = useTranslations('hours.days');
  const [state, dispatch] = useActionState<ActionResult<never> | undefined, FormData>(
    saveServiceSettings,
    IDLE,
  );
  const [pauseState, pause, pausing] = useActionState<ActionResult<never> | undefined, FormData>(
    pauseServiceLeads,
    IDLE,
  );
  const [pending, startSaving] = useTransition();
  const [mode, setMode] = useState<AppointmentMode>(settings.appointments.mode);
  const windows = settings.appointments.windows as WeeklyHoursForm;
  const somethingOn = settings.acceptingLeads || settings.nearbyJobs;

  return (
    <div className="flex flex-col gap-6">
      <form
        action={dispatch}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          startSaving(() => dispatch(data));
        }}
        className="flex flex-col gap-6"
        data-testid="quotes-settings-form"
        noValidate
      >
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />

        <fieldset className="flex flex-col gap-3">
          <legend className="type-h3 mb-2">{t('settings.leadsHeading')}</legend>
          <Checkbox
            name={F.acceptingLeads}
            defaultChecked={settings.acceptingLeads}
            label={t('settings.acceptingLeads')}
            description={t('settings.acceptingLeadsHint')}
            data-testid="quotes-accepting"
          />
          <Checkbox
            name={F.nearbyJobs}
            defaultChecked={settings.nearbyJobs}
            label={t('settings.nearbyJobs')}
            description={t('settings.nearbyJobsHint')}
            data-testid="quotes-nearby"
          />
        </fieldset>

        <fieldset className="flex flex-col gap-4">
          <legend className="type-h3 mb-2">{t('settings.appointmentsHeading')}</legend>
          <div className="flex flex-col gap-1.5">
            <Select
              name={F.mode}
              label={t('settings.mode')}
              value={mode}
              onChange={(value) => setMode(value as AppointmentMode)}
              options={APPOINTMENT_MODES.map((value) => ({ value, label: t(`modes.${value}`) }))}
              data-testid="quotes-appointment-mode"
            />
            <FieldAlert message={errorAt(state, F.mode)} />
            {mode === 'jeiger' && !hasTimezone ? (
              <p className="text-sm text-foreground-muted" data-testid="quotes-no-timezone">
                {t('settings.noTimezone')}
              </p>
            ) : null}
          </div>

          {mode === 'booking_url' ? (
            <Input
              type="url"
              name={F.bookingUrl}
              label={t('settings.bookingUrl')}
              hint={t('settings.bookingUrlHint')}
              defaultValue={settings.appointments.bookingUrl ?? ''}
              maxLength={500}
              error={errorAt(state, F.bookingUrl)}
              data-testid="quotes-booking-url"
            />
          ) : null}

          {/* Kept in the DOM (hidden) whatever the mode, so the grid is saved as drawn. */}
          <div hidden={mode !== 'jeiger'} className="flex flex-col gap-4">
            <Input
              type="number"
              name={F.slotMinutes}
              label={t('settings.slotMinutes')}
              hint={t('settings.slotMinutesHint')}
              min={15}
              max={480}
              step={5}
              defaultValue={
                settings.appointments.slotMinutes === null
                  ? ''
                  : String(settings.appointments.slotMinutes)
              }
              error={errorAt(state, F.slotMinutes)}
              data-testid="quotes-slot-minutes"
            />
            <p className="text-sm text-foreground-muted">{t('settings.windowsHint')}</p>
            <FieldAlert message={errorAt(state, 'windows')} />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {WEEKDAYS.map((day) => (
                <fieldset key={day} className="flex flex-col gap-1">
                  <legend className="text-sm font-medium">{tDays(day)}</legend>
                  {rowsForDay(windows, day, ROWS).map((interval, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- the index is the field name.
                    <div key={index} className="grid grid-cols-2 gap-1">
                      <Input
                        name={`${WINDOW_PREFIX}day-${day}-opens-${String(index)}`}
                        defaultValue={interval.opens}
                        placeholder="09:00"
                        label={t('settings.opens')}
                        error={errorAt(state, `${WINDOW_PREFIX}day-${day}-opens-${String(index)}`)}
                        mono
                        data-testid={`quotes-window-${day}-opens-${String(index)}`}
                      />
                      <Input
                        name={`${WINDOW_PREFIX}day-${day}-closes-${String(index)}`}
                        defaultValue={interval.closes}
                        placeholder="17:00"
                        label={t('settings.closes')}
                        error={errorAt(state, `${WINDOW_PREFIX}day-${day}-closes-${String(index)}`)}
                        mono
                        data-testid={`quotes-window-${day}-closes-${String(index)}`}
                      />
                    </div>
                  ))}
                </fieldset>
              ))}
            </div>
          </div>
        </fieldset>

        <QuotesRefusal state={state} testId="quotes-settings-refusal" />
        <div>
          <Button type="submit" loading={pending} data-testid="quotes-settings-save">
            {t('settings.save')}
          </Button>
        </div>
      </form>

      {somethingOn ? (
        <form action={pause} className="flex flex-col gap-2 border-t border-border pt-4">
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <p className="text-sm text-foreground-muted">{t('settings.pauseHint')}</p>
          <div>
            <Button type="submit" variant="secondary" loading={pausing} data-testid="quotes-pause">
              {t('settings.pause')}
            </Button>
          </div>
          <QuotesRefusal state={pauseState} testId="quotes-pause-refusal" />
        </form>
      ) : null}
    </div>
  );
}
