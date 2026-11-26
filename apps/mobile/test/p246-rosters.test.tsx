/**
 * Team rosters and the R3 sports on the phone, TASK-246 (`TRN-4`, `TRN-10`,
 * PRD §12 q1381–q1383): the roster section's counts and "short" sentence, the
 * captain's invitation (account and role, a key reused on a retry) and
 * Remove, an invitee's Join and Decline, a member's Leave, the roster
 * refusals worded, and the volleyball and basketball rules lines in both
 * languages.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import {
  BASKETBALL_FIBA_3X3_2026_PRESET,
  VOLLEYBALL_FIVB_2025_PRESET,
  teamRulesOf,
  type TournamentEntryView,
} from '@jeiger/contracts';

import { RosterSection, rosterAccountIn } from '@/components/tournaments/RosterSection';
import { TOURNAMENT_COPY, rulesSummary, tournamentProblemOf } from '@/lib/tournament-copy';

const mockTournaments = {
  inviteToRoster: jest.fn(),
  answerRosterInvite: jest.fn(),
  removeFromRoster: jest.fn(),
};
jest.mock('@/lib/api/tournaments', () => ({
  inviteToRoster: (...a: unknown[]) => mockTournaments.inviteToRoster(...a),
  answerRosterInvite: (...a: unknown[]) => mockTournaments.answerRosterInvite(...a),
  removeFromRoster: (...a: unknown[]) => mockTournaments.removeFromRoster(...a),
}));

const CAPTAIN = '0193a7c2-5d1e-4b3f-8a9c-000000000001';
const PLAYER = '0193a7c2-5d1e-4b3f-8a9c-000000000002';
const COACH = '0193a7c2-5d1e-4b3f-8a9c-000000000003';
const NEWCOMER = '0193a7c2-5d1e-4b3f-8a9c-000000000004';
const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000010';
const NOW = new Date('2026-12-01T12:00:00.000Z');

const TEAM: TournamentEntryView = {
  id: '0193a7c2-5d1e-4b3f-8a9c-000000000030',
  tournamentId: TOURNAMENT,
  divisionId: '0193a7c2-5d1e-4b3f-8a9c-000000000020',
  displayName: 'Spikers',
  admission: 'confirmed',
  payment: 'not_required',
  paymentRail: null,
  paymentDueAt: null,
  payments: [],
  seed: null,
  offerExpiresAt: null,
  members: [
    {
      userId: CAPTAIN,
      displayName: 'Ana',
      role: 'captain',
      status: 'accepted',
      inviteExpiresAt: null,
    },
    {
      userId: PLAYER,
      displayName: 'Bea',
      role: 'player',
      status: 'invited',
      inviteExpiresAt: '2026-12-02T12:00:00.000Z',
    },
    { userId: COACH, displayName: 'Cy', role: 'coach', status: 'accepted', inviteExpiresAt: null },
  ],
  createdAt: '2026-11-25T12:00:00.000Z',
};

const onChanged = jest.fn();
const onProblem = jest.fn();

async function show(viewer: string) {
  const view = await render(
    <ThemeProvider>
      <RosterSection
        tournamentId={TOURNAMENT}
        tournamentStatus="registration_open"
        entry={TEAM}
        viewerUserId={viewer}
        rules={teamRulesOf(VOLLEYBALL_FIVB_2025_PRESET)}
        now={NOW}
        copy={TOURNAMENT_COPY.en}
        testID="roster"
        onProblem={onProblem}
        onChanged={onChanged}
      />
    </ThemeProvider>,
  );
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('RosterSection', () => {
  it('shows the captain the counts, the short roster and Remove for everybody else', async () => {
    const view = await show(CAPTAIN);
    expect(screen.getByTestId('roster-counts')).toHaveTextContent('2 of 14 players · 1 coaches');
    expect(screen.getByTestId('roster-short')).toHaveTextContent(/at least 6 players/u);
    expect(screen.getByTestId(`roster-remove-${PLAYER}`)).toBeTruthy();
    expect(screen.getByTestId(`roster-remove-${COACH}`)).toBeTruthy();
    expect(screen.queryByTestId(`roster-remove-${CAPTAIN}`)).toBeNull();
    await view.unmount();
  });

  it('invites by a pasted link as a coach, and a retry reuses the key', async () => {
    mockTournaments.inviteToRoster.mockRejectedValue(new Error('offline'));
    const view = await show(CAPTAIN);
    await fireEvent.changeText(
      screen.getByTestId('roster-account'),
      `https://jeiger.com/u/${NEWCOMER}`,
    );
    await fireEvent.press(screen.getByTestId('roster-role-coach'));
    await fireEvent.press(screen.getByTestId('roster-send'));
    await waitFor(() => expect(mockTournaments.inviteToRoster).toHaveBeenCalledTimes(1));
    const first = mockTournaments.inviteToRoster.mock.calls[0] as unknown[];
    expect(first.slice(0, 4)).toEqual([TOURNAMENT, TEAM.id, NEWCOMER, 'coach']);
    await fireEvent.press(screen.getByTestId('roster-send'));
    await waitFor(() => expect(mockTournaments.inviteToRoster).toHaveBeenCalledTimes(2));
    const second = mockTournaments.inviteToRoster.mock.calls[1] as unknown[];
    expect(second[4]).toBe(first[4]);
    await view.unmount();
  });

  it('removes a member', async () => {
    mockTournaments.removeFromRoster.mockResolvedValue(TEAM);
    const view = await show(CAPTAIN);
    await fireEvent.press(screen.getByTestId(`roster-remove-${PLAYER}`));
    await waitFor(() =>
      expect(mockTournaments.removeFromRoster).toHaveBeenCalledWith(TOURNAMENT, TEAM.id, PLAYER),
    );
    expect(onChanged).toHaveBeenCalled();
    await view.unmount();
  });

  it('offers an invitee Join and Decline and no invitation form', async () => {
    mockTournaments.answerRosterInvite.mockResolvedValue(TEAM);
    const view = await show(PLAYER);
    expect(screen.queryByTestId('roster-invite')).toBeNull();
    expect(screen.getByTestId('roster-decline')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('roster-join'));
    await waitFor(() =>
      expect(mockTournaments.answerRosterInvite).toHaveBeenCalledWith(TOURNAMENT, TEAM.id, true),
    );
    await view.unmount();
  });

  it('lets a coach who joined leave', async () => {
    mockTournaments.removeFromRoster.mockResolvedValue(TEAM);
    const view = await show(COACH);
    await fireEvent.press(screen.getByTestId('roster-leave'));
    await waitFor(() =>
      expect(mockTournaments.removeFromRoster).toHaveBeenCalledWith(TOURNAMENT, TEAM.id, COACH),
    );
    await view.unmount();
  });
});

describe('roster words and rules lines', () => {
  it('reads an account id out of a link, and nothing out of a name', () => {
    expect(rosterAccountIn(`https://jeiger.com/u/${NEWCOMER.toUpperCase()}`)).toBe(NEWCOMER);
    expect(rosterAccountIn('Bea')).toBeUndefined();
  });

  it('words every roster refusal in both languages', () => {
    for (const code of ['team_name_required', 'roster_full', 'coaches_full', 'roster_invalid']) {
      for (const copy of [TOURNAMENT_COPY.en, TOURNAMENT_COPY.es]) {
        expect(tournamentProblemOf({ code, message: 'API' }, copy)).not.toBe('API');
      }
    }
  });

  it('says a volleyball and a 3x3 snapshot’s own numbers', () => {
    expect(rulesSummary(VOLLEYBALL_FIVB_2025_PRESET, TOURNAMENT_COPY.en)).toEqual([
      'Best of 5 sets to 25, win by 2',
      'Deciding set to 15',
      '6–14 players, up to 3 coaches',
      'About 120 minutes a match',
    ]);
    const threes = rulesSummary(BASKETBALL_FIBA_3X3_2026_PRESET, TOURNAMENT_COPY.es);
    expect(threes[0]).toBe('3x3 · 1 × 10 minutos');
    expect(threes[1]).toBe('Gana quien llegue a 21 en el tiempo reglamentario');
  });
});
