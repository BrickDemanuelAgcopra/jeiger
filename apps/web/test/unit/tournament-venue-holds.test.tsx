/**
 * TASK-247c · `TRN-6`, `RST-7`, `TRN-10` (PRD §12 q1412, q1415–q1417): the
 * organizer's venue requests and four-ball stroke play on the web.
 *
 * - A request form is read into the division, the round and the venue offer
 *   (`<businessId>:<venueTypeId>`); a missing or foreign value is named.
 * - Withdraw is offered exactly where the venue booking machine allows
 *   `cancelled`, swept over every status.
 * - A venue-hold refusal is worded by its problem (en and es), an unknown
 *   problem generically, never in the API's English.
 * - The panel lists each request (a bowling round's lanes with the venue's
 *   unit), draws Withdraw only on a standing one, asks for a search before a
 *   request, and submits the radio the organizer chose.
 * - A four-ball side's card draws both partners' holes and reads them back
 *   partner by partner; both languages label `four_ball_stroke`.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GOLF_COMPETITIONS,
  VENUE_BOOKING_STATUSES,
  VENUE_BOOKING_TRANSITIONS,
  type TournamentScorecardsView,
  type TournamentVenueHoldView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { scorecardInputOf } from '@/lib/tournament-scorecards';
import {
  VENUE_HOLD_FIELDS,
  VENUE_HOLD_PROBLEMS,
  canWithdrawVenueHold,
  sortVenueHolds,
  venueHoldProblemOf,
  venueHoldProblemOfCode,
  venueHoldRequestOf,
  venueOfferOf,
  venueOfferValue,
  venueSearchOf,
} from '@/lib/tournament-venue-holds';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { recordScorecard, requestVenueHold, withdrawVenueHold } = vi.hoisted(() => ({
  recordScorecard: vi.fn(),
  requestVenueHold: vi.fn(),
  withdrawVenueHold: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => ({
  recordScorecard,
  requestVenueHold,
  withdrawVenueHold,
}));

const { VenueHoldPanel } = await import('@/components/tournaments/venue-hold-panel');
const { ScorecardPanel } = await import('@/components/tournaments/scorecard-controls');

afterEach(() => {
  cleanup();
  requestVenueHold.mockReset();
  withdrawVenueHold.mockReset();
});

const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000310';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000320';
const BUSINESS = '0193a7c2-5d1e-4b3f-8a9c-000000000330';
const TYPE = '0193a7c2-5d1e-4b3f-8a9c-000000000340';
const BOOKING_A = '0193a7c2-5d1e-4b3f-8a9c-000000000351';
const BOOKING_B = '0193a7c2-5d1e-4b3f-8a9c-000000000352';
const UNIT = '0193a7c2-5d1e-4b3f-8a9c-000000000361';
const ENTRY = '0193a7c2-5d1e-4b3f-8a9c-000000000371';

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

function withIntl(node: React.ReactNode, locale: 'en' | 'es' = 'en'): React.ReactNode {
  return (
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

function hold(overrides: Partial<TournamentVenueHoldView> = {}): TournamentVenueHoldView {
  return {
    bookingId: BOOKING_A,
    businessId: BUSINESS,
    venueTypeId: TYPE,
    round: 1,
    start: 'tee_times',
    startsAt: '2027-05-01T08:00:00.000Z',
    endsAt: '2027-05-01T10:10:00.000Z',
    players: 12,
    status: 'requested',
    held: false,
    decidedAt: null,
    notes: null,
    ...overrides,
  };
}

describe('reading a venue request (q1417)', () => {
  it('reads the division, the round and the offer the radio names', () => {
    const read = venueHoldRequestOf(
      formOf({
        [VENUE_HOLD_FIELDS.division]: DIVISION,
        [VENUE_HOLD_FIELDS.round]: '2',
        [VENUE_HOLD_FIELDS.offer]: venueOfferValue(BUSINESS, TYPE),
      }),
      4,
    );
    expect(read).toEqual({
      ok: true,
      divisionId: DIVISION,
      round: 2,
      input: { businessId: BUSINESS, venueTypeId: TYPE },
    });
  });

  it('names every box that is missing or wrong', () => {
    expect(venueHoldRequestOf(formOf({ [VENUE_HOLD_FIELDS.round]: '5' }), 4)).toEqual({
      ok: false,
      paths: [VENUE_HOLD_FIELDS.division, VENUE_HOLD_FIELDS.round, VENUE_HOLD_FIELDS.offer],
    });
    expect(
      venueHoldRequestOf(
        formOf({
          [VENUE_HOLD_FIELDS.division]: DIVISION,
          [VENUE_HOLD_FIELDS.round]: '0',
          [VENUE_HOLD_FIELDS.offer]: `${BUSINESS}:${TYPE}:extra`,
        }),
        4,
      ),
    ).toEqual({ ok: false, paths: [VENUE_HOLD_FIELDS.round, VENUE_HOLD_FIELDS.offer] });
  });

  it('reads an offer only as two ids', () => {
    expect(venueOfferOf(venueOfferValue(BUSINESS, TYPE))).toEqual({
      businessId: BUSINESS,
      venueTypeId: TYPE,
    });
    expect(venueOfferOf(`${BUSINESS}:not-an-id`)).toBeNull();
    expect(venueOfferOf(BUSINESS)).toBeNull();
    expect(venueOfferOf(undefined)).toBeNull();
  });

  it('runs a search only for text, cut to the API’s bound', () => {
    expect(venueSearchOf(undefined)).toBeUndefined();
    expect(venueSearchOf('   ')).toBeUndefined();
    expect(venueSearchOf(['a', 'b'])).toBeUndefined();
    expect(venueSearchOf('  Pine Links ')).toBe('Pine Links');
    expect(venueSearchOf('x'.repeat(250))).toHaveLength(200);
  });
});

describe('what the console draws for a request', () => {
  it('offers Withdraw exactly where the machine allows cancelled', () => {
    for (const status of VENUE_BOOKING_STATUSES) {
      expect(canWithdrawVenueHold({ status }), status).toBe(
        VENUE_BOOKING_TRANSITIONS[status].includes('cancelled'),
      );
    }
  });

  it('lists requests by round, then window', () => {
    const later = hold({ bookingId: BOOKING_B, round: 1, startsAt: '2027-05-02T08:00:00.000Z' });
    const second = hold({ bookingId: BOOKING_A, round: 2 });
    const first = hold({ bookingId: BOOKING_A, round: 1 });
    expect(sortVenueHolds([second, later, first])).toEqual([first, later, second]);
  });

  it('names a refusal by its problem, and anything unknown generically', () => {
    expect(venueHoldProblemOf('venue_hold_exists', undefined)).toBe('exists');
    for (const problem of VENUE_HOLD_PROBLEMS) {
      expect(venueHoldProblemOf('venue_hold_invalid', problem)).toBe(problem);
      expect(venueHoldProblemOfCode(`venue:${problem}`)).toBe(problem);
    }
    expect(venueHoldProblemOf('venue_hold_invalid', 'something_new')).toBe('other');
    expect(venueHoldProblemOfCode('venue:something_new')).toBe('other');
    expect(venueHoldProblemOfCode('tournament:not_found')).toBeUndefined();
    expect(venueHoldProblemOfCode(undefined)).toBeUndefined();
  });

  it('words every problem in both languages', () => {
    for (const messages of [en, es]) {
      const problems = messages.tournaments.manage.venueHold.problem as Record<string, string>;
      for (const problem of [...VENUE_HOLD_PROBLEMS, 'exists', 'other']) {
        expect(problems[problem], problem).toBeTruthy();
      }
      const statuses = messages.tournaments.manage.venueHold.status as Record<string, string>;
      for (const status of VENUE_BOOKING_STATUSES) expect(statuses[status], status).toBeTruthy();
    }
  });
});

describe('the venue panel', () => {
  const base = {
    csrf: 'c',
    tournamentId: TOURNAMENT,
    timezone: 'UTC',
    searchAction: `/tournaments/${TOURNAMENT}/manage`,
    divisions: [{ id: DIVISION, name: 'Open' }],
    rounds: 2,
  };

  it('lists a bowling round’s lanes and draws Withdraw only on a standing request', () => {
    render(
      withIntl(
        <VenueHoldPanel
          {...base}
          holds={{
            ok: true,
            items: [
              hold({
                bookingId: BOOKING_A,
                start: 'lanes',
                status: 'accepted',
                held: true,
                lanes: [{ lane: 3, unitId: UNIT, label: 'Lane 7' }],
                notes: 'Shoes included',
                decidedAt: '2027-04-20T12:00:00.000Z',
              }),
              hold({ bookingId: BOOKING_B, round: 2, status: 'declined' }),
            ],
          }}
          query={undefined}
          choices={[]}
        />,
      ),
    );
    const rows = screen.getAllByTestId('venue-hold');
    expect(rows.map((row) => row.dataset['status'])).toEqual(['accepted', 'declined']);
    expect(screen.getByTestId('venue-hold-lanes').textContent).toContain('Lane 3 → Lane 7');
    expect(screen.getByTestId('venue-hold-notes').textContent).toContain('Shoes included');
    expect(screen.getAllByTestId('venue-hold-withdraw')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Withdraw the request for round 1' })).toBeTruthy();
    // No search yet: no request form, a sentence asking for one.
    expect(screen.queryByTestId('venue-hold-request')).toBeNull();
    expect(screen.getByText(en.tournaments.manage.venueHold.searchFirst)).toBeTruthy();
  });

  it('says the requests could not be read rather than "none"', () => {
    render(
      withIntl(
        <VenueHoldPanel {...base} holds={{ ok: false, items: [] }} query="Pine" choices={null} />,
      ),
    );
    expect(screen.getByText(en.tournaments.manage.venueHold.unreadable)).toBeTruthy();
    expect(screen.getByText(en.tournaments.manage.venueHold.searchUnreadable)).toBeTruthy();
  });

  it('submits the offer, division and round the organizer chose', () => {
    requestVenueHold.mockResolvedValue({ ok: true, data: null });
    render(
      withIntl(
        <VenueHoldPanel
          {...base}
          holds={{ ok: true, items: [] }}
          query="Pine"
          choices={[{ id: BUSINESS, name: 'Pine Links', offers: [{ id: TYPE, name: 'Golf' }] }]}
        />,
      ),
    );
    fireEvent.click(screen.getByLabelText('Golf'));
    fireEvent.change(screen.getByLabelText('Round'), { target: { value: '2' } });
    const form = screen.getByTestId('venue-hold-request') as HTMLFormElement;
    const data = new FormData(form);
    const fields: Record<string, string> = {};
    for (const [name, value] of data.entries()) fields[name] = String(value);
    expect(fields['tournamentId']).toBe(TOURNAMENT);
    expect(venueHoldRequestOf(formOf(fields), 2)).toEqual({
      ok: true,
      divisionId: DIVISION,
      round: 2,
      input: { businessId: BUSINESS, venueTypeId: TYPE },
    });
  });

  it('words a refusal by its problem in Spanish too', async () => {
    requestVenueHold.mockResolvedValue({
      ok: false,
      message: 'The course cannot be asked for this round.',
      code: 'venue:no_lanes',
      fieldErrors: [],
    });
    render(
      withIntl(
        <VenueHoldPanel
          {...base}
          holds={{ ok: true, items: [] }}
          query="Bolera"
          choices={[{ id: BUSINESS, name: 'Bolera', offers: [{ id: TYPE, name: 'Bolos' }] }]}
        />,
        'es',
      ),
    );
    fireEvent.click(screen.getByLabelText('Bolos'));
    fireEvent.submit(screen.getByTestId('venue-hold-request'));
    const alert = await screen.findByTestId('venue-hold-refusal');
    expect(alert.dataset['problem']).toBe('no_lanes');
    expect(alert.textContent).toBe(es.tournaments.manage.venueHold.problem.no_lanes);
  });
});

describe('a four-ball side’s card (q1415)', () => {
  const view: TournamentScorecardsView = {
    divisionId: DIVISION,
    sport: 'golf',
    rounds: 1,
    slots: 9,
    players: 2,
    fourBall: true,
    cards: [
      {
        id: null,
        entryId: ENTRY,
        displayName: 'Ana & Bea',
        round: 1,
        startsAt: null,
        startHole: null,
        group: null,
        squad: null,
        lane: null,
        scores: [],
        golfPlayers: [],
        bowlingPlayers: [],
        version: 0,
        recordedAt: null,
        canRecord: true,
      },
    ],
  };

  it('draws both partners’ holes and reads them back partner by partner', () => {
    render(
      withIntl(<ScorecardPanel csrf="t" tournamentId={TOURNAMENT} cards={view} timezone="UTC" />),
    );
    expect(screen.getByLabelText('Partner 1, hole 9')).toBeTruthy();
    expect(screen.getByLabelText('Partner 2, hole 1')).toBeTruthy();
    const form = screen.getByTestId('scorecard-form') as HTMLFormElement;
    const data = new FormData(form);
    expect(data.get('slots')).toBe('18');
    expect(data.get('players')).toBe('2');
    const fields: Record<string, string> = {};
    for (const [name, value] of data.entries()) fields[name] = String(value);
    for (let index = 0; index < 18; index += 1) {
      fields[`score-${String(index)}`] = String(index < 9 ? 4 : 5);
    }
    for (const player of [0, 1]) {
      fields[`index-${String(player)}`] = player === 0 ? '10.4' : '15';
      fields[`source-${String(player)}`] = 'GHIN';
      fields[`date-${String(player)}`] = '2027-03-01';
    }
    const read = scorecardInputOf(formOf(fields));
    expect(read).toMatchObject({
      ok: true,
      input: {
        sport: 'golf',
        scores: [...Array.from({ length: 9 }, () => 4), ...Array.from({ length: 9 }, () => 5)],
        players: [{ handicapIndex: 10.4 }, { handicapIndex: 15 }],
      },
    });
  });

  it('labels every golf competition in both languages', () => {
    for (const messages of [en, es]) {
      const kinds = messages.tournaments.page.rules.competitionKind as Record<string, string>;
      const boards = messages.tournaments.leaderboard.competition as Record<string, string>;
      for (const competition of GOLF_COMPETITIONS) {
        expect(kinds[competition], competition).toBeTruthy();
        expect(boards[competition], competition).toBeTruthy();
      }
    }
  });
});
