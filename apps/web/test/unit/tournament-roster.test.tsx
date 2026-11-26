/**
 * TASK-246 · `TRN-4` (q1383): a team entry's roster on the tournament page.
 *
 * - The captain sees the counts against the ruleset's bounds, the "short"
 *   sentence, a Remove button per member who is not the captain, and the
 *   invitation form, which sends the pasted link, the role and an
 *   Idempotency-Key kept for a retry of the same press.
 * - An invitee is offered Join and Decline; a member who joined, Leave.
 * - The ruleset rows say a volleyball and a basketball snapshot's own numbers.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BASKETBALL_FIBA_3X3_2026_PRESET,
  VOLLEYBALL_FIVB_2025_PRESET,
  teamRulesOf,
  tournamentRosterActions,
  type TournamentEntryView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { inviteRosterMember, moveRoster } = vi.hoisted(() => ({
  inviteRosterMember: vi.fn(),
  moveRoster: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => ({ inviteRosterMember, moveRoster }));

const { RosterPanel } = await import('@/components/tournaments/roster-controls');
const { RulesetSummary } = await import('@/components/tournaments/ruleset-summary');

afterEach(() => {
  cleanup();
  inviteRosterMember.mockReset();
  moveRoster.mockReset();
});

const CAPTAIN = '0193a7c2-5d1e-4b3f-8a9c-000000000001';
const PLAYER = '0193a7c2-5d1e-4b3f-8a9c-000000000002';
const COACH = '0193a7c2-5d1e-4b3f-8a9c-000000000003';
const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000010';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');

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

function wrap(node: React.ReactNode, locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

function panel(viewer: string, locale: 'en' | 'es' = 'en') {
  return wrap(
    <RosterPanel
      csrf="csrf-token"
      tournamentId={TOURNAMENT}
      entry={TEAM}
      actions={tournamentRosterActions(TEAM, viewer, 'registration_open', new Date(NOW))}
      rules={teamRulesOf(VOLLEYBALL_FIVB_2025_PRESET)}
      nowMs={NOW}
    />,
    locale,
  );
}

describe('<RosterPanel>', () => {
  it('the captain sees the counts, the short roster, Remove and the invitation form', async () => {
    inviteRosterMember.mockResolvedValue({
      ok: false,
      message: 'no',
      fieldErrors: [],
      code: 'tournament:roster_full',
    });
    panel(CAPTAIN);
    expect(screen.getByTestId('roster-counts').textContent).toBe('2 of 14 players · 1 coaches');
    expect(screen.getByTestId('roster-short').textContent).toMatch(/at least 6 players/u);
    expect(screen.getByRole('button', { name: 'Remove Bea' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Cy' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove Ana' })).toBeNull();

    const form = screen.getByRole('form', { name: 'Invite to Spikers' });
    const box = within(form).getByLabelText('Their profile link');
    (box as HTMLInputElement).value = `https://jeiger.com/u/${PLAYER}`;
    fireEvent.change(within(form).getByLabelText('As'), { target: { value: 'coach' } });
    const press = within(form).getByRole('button', { name: 'Send invitation' });
    fireEvent.click(press);
    await waitFor(() => expect(inviteRosterMember).toHaveBeenCalledTimes(1));
    const first = inviteRosterMember.mock.calls[0]?.[1] as FormData;
    expect(first.get('memberAccount')).toBe(`https://jeiger.com/u/${PLAYER}`);
    expect(first.get('role')).toBe('coach');
    expect(first.get('entryId')).toBe(TEAM.id);
    expect(typeof first.get('idempotencyKey')).toBe('string');
    expect((await screen.findByTestId('tournament-refusal')).textContent).toBe(
      'The roster is full.',
    );
    fireEvent.click(press);
    await waitFor(() => expect(inviteRosterMember).toHaveBeenCalledTimes(2));
    const second = inviteRosterMember.mock.calls[1]?.[1] as FormData;
    expect(second.get('idempotencyKey')).toBe(first.get('idempotencyKey'));
  });

  it('Remove posts the member', async () => {
    moveRoster.mockResolvedValue({ ok: true, data: null });
    panel(CAPTAIN);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Bea' }));
    await waitFor(() => expect(moveRoster).toHaveBeenCalledTimes(1));
    const sent = moveRoster.mock.calls[0]?.[1] as FormData;
    expect(sent.get('move')).toBe('remove');
    expect(sent.get('userId')).toBe(PLAYER);
  });

  it('an invitee joins or declines, and nothing more', async () => {
    moveRoster.mockResolvedValue({ ok: true, data: null });
    panel(PLAYER);
    expect(screen.queryByRole('form', { name: 'Invite to Spikers' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Join the team' }));
    await waitFor(() => expect(moveRoster).toHaveBeenCalledTimes(1));
    expect((moveRoster.mock.calls[0]?.[1] as FormData).get('move')).toBe('accept_roster');
  });

  it('a coach who joined may leave, in Spanish too', () => {
    panel(COACH, 'es');
    expect(screen.getByRole('button', { name: 'Dejar el equipo' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Unirme al equipo' })).toBeNull();
  });
});

describe('<RulesetSummary> for team sports', () => {
  it('says a volleyball snapshot’s sets, deciding set and roster', () => {
    wrap(<RulesetSummary rules={VOLLEYBALL_FIVB_2025_PRESET} />);
    const rules = screen.getByTestId('tournament-rules');
    expect(rules.textContent).toMatch(/Best of 5 sets/u);
    expect(rules.textContent).toMatch(/Sets to 25, win by 2 · deciding set to 15/u);
    expect(rules.textContent).toMatch(/6–14 players, up to 3 coaches/u);
  });

  it('says a 3x3 snapshot’s variant and score limit', () => {
    wrap(<RulesetSummary rules={BASKETBALL_FIBA_3X3_2026_PRESET} />);
    const rules = screen.getByTestId('tournament-rules');
    expect(rules.textContent).toMatch(/3x3 · 1 × 10 minutes · first to 21 wins in regular time/u);
    expect(rules.textContent).toMatch(/3–4 players, up to 0 coaches/u);
  });
});
