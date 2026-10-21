'use client';

/**
 * Booking an appointment on a business's JEIGER calendar, and cancelling one
 * (`SVC-1`, feature map §21 row 5 "Book"; TASK-094c).
 *
 * ## The times are the API's, in the business's zone
 *
 * `GET /businesses/:id/appointments/options` answers every open slot start,
 * and the page groups them by the **business's** local day
 * (`groupAppointmentSlotsByDay`) and formats them with its zone — "Tuesday
 * 10:00" is the business's Tuesday. Nothing here lays a slot or decides one is
 * free; a slot somebody took in the seconds between is the API's
 * `slot_refused`, which re-reads the page so the list is what is open now.
 *
 * ## One radio group, then Request
 *
 * A slot is a radio rather than a button per time, so a keyboard and a screen
 * reader move through a day's times as one control and the choice is visible
 * before anything is sent.
 */

import { startTransition, useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { Appointment, AppointmentSlotDay } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { IDLE, type ActionResult } from '@/actions/action-result';
import { cancelAppointment, requestAppointment } from '@/actions/services.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { ServiceRefusal } from '@/components/services/service-refusal';

const FIELD =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function AppointmentPicker({
  csrf,
  businessId,
  leadId,
  days,
  timezone,
  locale,
}: {
  readonly csrf: string;
  readonly businessId: string;
  readonly leadId: string | undefined;
  readonly days: readonly AppointmentSlotDay[];
  readonly timezone: string;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('services.book');
  const [result, dispatch, pending] = useActionState<
    ActionResult<Appointment> | undefined,
    FormData
  >(requestAppointment, IDLE);
  const dayLabel = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const timeLabel = new Intl.DateTimeFormat(locale, { timeZone: timezone, timeStyle: 'short' });

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => dispatch(data));
      }}
      className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
      data-testid="appointment-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="businessId" value={businessId} />
      {leadId === undefined ? null : <input type="hidden" name="leadId" value={leadId} />}
      <fieldset className="flex flex-col gap-4">
        <legend className="text-sm font-medium">{t('chooseTime')}</legend>
        {days.map((day) => (
          <div key={day.date} className="flex flex-col gap-2">
            <p className="text-sm font-medium" data-testid="appointment-day">
              {dayLabel.format(new Date(day.slots[0] ?? `${day.date}T12:00:00Z`))}
            </p>
            <div className="flex flex-wrap gap-2">
              {day.slots.map((slot) => (
                <label
                  key={slot}
                  className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm has-[:checked]:border-brand"
                >
                  <input
                    type="radio"
                    name="startsAt"
                    value={slot}
                    required
                    data-testid="appointment-slot"
                  />
                  {timeLabel.format(new Date(slot))}
                </label>
              ))}
            </div>
          </div>
        ))}
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="appointment-note" className="text-sm font-medium">
          {t('note')}
        </label>
        <textarea
          id="appointment-note"
          name="note"
          rows={2}
          maxLength={500}
          className={FIELD}
          data-testid="appointment-note"
        />
      </div>
      <p className="text-xs text-foreground-muted">{t('zone', { zone: timezone })}</p>
      <ServiceRefusal result={result} />
      <Button
        type="submit"
        loading={pending}
        className="self-start"
        data-testid="appointment-request"
      >
        {pending ? t('requesting') : t('request')}
      </Button>
    </form>
  );
}

export function CancelAppointment({
  csrf,
  appointmentId,
}: {
  readonly csrf: string;
  readonly appointmentId: string;
}): React.JSX.Element {
  const t = useTranslations('services.appointments');
  const [result, dispatch, pending] = useActionState<
    ActionResult<Appointment> | undefined,
    FormData
  >(cancelAppointment, IDLE);
  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => dispatch(data));
      }}
      className="flex flex-col gap-2"
      data-testid="appointment-cancel-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <ServiceRefusal result={result} />
      <Button
        type="submit"
        variant="secondary"
        loading={pending}
        className="self-start"
        data-testid="appointment-cancel"
      >
        {pending ? t('cancelling') : t('cancel')}
      </Button>
    </form>
  );
}
