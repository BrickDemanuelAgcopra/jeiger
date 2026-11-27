/**
 * The course's answer to a tournament's request (TASK-247c · `TRN-6`, `RST-7`;
 * PRD §12 q1412, q1417).
 *
 * What is drawn is held to the contracts machine the API asks under its lock,
 * swept over every status in both directions; the landing is a closed list and
 * never a path the browser chose; every refusal code and outcome is worded in
 * both catalogues; and the rendered form sends what the action reads.
 */

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { VENUE_BOOKING_STATUSES, canTransitionVenueBooking } from '@jeiger/contracts';

const actions = vi.hoisted(() => ({
  acceptTournamentHoldAction: vi.fn(async (_previous: unknown, _form: FormData) => undefined),
  declineTournamentHoldAction: vi.fn(async (_previous: unknown, _form: FormData) => ({
    ok: false as const,
    message: 'The API’s own sentence.',
    fieldErrors: [],
    code: 'unit_taken',
  })),
}));
vi.mock('@/actions/tournament-hold.actions', () => actions);

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import {
  TournamentHoldActions,
  refusalText,
  type TournamentHoldActionCopy,
} from '@/components/bookings/tournament-hold-actions';
import {
  TOURNAMENT_HOLD_OUTCOMES,
  TOURNAMENT_HOLD_REFUSALS,
  tournamentHoldDecisionsFor,
  tournamentHoldLanding,
  tournamentHoldOutcomeOf,
  tournamentHoldOutcomeOfDecision,
  tournamentHoldRefusalOf,
} from '@/lib/tournament-holds';

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const BOOKING = '00000000-0000-4000-8000-000000000002';
const THREAD = '00000000-0000-4000-8000-000000000003';

const copy: TournamentHoldActionCopy = {
  accept: 'Accept',
  decline: 'Decline',
  cancel: 'Never mind',
  note: 'Note to the organizer (optional)',
  noteHint: 'Anything they should know.',
  settled: 'Nothing left to do.',
  refusals: {
    not_found: 'Gone.',
    illegal_transition: 'Already answered.',
    unit_taken: 'Something is in the way.',
    not_bookable: 'Not bookable.',
  },
};

describe('what the machine allows', () => {
  it.each(VENUE_BOOKING_STATUSES)('from %s, draws exactly the moves the table allows', (status) => {
    const drawn = tournamentHoldDecisionsFor(status);
    expect(drawn.includes('accept')).toBe(canTransitionVenueBooking(status, 'accepted'));
    expect(drawn.includes('decline')).toBe(canTransitionVenueBooking(status, 'declined'));
  });

  it('offers both on a fresh request and nothing once it is decided', () => {
    expect(tournamentHoldDecisionsFor('requested')).toEqual(['accept', 'decline']);
    expect(tournamentHoldDecisionsFor('declined')).toEqual([]);
    expect(tournamentHoldDecisionsFor('cancelled')).toEqual([]);
  });
});

describe('where a decision lands', () => {
  it('maps each decision to its outcome', () => {
    expect(tournamentHoldOutcomeOfDecision('accept')).toBe('accepted');
    expect(tournamentHoldOutcomeOfDecision('decline')).toBe('declined');
  });

  it('lands on the console, or on the thread it was taken from', () => {
    expect(tournamentHoldLanding(BUSINESS, 'console', '', 'accepted')).toBe(
      `/b/${BUSINESS}/bookings/tournaments?done=accepted`,
    );
    expect(tournamentHoldLanding(BUSINESS, 'thread', THREAD, 'declined')).toBe(
      `/b/${BUSINESS}/inbox/${THREAD}?done=declined`,
    );
  });

  it('never lands on a thread id that is not one', () => {
    expect(tournamentHoldLanding(BUSINESS, 'thread', '../../evil', 'accepted')).toBe(
      `/b/${BUSINESS}/bookings/tournaments?done=accepted`,
    );
    expect(tournamentHoldLanding(BUSINESS, 'elsewhere', THREAD, 'accepted')).toBe(
      `/b/${BUSINESS}/bookings/tournaments?done=accepted`,
    );
  });

  it('reads ?done= through the closed list', () => {
    for (const outcome of TOURNAMENT_HOLD_OUTCOMES) {
      expect(tournamentHoldOutcomeOf(outcome)).toBe(outcome);
    }
    expect(tournamentHoldOutcomeOf('held')).toBeUndefined();
    expect(tournamentHoldOutcomeOf(['accepted'])).toBeUndefined();
    expect(tournamentHoldOutcomeOf(undefined)).toBeUndefined();
  });
});

describe('the words', () => {
  const blocks = [
    ['en', messages.bookings.tournaments],
    ['es', esMessages.bookings.tournaments],
  ] as const;

  it.each(blocks)('%s words every refusal, outcome and start', (_language, block) => {
    for (const refusal of TOURNAMENT_HOLD_REFUSALS) {
      expect(block.actions.refusals[refusal].length).toBeGreaterThan(0);
    }
    for (const outcome of TOURNAMENT_HOLD_OUTCOMES) {
      expect(block.done[outcome].length).toBeGreaterThan(0);
    }
    for (const start of ['tee_times', 'shotgun', 'lanes'] as const) {
      expect(block.starts[start].length).toBeGreaterThan(0);
    }
  });

  it('keeps a refusal it knows as its code, and words it; anything else is the API’s', () => {
    for (const refusal of TOURNAMENT_HOLD_REFUSALS) {
      expect(tournamentHoldRefusalOf(refusal)).toBe(refusal);
      expect(refusalText(refusal, 'api', copy)).toBe(copy.refusals[refusal]);
    }
    expect(tournamentHoldRefusalOf('capacity')).toBeUndefined();
    expect(tournamentHoldRefusalOf(7)).toBeUndefined();
    expect(refusalText('toString', 'The API’s own sentence.', copy)).toBe(
      'The API’s own sentence.',
    );
    expect(refusalText(undefined, 'The API’s own sentence.', copy)).toBe('The API’s own sentence.');
  });
});

describe('the decision forms', () => {
  it('draws nothing to press on a settled request, and says so', () => {
    render(
      <TournamentHoldActions
        businessId={BUSINESS}
        bookingId={BOOKING}
        status="declined"
        origin="console"
        csrfField={null}
        copy={copy}
      />,
    );
    expect(screen.getByTestId('tournament-hold-settled')).toHaveTextContent(copy.settled);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('sends the request, the screen and the thread with Accept', () => {
    render(
      <TournamentHoldActions
        businessId={BUSINESS}
        bookingId={BOOKING}
        status="requested"
        origin="thread"
        conversationId={THREAD}
        csrfField={null}
        copy={copy}
      />,
    );
    const form = screen.getByRole('form', { name: 'Accept' }) as HTMLFormElement;
    expect(Object.fromEntries(new FormData(form))).toEqual({
      businessId: BUSINESS,
      bookingId: BOOKING,
      origin: 'thread',
      conversationId: THREAD,
    });
  });

  it('opens one note box for Decline, and words a refusal by its code', async () => {
    const user = userEvent.setup();
    render(
      <TournamentHoldActions
        businessId={BUSINESS}
        bookingId={BOOKING}
        status="requested"
        origin="console"
        csrfField={null}
        copy={copy}
      />,
    );
    expect(screen.queryByLabelText(copy.note)).toBeNull();
    await user.click(screen.getByTestId('tournament-hold-decline-open'));
    await user.type(screen.getByLabelText(copy.note), 'Club championship that day.');
    const form = screen.getByRole('form', { name: 'Decline' }) as HTMLFormElement;
    expect(new FormData(form).get('notes')).toBe('Club championship that day.');
    await user.click(screen.getByTestId('tournament-hold-decline'));
    expect(actions.declineTournamentHoldAction).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('tournament-hold-refusal')).toHaveTextContent(
      copy.refusals.unit_taken,
    );
  });
});
