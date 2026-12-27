'use client';

/**
 * PDD §8.5's three actions on a Venue request (`RST-4`; P54).
 *
 * ## What is drawn is what the machine allows
 *
 * `canTransitionVenueBooking` is the contracts table the API enforces, asked
 * here so a declined request offers nothing and an accepted one offers nothing
 * either — a venue that can no longer host cancels the *event side*, it does
 * not un-accept. Drawing all three always and letting the API say no would
 * teach staff that half the buttons are decorative.
 *
 * This is presentation. `assertTransition` runs again at the API, under the
 * row's lock, which is what actually refuses a colleague who answered first.
 *
 * ## Propose time takes three controls, not two instants
 *
 * A date, a clock time and a length, because that is how somebody thinks about
 * it — "same Friday, an hour later, still two hours" — and because a pair of
 * `datetime-local` inputs gives two chances to typo an end before its start.
 * The values are the **venue's** wall clock: the zone travels in a hidden field
 * the server rendered, never the browser's own.
 *
 * ## Every form carries the conversation
 *
 * A decision changes the booking and the thread it is drawn in, and the action
 * revalidates both. The thread id is hidden here rather than looked up there so
 * a decision taken from the calendar — where there is no thread on screen —
 * still refreshes the inbox.
 */

import { useState } from 'react';
import {
  canTransitionVenueBooking,
  type VenueBooking,
  type VenueBookingStatus,
  type VenueUnitChoices,
} from '@jeiger/contracts';
import { Button, Checkbox, Input } from '@jeiger/ui';

import {
  acceptBookingAction,
  declineBookingAction,
  proposeTimeBookingAction,
} from '@/actions/venue-booking.actions';
import { ActionForm, Submit } from '@/components/action-form';

export interface BookingActionCopy {
  readonly accept: string;
  readonly decline: string;
  readonly proposeTime: string;
  readonly proposeOpen: string;
  readonly proposeCancel: string;
  readonly note: string;
  readonly noteHint: string;
  readonly date: string;
  readonly time: string;
  readonly duration: string;
  readonly accepted: string;
  readonly declined: string;
  readonly proposed: string;
  readonly settled: string;
  /** TASK-241a follow-up: the court picker on Accept. */
  readonly units?: {
    readonly legend: string;
    readonly hint: string;
    readonly taken: string;
  };
}

export function BookingActions({
  booking,
  businessId,
  timezone,
  csrfField,
  copy,
  unitChoices = null,
}: {
  /** TASK-241a follow-up: the courts this acceptance may give; null when not in play. */
  readonly unitChoices?: VenueUnitChoices | null;
  readonly booking: VenueBooking;
  readonly businessId: string;
  /** The venue's IANA zone — what the typed date and time are read as. */
  readonly timezone: string;
  readonly csrfField: React.ReactNode;
  readonly copy: BookingActionCopy;
}): React.JSX.Element {
  const [proposing, setProposing] = useState(false);
  const [declining, setDeclining] = useState(false);

  const allows = (to: VenueBookingStatus): boolean => canTransitionVenueBooking(booking.status, to);
  const hidden = {
    businessId,
    bookingId: booking.id,
    conversationId: booking.conversationId ?? '',
  };

  if (!allows('accepted') && !allows('declined') && !allows('proposed_time')) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="booking-settled">
        {copy.settled}
      </p>
    );
  }

  return (
    <div className="space-y-4" data-testid="booking-actions">
      {/*
       * Accept is one press; Decline and Propose time each open a panel.
       *
       * The first draft put a "Note to the organizer" textarea inside all three
       * forms, side by side — two controls with the same label visible at once,
       * which is a duplicate-label problem for a screen reader and a "which box
       * did I type in?" problem for everybody else. Accepting rarely needs a
       * note; declining and proposing are exactly when somebody wants to say
       * why, so those are where the box lives, one at a time.
       */}
      <div className="flex flex-wrap gap-3">
        {allows('accepted') ? (
          <ActionForm
            action={acceptBookingAction}
            csrfField={csrfField}
            hidden={hidden}
            label={copy.accept}
            success={copy.accepted}
            className="space-y-2"
          >
            {unitChoices === null || copy.units === undefined ? null : (
              <fieldset className="space-y-2" data-testid="booking-units">
                <legend className="type-label">
                  {copy.units.legend.replace('{count}', String(unitChoices.requested))}
                </legend>
                <div className="flex flex-wrap gap-3">
                  {unitChoices.units.map((unit) => (
                    <Checkbox
                      key={unit.id}
                      name="unitId"
                      value={unit.id}
                      disabled={!unit.free}
                      label={unit.free ? unit.label : `${unit.label} (${copy.units?.taken ?? ''})`}
                    />
                  ))}
                </div>
                <p className="text-xs text-foreground-muted">{copy.units.hint}</p>
              </fieldset>
            )}
            <Submit data-testid="booking-accept">{copy.accept}</Submit>
          </ActionForm>
        ) : null}

        {allows('declined') && !declining ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDeclining(true);
              setProposing(false);
            }}
            data-testid="booking-decline-open"
          >
            {copy.decline}
          </Button>
        ) : null}

        {allows('proposed_time') && !proposing ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setProposing(true);
              setDeclining(false);
            }}
            data-testid="booking-propose-open"
          >
            {copy.proposeOpen}
          </Button>
        ) : null}
      </div>

      {allows('declined') && declining ? (
        <ActionForm
          action={declineBookingAction}
          csrfField={csrfField}
          hidden={hidden}
          label={copy.decline}
          success={copy.declined}
        >
          <NoteField copy={copy} />
          <div className="flex flex-wrap gap-3">
            <Submit variant="secondary" data-testid="booking-decline">
              {copy.decline}
            </Submit>
            <Button type="button" variant="ghost" onClick={() => setDeclining(false)}>
              {copy.proposeCancel}
            </Button>
          </div>
        </ActionForm>
      ) : null}

      {allows('proposed_time') && proposing ? (
        <ActionForm
          action={proposeTimeBookingAction}
          csrfField={csrfField}
          hidden={{ ...hidden, timezone }}
          label={copy.proposeTime}
          success={copy.proposed}
        >
          <div className="flex flex-wrap items-end gap-3">
            <Input
              name="date"
              type="date"
              label={copy.date}
              required
              defaultValue={localPart(booking.slotStart, timezone, 'date')}
            />
            <Input
              name="time"
              type="time"
              label={copy.time}
              required
              defaultValue={localPart(booking.slotStart, timezone, 'time')}
            />
            <Input
              name="durationMin"
              type="number"
              min={1}
              label={copy.duration}
              required
              defaultValue={String(minutesBetween(booking.slotStart, booking.slotEnd))}
            />
          </div>
          <NoteField copy={copy} />
          <div className="flex flex-wrap gap-3">
            <Submit data-testid="booking-propose">{copy.proposeTime}</Submit>
            <Button type="button" variant="ghost" onClick={() => setProposing(false)}>
              {copy.proposeCancel}
            </Button>
          </div>
        </ActionForm>
      ) : null}
    </div>
  );
}

function NoteField({ copy }: { readonly copy: BookingActionCopy }): React.JSX.Element {
  return (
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
  );
}

/**
 * The date or clock time of an instant in a named zone, for an input's default.
 *
 * `Intl.DateTimeFormat` with `en-CA` yields `YYYY-MM-DD` and `en-GB` with
 * `hour12: false` yields `HH:MM` — the two formats `<input type="date">` and
 * `<input type="time">` actually take, which is why the locale is pinned here
 * rather than left to the reader's. An unknown zone falls back to the empty
 * string so the control is simply blank rather than throwing during render.
 */
function localPart(iso: string, timezone: string, part: 'date' | 'time'): string {
  try {
    const instant = new Date(iso);
    if (part === 'date') {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(instant);
    }
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(instant);
  } catch {
    return '';
  }
}

function minutesBetween(start: string, end: string): number {
  const minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60_000);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : 120;
}
