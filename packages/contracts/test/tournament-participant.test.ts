/**
 * A player's controls and a locked draw's layout (`TRN-4`, `TRN-9`; TASK-244g).
 *
 * Swept over every admission state and every tournament status, against the
 * rules `TournamentRegistrationService` applies before each write.
 */

import { describe, expect, it } from 'vitest';

import {
  ADMISSION_STATES,
  ADMISSION_TRANSITIONS,
  TOURNAMENT_STATUSES,
  canTransition,
  myDivisionEntry,
  tournamentBracketRounds,
  tournamentEntryActions,
  tournamentPath,
  tournamentPoolLetter,
  tournamentPools,
  type MyTournamentEntryView,
  type TournamentEntryView,
  type TournamentMatchView,
  type TournamentStageView,
} from '../src/index.js';

const ID = (n: number): string => `7a444444-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = ID(1);
const PARTNER = ID(2);
const NOW = new Date('2026-12-01T10:00:00.000Z');
const LATER = '2026-12-02T10:00:00.000Z';
const EARLIER = '2026-11-30T10:00:00.000Z';

function entry(overrides: Partial<TournamentEntryView> = {}): TournamentEntryView {
  return {
    id: ID(10),
    tournamentId: ID(20),
    divisionId: ID(30),
    displayName: 'Ana / Bo',
    paymentRail: null,
    paymentDueAt: null,
    payments: [],
    admission: 'confirmed',
    payment: 'not_required',
    seed: null,
    offerExpiresAt: null,
    members: [
      {
        userId: ME,
        displayName: 'Ana',
        role: 'captain',
        status: 'accepted',
        inviteExpiresAt: null,
      },
    ],
    createdAt: EARLIER,
    ...overrides,
  };
}

const invitedPartner = (expires: string | null = LATER): TournamentEntryView['members'] => [
  {
    userId: PARTNER,
    displayName: 'Ana',
    role: 'captain',
    status: 'accepted',
    inviteExpiresAt: null,
  },
  { userId: ME, displayName: 'Bo', role: 'partner', status: 'invited', inviteExpiresAt: expires },
];

describe('tournamentEntryActions', () => {
  it('offers Withdraw to an accepted member exactly where the machine reaches withdrawn', () => {
    for (const admission of ADMISSION_STATES) {
      const actions = tournamentEntryActions(entry({ admission }), ME, 'registration_open', NOW);
      expect(actions.includes('withdraw')).toBe(
        canTransition(ADMISSION_TRANSITIONS, admission, 'withdrawn'),
      );
    }
  });

  it('draws nothing on a finished tournament, or for somebody not on the entry', () => {
    for (const status of ['completed', 'cancelled', 'archived'] as const) {
      expect(tournamentEntryActions(entry(), ME, status, NOW)).toEqual([]);
    }
    expect(tournamentEntryActions(entry(), ID(99), 'registration_open', NOW)).toEqual([]);
  });

  it('lets an invited partner accept or decline while places move, and only decline after', () => {
    for (const status of TOURNAMENT_STATUSES) {
      const actions = tournamentEntryActions(
        entry({ admission: 'pending_partner', members: invitedPartner() }),
        ME,
        status,
        NOW,
      );
      if (['completed', 'cancelled', 'archived'].includes(status)) {
        expect(actions).toEqual([]);
      } else if (status === 'registration_open' || status === 'registration_closed') {
        expect(actions).toEqual(['accept_partner', 'decline_partner']);
      } else {
        expect(actions).toEqual(['decline_partner']);
      }
    }
  });

  it('hides Accept on a lapsed invitation, and never offers an invited partner Withdraw', () => {
    expect(
      tournamentEntryActions(
        entry({ admission: 'pending_partner', members: invitedPartner(EARLIER) }),
        ME,
        'registration_open',
        NOW,
      ),
    ).toEqual(['decline_partner']);
    expect(
      tournamentEntryActions(
        entry({ admission: 'withdrawn', members: invitedPartner() }),
        ME,
        'registration_open',
        NOW,
      ),
    ).toEqual([]);
  });

  it('offers the waitlist place to the captain alone, while the offer stands', () => {
    const offered = entry({ admission: 'offered', offerExpiresAt: LATER });
    expect(tournamentEntryActions(offered, ME, 'registration_open', NOW)).toEqual([
      'accept_offer',
      'withdraw',
    ]);
    expect(
      tournamentEntryActions({ ...offered, offerExpiresAt: EARLIER }, ME, 'registration_open', NOW),
    ).toEqual(['withdraw']);
    const asPartner = entry({
      admission: 'offered',
      offerExpiresAt: LATER,
      members: [
        {
          userId: PARTNER,
          displayName: 'Ana',
          role: 'captain',
          status: 'accepted',
          inviteExpiresAt: null,
        },
        {
          userId: ME,
          displayName: 'Bo',
          role: 'partner',
          status: 'accepted',
          inviteExpiresAt: null,
        },
      ],
    });
    expect(tournamentEntryActions(asPartner, ME, 'registration_open', NOW)).toEqual(['withdraw']);
  });
});

const row = (view: TournamentEntryView): MyTournamentEntryView => ({
  entry: view,
  tournamentTitle: 'Winter Open',
  tournamentStatus: 'registration_open',
  divisionName: 'Mixed doubles',
});

describe('myDivisionEntry', () => {
  it('finds the standing entry the API would answer already_entered for', () => {
    const standing = row(entry());
    expect(myDivisionEntry([standing], ID(30), ME)).toBe(standing);
    expect(myDivisionEntry([standing], ID(31), ME)).toBeUndefined();
  });

  it('ignores withdrawn entries and declined invitations, so Register comes back', () => {
    expect(myDivisionEntry([row(entry({ admission: 'withdrawn' }))], ID(30), ME)).toBeUndefined();
    const declined = entry({
      admission: 'pending_partner',
      members: [
        {
          userId: PARTNER,
          displayName: 'Ana',
          role: 'captain',
          status: 'accepted',
          inviteExpiresAt: null,
        },
        {
          userId: ME,
          displayName: 'Bo',
          role: 'partner',
          status: 'declined',
          inviteExpiresAt: null,
        },
      ],
    });
    expect(myDivisionEntry([row(declined)], ID(30), ME)).toBeUndefined();
  });
});

describe('draw layout', () => {
  const match = (overrides: Partial<TournamentMatchView>): TournamentMatchView => ({
    id: ID(100 + (overrides.round ?? 1) * 10 + (overrides.slot ?? 0)),
    pool: null,
    round: 1,
    slot: 0,
    entryA: null,
    entryB: null,
    sourceA: { kind: 'seed', seed: 1 },
    sourceB: { kind: 'seed', seed: 2 },
    thirdPlace: false,
    status: 'unassigned',
    winnerEntry: null,
    ...overrides,
  });
  const stage = (matches: TournamentMatchView[]): TournamentStageView => ({
    id: ID(50),
    ordinal: 1,
    kind: 'single_elimination',
    status: 'generated',
    matches,
  });

  it('orders a bracket by round and slot, the bronze match after its round', () => {
    const rounds = tournamentBracketRounds(
      stage([
        match({ round: 2, slot: 0, thirdPlace: true }),
        match({ round: 2, slot: 0 }),
        match({ round: 1, slot: 1 }),
        match({ round: 1, slot: 0 }),
      ]),
    );
    expect(rounds.map((round) => round.round)).toEqual([1, 2]);
    expect(rounds[0]?.matches.map((m) => m.slot)).toEqual([0, 1]);
    expect(rounds[1]?.matches.map((m) => m.thirdPlace)).toEqual([false, true]);
  });

  it('groups pools by number, a single round robin as pool 0', () => {
    const pools = tournamentPools(
      stage([
        match({ pool: 1, round: 1, slot: 0 }),
        match({ pool: 0, round: 2, slot: 0 }),
        match({ pool: 0, round: 1, slot: 0 }),
      ]),
    );
    expect(pools.map((pool) => pool.pool)).toEqual([0, 1]);
    expect(pools[0]?.matches.map((m) => m.round)).toEqual([1, 2]);
    expect(tournamentPools(stage([match({})]))[0]?.pool).toBe(0);
    expect([0, 1, 25].map(tournamentPoolLetter)).toEqual(['A', 'B', 'Z']);
  });

  it('builds the path the phone and web route to', () => {
    expect(tournamentPath(ID(20))).toBe(`/tournaments/${ID(20)}`);
  });
});
