'use client';

/**
 * Confirming a held table (`RST-1`; P81b).
 *
 * ## The hold is running while this is on screen
 *
 * Five minutes by default (`reservation.hold_minutes`), and the countdown says
 * so — because the alternative is somebody typing carefully and being told the
 * table is gone with no warning that a clock was running. It paints first from
 * a **server-supplied** instant so the first frame is identical on both sides,
 * then ticks; it is not a live region, because a number changing every second
 * announced every second is unusable.
 *
 * ## The card step is the restaurant's policy, and it holds nothing here
 *
 * `cardRequiredFor` is the contracts rule the API asks. When it is true the
 * guest names one of their **already saved** cards by JEIGER's own id: no card
 * detail transits this app, the reservation records that a card is on file,
 * and — per PRD §12 q537 — nothing is charged. A guest with no saved card is
 * told where to add one rather than shown an empty picker.
 */

import { useActionState, useEffect, useState } from 'react';
import type { PaymentMethod, Reservation } from '@jeiger/contracts';
import { Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { confirmReservation } from '@/actions/reservation.actions';
import { CsrfField, FormError, SubmitButton, errorFor } from '@/components/forms/form-parts';
import { minutesUntil } from '@/lib/reservation-view';

export interface ConfirmCopy {
  readonly guestName: string;
  readonly phone: string;
  readonly phoneHint: string;
  readonly email: string;
  readonly requests: string;
  readonly card: string;
  readonly cardHint: string;
  readonly noCard: string;
  readonly confirm: string;
  readonly confirming: string;
  readonly holdLeft: string;
  readonly holdGone: string;
}

export function ConfirmForm({
  csrf,
  hold,
  cardNeeded,
  cards,
  nowIso,
  copy,
}: {
  readonly csrf: string;
  readonly hold: Reservation;
  /** `cardRequiredFor(policy, partySize)`, asked on the server. */
  readonly cardNeeded: boolean;
  readonly cards: readonly PaymentMethod[];
  /** The server's instant at render, so the first paint matches. */
  readonly nowIso: string;
  readonly copy: ConfirmCopy;
}): React.JSX.Element {
  const [state, action] = useActionState<ActionResult<Reservation> | undefined, FormData>(
    confirmReservation,
    IDLE,
  );

  const expires = hold.holdExpiresAt;
  const [left, setLeft] = useState(() =>
    expires === null ? null : minutesUntil(expires, new Date(nowIso)),
  );

  useEffect(() => {
    if (expires === null) return undefined;
    const tick = setInterval(() => setLeft(minutesUntil(expires, new Date())), 15_000);
    return () => clearInterval(tick);
  }, [expires]);

  return (
    <form action={action} className="space-y-4" data-testid="confirm-form">
      <CsrfField token={csrf} />
      <input type="hidden" name="reservationId" value={hold.id} />

      {left === null ? null : (
        // Not a live region: a countdown announced on every change would talk
        // over everything else on the page.
        <p className="text-sm text-foreground-muted" data-testid="hold-countdown">
          {left === 0 ? copy.holdGone : copy.holdLeft.replace('{minutes}', String(left))}
        </p>
      )}

      <Input
        name="guestName"
        label={copy.guestName}
        autoComplete="name"
        required
        error={errorFor(state, 'guestName')}
        data-testid="confirm-name"
      />
      <Input
        name="phone"
        type="tel"
        label={copy.phone}
        hint={copy.phoneHint}
        autoComplete="tel"
        required
        error={errorFor(state, 'phone')}
        data-testid="confirm-phone"
      />
      <Input
        name="email"
        type="email"
        label={copy.email}
        autoComplete="email"
        error={errorFor(state, 'email')}
      />
      <Input
        name="specialRequests"
        label={copy.requests}
        error={errorFor(state, 'specialRequests')}
        data-testid="confirm-requests"
      />

      {cardNeeded ? (
        <fieldset className="space-y-2" data-testid="confirm-card">
          <legend className="text-sm font-medium">{copy.card}</legend>
          <p className="text-sm text-foreground-muted">{copy.cardHint}</p>
          {cards.length === 0 ? (
            <p className="text-sm" data-testid="confirm-no-card">
              {copy.noCard}
            </p>
          ) : (
            <ul className="space-y-1">
              {cards.map((card, index) => (
                <li key={card.id}>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="paymentMethodId"
                      value={card.id}
                      defaultChecked={index === 0}
                      data-testid="confirm-card-choice"
                    />
                    {/*
                      The only detail PCI permits and a person needs to
                      recognise their own card. Nothing else about it has ever
                      been on this origin.
                    */}
                    <span>
                      {card.brand ?? card.kind} ···· {card.last4 ?? '????'}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
      ) : null}

      <FormError result={state} />
      <SubmitButton pendingLabel={copy.confirming}>{copy.confirm}</SubmitButton>
    </form>
  );
}
