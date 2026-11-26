/**
 * TASK-244e · `TRN-1`, `TRN-9`: which controls a player's entry offers, and the
 * register form.
 *
 * - `entryControlsFor` over every admission × member status: an invited partner
 *   answers while the invitation stands (and only then); a member takes a
 *   waitlist offer while it stands; an accepted member may withdraw until the
 *   draw; a withdrawn entry and a stranger are offered nothing.
 * - `EntryPanel` draws exactly those buttons, and a press posts the move.
 * - `RegisterForm`: singles is one press; doubles asks for a partner (a friend
 *   or a pasted profile link); a full division says it joins the waitlist; a
 *   press sends an Idempotency-Key and the same key on a retry.
 * - The lifecycle moves are the contracts' machine, and a pasted profile link
 *   yields its account id.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADMISSION_STATES,
  TOURNAMENT_STATUSES,
  type AdmissionState,
  type TournamentEntryView,
  type TournamentStatus,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { CSRF_FIELD } from '@/lib/csrf-field';
import {
  accountIdIn,
  entryControlsFor,
  lifecycleMoves,
  standingEntryIn,
} from '@/lib/tournament-view';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { registerEntry, answerEntry } = vi.hoisted(() => ({
  registerEntry: vi.fn(),
  answerEntry: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => ({ registerEntry, answerEntry }));

const { EntryPanel, RegisterForm } = await import('@/components/tournaments/entry-controls');

afterEach(() => {
  cleanup();
  registerEntry.mockReset();
  answerEntry.mockReset();
});

const ME = '0193a7c2-5d1e-4b3f-8a9c-000000000001';
const PARTNER = '0193a7c2-5d1e-4b3f-8a9c-000000000002';
const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000010';
const DIVISION = '0193a7c2-5d1e-4b3f-8a9c-000000000020';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const LATER = '2026-12-02T12:00:00.000Z';
const EARLIER = '2026-11-30T12:00:00.000Z';

function entry(
  admission: AdmissionState,
  me: { role: 'captain' | 'partner'; status: 'invited' | 'accepted' | 'declined' },
  deadlines: { invite?: string | null; offer?: string | null } = {},
): TournamentEntryView {
  const other = me.role === 'captain' ? 'partner' : 'captain';
  return {
    id: '0193a7c2-5d1e-4b3f-8a9c-000000000030',
    tournamentId: TOURNAMENT,
    divisionId: DIVISION,
    displayName: 'Ana / Bea',
    paymentRail: null,
    paymentDueAt: null,
    payments: [],
    admission,
    payment: 'not_required',
    seed: null,
    offerExpiresAt: deadlines.offer ?? null,
    members: [
      {
        userId: ME,
        displayName: 'Ana',
        role: me.role,
        status: me.status,
        inviteExpiresAt: me.status === 'invited' ? (deadlines.invite ?? LATER) : null,
      },
      {
        userId: PARTNER,
        displayName: 'Bea',
        role: other,
        status: 'accepted',
        inviteExpiresAt: null,
      },
    ],
    createdAt: '2026-11-25T12:00:00.000Z',
  };
}

describe('entryControlsFor', () => {
  it('an invited partner answers a standing invitation, and nothing else', () => {
    expect(
      entryControlsFor(
        entry('pending_partner', { role: 'partner', status: 'invited' }),
        ME,
        'registration_open',
        NOW,
      ),
    ).toEqual(['accept_partner', 'decline_partner']);
  });

  it('a lapsed invitation is offered nothing', () => {
    expect(
      entryControlsFor(
        entry('pending_partner', { role: 'partner', status: 'invited' }, { invite: EARLIER }),
        ME,
        'registration_open',
        NOW,
      ),
    ).toEqual([]);
  });

  it('a waitlist offer is taken while it stands; a member may withdraw before the draw', () => {
    const offered = entry('offered', { role: 'captain', status: 'accepted' }, { offer: LATER });
    expect(entryControlsFor(offered, ME, 'registration_open', NOW)).toEqual([
      'accept_offer',
      'withdraw',
    ]);
    const lapsed = entry('offered', { role: 'captain', status: 'accepted' }, { offer: EARLIER });
    expect(entryControlsFor(lapsed, ME, 'registration_open', NOW)).toEqual(['withdraw']);
  });

  it('withdrawing is offered until the draw is made, never after', () => {
    const confirmed = entry('confirmed', { role: 'captain', status: 'accepted' });
    const allowed: TournamentStatus[] = ['published', 'registration_open', 'registration_closed'];
    for (const status of TOURNAMENT_STATUSES) {
      expect(entryControlsFor(confirmed, ME, status, NOW), status).toEqual(
        allowed.includes(status) ? ['withdraw'] : [],
      );
    }
  });

  it('a closed entry, a declined member and a stranger are offered nothing', () => {
    for (const admission of ADMISSION_STATES) {
      const controls = entryControlsFor(
        entry(admission, { role: 'captain', status: 'accepted' }, { offer: LATER }),
        ME,
        'registration_open',
        NOW,
      );
      if (admission === 'withdrawn' || admission === 'disqualified') expect(controls).toEqual([]);
      else expect(controls).toContain('withdraw');
    }
    expect(
      entryControlsFor(
        entry('confirmed', { role: 'partner', status: 'declined' }),
        ME,
        'registration_open',
        NOW,
      ),
    ).toEqual([]);
    const someone = entry('confirmed', { role: 'captain', status: 'accepted' });
    expect(
      entryControlsFor(someone, '0193a7c2-5d1e-4b3f-8a9c-000000000099', 'registration_open', NOW),
    ).toEqual([]);
    expect(entryControlsFor(someone, null, 'registration_open', NOW)).toEqual([]);
  });

  it('a withdrawn entry does not stand in its division, so the player may enter again', () => {
    const gone = entry('withdrawn', { role: 'captain', status: 'accepted' });
    expect(standingEntryIn([gone], DIVISION)).toBeUndefined();
    const live = entry('confirmed', { role: 'captain', status: 'accepted' });
    expect(standingEntryIn([gone, live], DIVISION)).toBe(live);
  });
});

describe('lifecycleMoves and accountIdIn', () => {
  it('offers the organizer the machine’s moves from each status', () => {
    expect(lifecycleMoves('draft')).toEqual(['publish', 'cancel']);
    expect(lifecycleMoves('published')).toEqual(['open', 'cancel']);
    expect(lifecycleMoves('registration_open')).toEqual(['close', 'cancel']);
    expect(lifecycleMoves('registration_closed')).toEqual(['open', 'draw', 'cancel']);
    expect(lifecycleMoves('completed')).toEqual([]);
    expect(lifecycleMoves('cancelled')).toEqual([]);
  });

  it('reads an account id out of a pasted profile link', () => {
    expect(accountIdIn(`https://jeiger.com/u/${PARTNER.toUpperCase()}`)).toBe(PARTNER);
    expect(accountIdIn(PARTNER)).toBe(PARTNER);
    expect(accountIdIn('Bea')).toBeUndefined();
    expect(accountIdIn(undefined)).toBeUndefined();
  });
});

function wrap(node: React.ReactNode, locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

describe('<EntryPanel>', () => {
  it('draws exactly the controls it is given, and posts the pressed move', async () => {
    answerEntry.mockResolvedValue({ ok: true, data: null });
    wrap(
      <EntryPanel
        csrf="csrf-token"
        tournamentId={TOURNAMENT}
        entry={entry('pending_partner', { role: 'partner', status: 'invited' })}
        controls={['accept_partner', 'decline_partner']}
        timezone="UTC"
      />,
    );
    const panel = screen.getByTestId('tournament-my-entry');
    expect(
      within(panel)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Accept invitation', 'Decline invitation']);
    expect(panel.textContent).toContain('Waiting for partner');
    expect(panel.textContent).toContain('The partner has until');

    fireEvent.click(within(panel).getByRole('button', { name: 'Accept invitation' }));
    await waitFor(() => expect(answerEntry).toHaveBeenCalledTimes(1));
    const sent = answerEntry.mock.calls[0]?.[1] as FormData;
    expect(sent.get('move')).toBe('accept_partner');
    expect(sent.get('entryId')).toBe('0193a7c2-5d1e-4b3f-8a9c-000000000030');
    expect(sent.get(CSRF_FIELD)).toBe('csrf-token');
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it('draws no form when nothing is offered, and words a refusal', async () => {
    wrap(
      <EntryPanel
        csrf="x"
        tournamentId={TOURNAMENT}
        entry={entry('confirmed', { role: 'captain', status: 'accepted' })}
        controls={[]}
        timezone="UTC"
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();

    answerEntry.mockResolvedValue({
      ok: false,
      message: 'gone',
      fieldErrors: [],
      code: 'tournament:invite_expired',
    });
    wrap(
      <EntryPanel
        csrf="x"
        tournamentId={TOURNAMENT}
        entry={entry('pending_partner', { role: 'partner', status: 'invited' })}
        controls={['accept_partner', 'decline_partner']}
        timezone="UTC"
      />,
      'es',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar invitación' }));
    expect((await screen.findByTestId('tournament-refusal')).textContent).toBe(
      'Esa invitación ha caducado.',
    );
  });
});

describe('<RegisterForm>', () => {
  const base = {
    csrf: 'csrf-token',
    tournamentId: TOURNAMENT,
    divisionId: DIVISION,
    divisionName: 'Open',
    full: false,
    friends: [],
  } as const;

  it('singles is one press with no partner box', () => {
    wrap(<RegisterForm {...base} entryKind="singles" />);
    const form = screen.getByRole('form', { name: 'Register for Open' });
    expect(within(form).queryByLabelText(/partner/u)).toBeNull();
    expect(within(form).getByRole('button', { name: 'Register' })).toBeTruthy();
  });

  it('doubles asks for a partner — a friend or a pasted link — and keeps its key on a retry', async () => {
    registerEntry.mockResolvedValue({
      ok: false,
      message: 'no',
      fieldErrors: [],
      code: 'tournament:partner_invalid',
    });
    wrap(
      <RegisterForm {...base} entryKind="doubles" friends={[{ userId: PARTNER, name: 'Bea' }]} />,
    );
    const form = screen.getByRole('form', { name: 'Register for Open' });
    expect(within(form).getByLabelText('A friend')).toBeTruthy();
    const box = within(form).getByLabelText('Or paste your partner’s profile link');
    // Set with no change event: the action reads the form data (TASK-198c).
    (box as HTMLInputElement).value = `https://jeiger.com/u/${PARTNER}`;
    const press = within(form).getByRole('button', { name: 'Register and invite partner' });
    fireEvent.click(press);
    await waitFor(() => expect(registerEntry).toHaveBeenCalledTimes(1));
    const first = registerEntry.mock.calls[0]?.[1] as FormData;
    expect(first.get('partnerAccount')).toBe(`https://jeiger.com/u/${PARTNER}`);
    expect(first.get('entryKind')).toBe('doubles');
    expect(first.get('divisionId')).toBe(DIVISION);
    expect(typeof first.get('idempotencyKey')).toBe('string');
    expect((await screen.findByTestId('tournament-refusal')).textContent).toMatch(
      /That partner can’t be named here/u,
    );
    // The refusal kept the box.
    expect((box as HTMLInputElement).value).toBe(`https://jeiger.com/u/${PARTNER}`);

    fireEvent.click(press);
    await waitFor(() => expect(registerEntry).toHaveBeenCalledTimes(2));
    const second = registerEntry.mock.calls[1]?.[1] as FormData;
    expect(second.get('idempotencyKey')).toBe(first.get('idempotencyKey'));
  });

  it('doubles offers an email invitation and sends the address typed (TASK-244i)', async () => {
    registerEntry.mockResolvedValue({ ok: true, data: null });
    wrap(<RegisterForm {...base} entryKind="doubles" />);
    const form = screen.getByRole('form', { name: 'Register for Open' });
    const email = within(form).getByLabelText('Or invite your partner by email');
    expect(email).toHaveAttribute('type', 'email');
    (email as HTMLInputElement).value = 'bea@example.com';
    fireEvent.click(within(form).getByRole('button', { name: 'Register and invite partner' }));
    await waitFor(() => expect(registerEntry).toHaveBeenCalledTimes(1));
    const sent = registerEntry.mock.calls[0]?.[1] as FormData;
    expect(sent.get('partnerEmail')).toBe('bea@example.com');
    expect(sent.get('partnerAccount')).toBe('');
  });

  it('a singles form has no email box', () => {
    wrap(<RegisterForm {...base} entryKind="singles" />);
    expect(screen.queryByLabelText('Or invite your partner by email')).toBeNull();
  });

  it('a team registers under its name, with no partner box (TASK-246)', async () => {
    registerEntry.mockResolvedValue({ ok: true, data: null });
    wrap(<RegisterForm {...base} entryKind="team" />);
    const form = screen.getByRole('form', { name: 'Register for Open' });
    expect(within(form).queryByLabelText(/partner/u)).toBeNull();
    const name = within(form).getByLabelText('Team name');
    (name as HTMLInputElement).value = 'Spikers';
    fireEvent.click(within(form).getByRole('button', { name: 'Register the team' }));
    await waitFor(() => expect(registerEntry).toHaveBeenCalledTimes(1));
    const sent = registerEntry.mock.calls[0]?.[1] as FormData;
    expect(sent.get('teamName')).toBe('Spikers');
    expect(sent.get('entryKind')).toBe('team');
  });

  it('a full division says registering joins the waitlist', () => {
    wrap(<RegisterForm {...base} entryKind="singles" full />);
    expect(screen.getByRole('button', { name: 'Join the waitlist' })).toBeTruthy();
    expect(screen.getByText(/Every place is taken/u)).toBeTruthy();
  });
});
