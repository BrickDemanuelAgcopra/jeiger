'use client';

/**
 * Network reach and email placement controls (P106q · `MON-3`).
 *
 * Every form is dispatched from `onSubmit` inside a transition (P88e): a
 * refused booking keeps the dates and sends somebody typed, where a
 * `<form action>` would reset them. Refusals are worded from `ads.refusals.*`
 * by code (`AdsRefusal`); success redirects, so the only answer drawn here is
 * a refusal.
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  cancelEmailBooking,
  requestEmailBooking,
  setNetworkReach,
} from '@/actions/ads-placements.actions';
import { AdsRefusal, FieldAlert, errorAt } from '@/components/ads/ads-parts';
import { EMAIL_BOOKING_FIELDS as F, type ReachMove } from '@/lib/ads-placements';

type State = ActionResult<never> | undefined;

function useSubmit(action: (previous: State, form: FormData) => Promise<ActionResult<never>>): {
  readonly state: State;
  readonly pending: boolean;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
} {
  const [state, dispatch] = useActionState<State, FormData>(action, IDLE);
  const [pending, start] = useTransition();
  return {
    state,
    pending,
    onSubmit: (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      start(() => dispatch(data));
    },
  };
}

/** Opt in, or withdraw — one button, whichever the panel decided. */
export function ReachButton({
  businessId,
  campaignId,
  move,
  csrfField,
}: {
  readonly businessId: string;
  readonly campaignId: string;
  readonly move: ReachMove;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('ads.reach');
  const { state, pending, onSubmit } = useSubmit(setNetworkReach);
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2" aria-label={t(`moves.${move}`)}>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="campaignId" value={campaignId} />
      <input type="hidden" name="move" value={move} />
      <div>
        <Button
          type="submit"
          size="sm"
          variant={move === 'opt_in' ? 'primary' : 'secondary'}
          loading={pending}
          data-testid={`reach-${move}`}
        >
          {t(`moves.${move}`)}
        </Button>
      </div>
      <AdsRefusal state={state} testId="reach-refusal" />
    </form>
  );
}

export interface BookingOption {
  readonly value: string;
  readonly label: string;
}

/** Book a campaign into an email slot, for a span of UTC days and a number of sends. */
export function EmailBookingForm({
  businessId,
  slots,
  campaigns,
  today,
  csrfField,
}: {
  readonly businessId: string;
  readonly slots: readonly BookingOption[];
  readonly campaigns: readonly BookingOption[];
  /** Today's UTC date, the earliest a booking may start (the service's rule). */
  readonly today: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('ads.email.form');
  const { state, pending, onSubmit } = useSubmit(requestEmailBooking);
  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-4"
      aria-label={t('label')}
      data-testid="email-booking-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Select
            name={F.slotId}
            label={t('slot')}
            options={slots}
            defaultValue={slots[0]?.value}
            data-testid="email-booking-slot"
          />
          <FieldAlert message={errorAt(state, F.slotId)} />
        </div>
        <div className="flex flex-col gap-1">
          <Select
            name={F.campaignId}
            label={t('campaign')}
            hint={t('campaignHint')}
            options={campaigns}
            defaultValue={campaigns[0]?.value}
            data-testid="email-booking-campaign"
          />
          <FieldAlert message={errorAt(state, F.campaignId)} />
        </div>
        <Input
          type="date"
          name={F.startsOn}
          label={t('startsOn')}
          min={today}
          defaultValue={today}
          error={errorAt(state, F.startsOn)}
          data-testid="email-booking-starts"
        />
        <Input
          type="date"
          name={F.endsOn}
          label={t('endsOn')}
          hint={t('endsOnHint')}
          min={today}
          error={errorAt(state, F.endsOn)}
          data-testid="email-booking-ends"
        />
        <Input
          name={F.maxSends}
          inputMode="numeric"
          label={t('maxSends')}
          hint={t('maxSendsHint')}
          error={errorAt(state, F.maxSends)}
          data-testid="email-booking-sends"
        />
      </div>
      <div>
        <Button type="submit" loading={pending} data-testid="email-booking-submit">
          {t('submit')}
        </Button>
      </div>
      <AdsRefusal state={state} testId="email-booking-refusal" />
    </form>
  );
}

/**
 * A cancelled booking is never reopened — a new one is a new request, priced
 * again — so the button asks to be ticked first.
 */
export function CancelBookingForm({
  businessId,
  bookingId,
  csrfField,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('ads.email.cancel');
  const ids = useId();
  const { state, pending, onSubmit } = useSubmit(cancelEmailBooking);
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2" aria-label={t('label')}>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="bookingId" value={bookingId} />
      <div className="flex items-center gap-2 text-sm">
        <input
          id={`${ids}-confirm`}
          type="checkbox"
          required
          data-testid={`email-cancel-confirm-${bookingId}`}
        />
        <label htmlFor={`${ids}-confirm`}>{t('confirm')}</label>
      </div>
      <div>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          data-testid={`email-cancel-${bookingId}`}
        >
          {t('submit')}
        </Button>
      </div>
      <AdsRefusal state={state} testId={`email-cancel-refusal-${bookingId}`} />
    </form>
  );
}
