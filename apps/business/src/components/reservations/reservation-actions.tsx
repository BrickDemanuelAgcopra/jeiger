'use client';

/**
 * What the front of house does to a booking (P81b · `RST-1`).
 *
 * ## What is drawn is what the service would accept
 *
 * `hostReservationActionsFor` is the contracts table derived from the same
 * transition table and the same `noShowAllowed` that `ReservationService.
 * hostAction` asks under the row's lock. So a completed booking offers
 * nothing, and a no-show is not offered until the grace after the start has
 * passed — a button that answered `too_early` would be one the host can do
 * nothing about but wait, and drawing all five always would teach a shift that
 * most of them are decorative.
 *
 * This is presentation. The API re-checks under the lock, which is what
 * actually refuses a colleague who seated the table first — and what refuses
 * this page when `now` has moved on since it rendered.
 *
 * ## `now` is the server's, passed in
 *
 * A `new Date()` here would be the tablet's clock, and a host stand's tablet
 * with a wrong clock would offer no-shows an hour early or not at all. The
 * page renders the instant it rendered at; the grace is the config row the API
 * answered.
 */

import {
  hostReservationActionsFor,
  type BusinessReservation,
  type ReservationHostActionName,
} from '@jeiger/contracts';

import {
  cancelBooking,
  markArrived,
  markCompleted,
  markNoShow,
  markSeated,
} from '@/actions/reservation.actions';
import { ActionForm, Submit, type ConsoleAction } from '@/components/action-form';

export interface ReservationActionCopy {
  readonly arrive: string;
  readonly seat: string;
  readonly complete: string;
  readonly no_show: string;
  readonly cancel: string;
  /** Shown when nothing is left to do. */
  readonly settled: string;
  readonly saved: string;
}

const ACTIONS: Readonly<Record<ReservationHostActionName, ConsoleAction<BusinessReservation>>> = {
  arrive: markArrived,
  seat: markSeated,
  complete: markCompleted,
  no_show: markNoShow,
  cancel: cancelBooking,
};

export function ReservationActions({
  booking,
  businessId,
  csrfField,
  graceMinutes,
  nowIso,
  copy,
}: {
  readonly booking: BusinessReservation;
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  /** `reservation.no_show_grace_minutes`, as the API answered it. */
  readonly graceMinutes: number;
  /** The server's instant at render, ISO. Never the tablet's clock. */
  readonly nowIso: string;
  readonly copy: ReservationActionCopy;
}): React.JSX.Element {
  const offered = hostReservationActionsFor({
    status: booking.status,
    startsAt: new Date(booking.startsAt),
    now: new Date(nowIso),
    graceMinutes,
  });

  if (offered.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="reservation-settled">
        {copy.settled}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {offered.map((action) => (
        <ActionForm
          key={action}
          action={ACTIONS[action]}
          csrfField={csrfField}
          hidden={{ businessId, reservationId: booking.id }}
          success={copy.saved}
          className="contents"
          label={copy[action]}
        >
          <Submit
            size="sm"
            /*
             * A no-show and a cancellation both end the booking and both can
             * record a fee under the policy, so neither is the quiet choice
             * on a busy screen.
             */
            variant={action === 'no_show' || action === 'cancel' ? 'secondary' : 'primary'}
            data-testid={`reservation-action-${action}`}
          >
            {copy[action]}
          </Submit>
        </ActionForm>
      ))}
    </div>
  );
}
