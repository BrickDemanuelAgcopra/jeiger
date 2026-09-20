'use client';

/**
 * What a guest may do to their own booking (`RST-1`; P81b).
 *
 * ## The controls are the contracts table, not a guess
 *
 * `guestReservationActionsFor` is derived from the same `isModifiableReservation`
 * and transition table the API asks under the row's lock. Cancelling is
 * deliberately wider than changing — a hold can be given back though it cannot
 * be edited — and a finished or cancelled booking offers nothing at all rather
 * than buttons that 409.
 *
 * ## The fee is *recorded*, and the wording says so
 *
 * Cancelling after the policy's free window writes `feeDueMinor` on the row.
 * JEIGER charges nothing (PRD §12 q537), so the confirmation says the
 * restaurant's terms will be recorded — not that a card has been taken, which
 * would be untrue and is the kind of untrue that ends in a chargeback.
 */

import { useActionState, useState } from 'react';
import { guestReservationActionsFor, type Reservation } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { cancelReservation, modifyReservation } from '@/actions/reservation.actions';
import { CsrfField, FormError, SubmitButton, errorFor } from '@/components/forms/form-parts';

export interface MyReservationCopy {
  readonly change: string;
  readonly changing: string;
  readonly changeOpen: string;
  readonly changeCancel: string;
  readonly partySize: string;
  readonly requests: string;
  readonly cancel: string;
  readonly cancelling: string;
  readonly cancelWarnFree: string;
  readonly cancelWarnFee: string;
  readonly settled: string;
}

export function MyReservationActions({
  booking,
  csrf,
  /** Whether cancelling now would fall outside the policy's free window. */
  lateCancel,
  copy,
}: {
  readonly booking: Reservation;
  readonly csrf: string;
  readonly lateCancel: boolean;
  readonly copy: MyReservationCopy;
}): React.JSX.Element {
  const offered = guestReservationActionsFor(booking.status);
  const [changing, setChanging] = useState(false);

  const [changeState, changeAction] = useActionState<
    ActionResult<Reservation> | undefined,
    FormData
  >(modifyReservation, IDLE);
  const [cancelState, cancelAction] = useActionState<
    ActionResult<Reservation> | undefined,
    FormData
  >(cancelReservation, IDLE);

  if (offered.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="reservation-settled">
        {copy.settled}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {offered.includes('modify') ? (
        changing ? (
          <form action={changeAction} className="space-y-3" data-testid="modify-form">
            <CsrfField token={csrf} />
            <input type="hidden" name="reservationId" value={booking.id} />
            <Input
              name="partySize"
              type="number"
              min={1}
              defaultValue={String(booking.partySize)}
              label={copy.partySize}
              error={errorFor(changeState, 'partySize')}
              data-testid="modify-party"
            />
            <Input
              name="specialRequests"
              defaultValue={booking.specialRequests ?? ''}
              label={copy.requests}
              error={errorFor(changeState, 'specialRequests')}
            />
            <FormError result={changeState} />
            <div className="flex gap-2">
              <SubmitButton pendingLabel={copy.changing}>{copy.change}</SubmitButton>
              <Button type="button" variant="ghost" onClick={() => setChanging(false)}>
                {copy.changeCancel}
              </Button>
            </div>
          </form>
        ) : (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setChanging(true)}
            data-testid="modify-open"
          >
            {copy.changeOpen}
          </Button>
        )
      ) : null}

      {offered.includes('cancel') ? (
        <form action={cancelAction} className="space-y-2" data-testid="cancel-form">
          <CsrfField token={csrf} />
          <input type="hidden" name="reservationId" value={booking.id} />
          <p className="text-sm text-foreground-muted" data-testid="cancel-warning">
            {lateCancel ? copy.cancelWarnFee : copy.cancelWarnFree}
          </p>
          <FormError result={cancelState} />
          <SubmitButton pendingLabel={copy.cancelling}>{copy.cancel}</SubmitButton>
        </form>
      ) : null}
    </div>
  );
}
