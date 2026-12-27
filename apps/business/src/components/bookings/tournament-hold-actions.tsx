'use client';

/**
 * Accept or decline a tournament's request (TASK-247c, `TRN-6`, `RST-7`; PRD §12
 * q1412, q1417), on the console and on the request's inbox thread.
 *
 * What is drawn is what the contracts machine allows from the request's status
 * (`tournamentHoldDecisionsFor` over `canTransitionVenueBooking`), the table the
 * API asks again under the venue lock. Accept is one press; Decline opens a box
 * for an optional note, one box on screen at a time. A success redirects (the
 * form leaves with the request it decided), so only a refusal is drawn here —
 * worded by its code in the reader's language, the API's own sentence otherwise.
 */

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import type { VenueBookingStatus } from '@jeiger/contracts';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  acceptTournamentHoldAction,
  declineTournamentHoldAction,
} from '@/actions/tournament-hold.actions';
import {
  tournamentHoldDecisionsFor,
  type TournamentHoldOrigin,
  type TournamentHoldRefusal,
} from '@/lib/tournament-holds';

export interface TournamentHoldActionCopy {
  readonly accept: string;
  readonly decline: string;
  readonly cancel: string;
  readonly note: string;
  readonly noteHint: string;
  readonly settled: string;
  readonly refusals: Readonly<Record<TournamentHoldRefusal, string>>;
}

type Action = (
  previous: ActionResult<null> | undefined,
  form: FormData,
) => Promise<ActionResult<null>>;

export function TournamentHoldActions({
  businessId,
  bookingId,
  status,
  origin,
  conversationId = '',
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly status: VenueBookingStatus;
  readonly origin: TournamentHoldOrigin;
  /** The thread the decision is taken from, when it is one. */
  readonly conversationId?: string;
  readonly csrfField: React.ReactNode;
  readonly copy: TournamentHoldActionCopy;
}): React.JSX.Element {
  const [declining, setDeclining] = useState(false);
  const decisions = tournamentHoldDecisionsFor(status);
  const hidden = { businessId, bookingId, origin, conversationId };

  if (decisions.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="tournament-hold-settled">
        {copy.settled}
      </p>
    );
  }

  return (
    <div className="space-y-4" data-testid="tournament-hold-actions">
      <div className="flex flex-wrap gap-3">
        {decisions.includes('accept') ? (
          <DecisionForm
            action={acceptTournamentHoldAction}
            csrfField={csrfField}
            hidden={hidden}
            label={copy.accept}
            copy={copy}
          >
            <Submit testId="tournament-hold-accept">{copy.accept}</Submit>
          </DecisionForm>
        ) : null}
        {decisions.includes('decline') && !declining ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setDeclining(true)}
            data-testid="tournament-hold-decline-open"
          >
            {copy.decline}
          </Button>
        ) : null}
      </div>

      {decisions.includes('decline') && declining ? (
        <DecisionForm
          action={declineTournamentHoldAction}
          csrfField={csrfField}
          hidden={hidden}
          label={copy.decline}
          copy={copy}
        >
          <label className="block space-y-1.5">
            <span className="type-label block">{copy.note}</span>
            <textarea
              name="notes"
              rows={2}
              maxLength={1000}
              placeholder={copy.noteHint}
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <Submit variant="secondary" testId="tournament-hold-decline">
              {copy.decline}
            </Submit>
            <Button type="button" variant="ghost" onClick={() => setDeclining(false)}>
              {copy.cancel}
            </Button>
          </div>
        </DecisionForm>
      ) : null}
    </div>
  );
}

function DecisionForm({
  action,
  csrfField,
  hidden,
  label,
  copy,
  children,
}: {
  readonly action: Action;
  readonly csrfField: React.ReactNode;
  readonly hidden: Readonly<Record<string, string>>;
  readonly label: string;
  readonly copy: TournamentHoldActionCopy;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [state, formAction] = useActionState<ActionResult<null> | undefined, FormData>(
    action,
    IDLE,
  );
  return (
    <form action={formAction} aria-label={label} className="space-y-3">
      {csrfField}
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      {state !== undefined && !state.ok ? (
        <p role="alert" className="text-sm text-danger" data-testid="tournament-hold-refusal">
          {refusalText(state.code, state.message, copy)}
        </p>
      ) : null}
    </form>
  );
}

/** A refusal in the reader's words when its code is one the surface knows. */
export function refusalText(
  code: string | undefined,
  message: string,
  copy: TournamentHoldActionCopy,
): string {
  if (code !== undefined && Object.hasOwn(copy.refusals, code)) {
    return copy.refusals[code as TournamentHoldRefusal];
  }
  return message;
}

function Submit({
  children,
  testId,
  variant,
}: {
  readonly children: React.ReactNode;
  readonly testId: string;
  readonly variant?: 'secondary';
}): React.JSX.Element {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      loading={pending}
      data-testid={testId}
      {...(variant === undefined ? {} : { variant })}
    >
      {children}
    </Button>
  );
}
