/**
 * TASK-244i · `TRN-4`, `TRN-5`, `TRN-9`: the web half of the tournament gaps.
 *
 * - The open-tournaments browse: the page's query read against closed lists,
 *   the API query it sends (open registration only) and the "more" link.
 * - Divisions after the draft: every field on a draft, name and capacity until
 *   the draw, nothing after; removable on a draft or while holding no place.
 * - Paid entry: which shares a viewer may pay by card (their own; the captain a
 *   partner's), which offline shares wait for the organizer, and the panels
 *   drawing them — an offline entry says how it is paid and offers no button.
 * - Email invitations: the token read from the link, a partner invited by
 *   address shown as such, and the claim form posting the token in its body.
 * - Every refusal the forms word has a sentence in both languages, and
 *   `paid_entry_not_available` is gone.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TOURNAMENT_STATUSES,
  type TournamentDivisionView,
  type TournamentEntryPaymentView,
  type TournamentEntryView,
  type TournamentStatus,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';
import { CSRF_FIELD } from '@/lib/csrf-field';
import {
  browseFilterOf,
  browseHref,
  browseQueryOf,
  canRemoveDivision,
  cardPayableShares,
  divisionEditMode,
  inviteTokenOf,
  isInvitedByEmail,
  myShare,
  offlineSharesToMark,
} from '@/lib/tournament-view';
import { TOURNAMENT_REFUSALS } from '@/components/tournaments/tournament-form-error';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  claimTournamentInvitation: vi.fn(),
  checkoutTournamentShare: vi.fn(),
  markOfflineShare: vi.fn(),
  payTournamentFeeBill: vi.fn(),
}));
vi.mock('@/actions/tournament.actions', () => actions);

const { EntryPayment } = await import('@/components/tournaments/entry-payment');
const { JoinInvitationForm } = await import('@/components/tournaments/join-invitation');
const { OfflineShareForm, FeeBillsList } = await import('@/components/tournaments/organizer-money');

afterEach(() => {
  cleanup();
  for (const action of Object.values(actions)) action.mockReset();
  router.refresh.mockReset();
});

const ME = '0193a7c2-5d1e-4b3f-8a9c-000000000001';
const PARTNER = '0193a7c2-5d1e-4b3f-8a9c-000000000002';
const TOURNAMENT = '0193a7c2-5d1e-4b3f-8a9c-000000000010';
const ENTRY = '0193a7c2-5d1e-4b3f-8a9c-000000000030';
const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789_-ABCD';

function share(
  userId: string | null,
  overrides: Partial<TournamentEntryPaymentView> = {},
): TournamentEntryPaymentView {
  return {
    id: `0193a7c2-5d1e-4b3f-8a9c-0000000001${userId === ME ? '01' : '02'}`,
    userId,
    rail: 'card',
    status: 'pending',
    shareMinor: 2500,
    feeMinor: 0,
    feePayer: 'participant',
    amountMinor: 2500,
    currency: 'USD',
    refundMinor: 0,
    paidAt: null,
    paidByUserId: null,
    ...overrides,
  };
}

function paidEntry(
  myRole: 'captain' | 'partner',
  payments: readonly TournamentEntryPaymentView[],
  overrides: Partial<TournamentEntryView> = {},
): TournamentEntryView {
  return {
    id: ENTRY,
    tournamentId: TOURNAMENT,
    divisionId: '0193a7c2-5d1e-4b3f-8a9c-000000000020',
    displayName: 'Ana / Bea',
    admission: 'pending_payment',
    payment: 'pending',
    paymentRail: 'card',
    paymentDueAt: '2026-12-01T13:00:00.000Z',
    payments: [...payments],
    seed: null,
    offerExpiresAt: null,
    members: [
      {
        userId: ME,
        displayName: 'Ana',
        role: myRole,
        status: 'accepted',
        inviteExpiresAt: null,
      },
      {
        userId: PARTNER,
        displayName: 'Bea',
        role: myRole === 'captain' ? 'partner' : 'captain',
        status: 'accepted',
        inviteExpiresAt: null,
      },
    ],
    createdAt: '2026-11-25T12:00:00.000Z',
    ...overrides,
  };
}

function wrap(node: React.ReactNode, locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

describe('the open-tournaments browse', () => {
  it('reads only a known sport and a cursor of the minted shape from the query', () => {
    expect(browseFilterOf({})).toEqual({});
    expect(browseFilterOf({ sport: 'pickleball', cursor: TOURNAMENT.toUpperCase() })).toEqual({
      sport: 'pickleball',
      cursor: TOURNAMENT,
    });
    // A sport with no flag, a made-up one, a repeated parameter, a bad cursor: all dropped.
    expect(browseFilterOf({ sport: 'golf' })).toEqual({});
    expect(browseFilterOf({ sport: 'chess' })).toEqual({});
    expect(browseFilterOf({ sport: ['pickleball', 'pickleball'] })).toEqual({});
    expect(browseFilterOf({ cursor: "1' OR 1=1" })).toEqual({});
  });

  it('asks the API for open registration only, with the filter and the page size', () => {
    const query = new URLSearchParams(
      browseQueryOf({ sport: 'pickleball', cursor: TOURNAMENT }, 20),
    );
    expect(Object.fromEntries(query)).toEqual({
      open: 'true',
      limit: '20',
      sport: 'pickleball',
      cursor: TOURNAMENT,
    });
    expect(Object.fromEntries(new URLSearchParams(browseQueryOf({}, 5)))).toEqual({
      open: 'true',
      limit: '5',
    });
  });

  it('links the next page with the filter kept', () => {
    expect(browseHref({})).toBe('/tournaments');
    expect(browseHref({ sport: 'pickleball', cursor: TOURNAMENT })).toBe(
      `/tournaments?sport=pickleball&cursor=${TOURNAMENT}`,
    );
  });
});

describe('divisions after the draft', () => {
  const division = (
    status: TournamentDivisionView['status'],
    placesTaken: number,
  ): Pick<TournamentDivisionView, 'status' | 'placesTaken'> => ({ status, placesTaken });

  it('edits every field on a draft, name and capacity until the draw, nothing after', () => {
    for (const status of TOURNAMENT_STATUSES) {
      const mode = divisionEditMode(status, division('active', 0));
      const expected =
        status === 'draft'
          ? 'full'
          : (
                ['published', 'registration_open', 'registration_closed'] as TournamentStatus[]
              ).includes(status)
            ? 'limited'
            : 'none';
      expect(mode, status).toBe(expected);
    }
    expect(divisionEditMode('draft', division('cancelled', 0))).toBe('none');
  });

  it('is removable on a draft, or before the draw while it holds no place', () => {
    expect(canRemoveDivision('draft', division('active', 0))).toBe(true);
    expect(canRemoveDivision('registration_open', division('active', 0))).toBe(true);
    expect(canRemoveDivision('registration_open', division('active', 1))).toBe(false);
    expect(canRemoveDivision('draw_locked', division('drawn', 0))).toBe(false);
    expect(canRemoveDivision('published', division('cancelled', 0))).toBe(false);
    expect(canRemoveDivision('completed', division('active', 0))).toBe(false);
  });
});

describe('paid entry', () => {
  it('lets a member pay their own owed card share, and the captain the partner’s too', () => {
    const mine = share(ME);
    const theirs = share(PARTNER);
    expect(cardPayableShares(paidEntry('captain', [mine, theirs]), ME)).toEqual([mine, theirs]);
    expect(cardPayableShares(paidEntry('partner', [mine, theirs]), ME)).toEqual([mine]);
    // Paid shares, an offline rail, another admission, a stranger: nothing.
    expect(cardPayableShares(paidEntry('captain', [share(ME, { status: 'paid' })]), ME)).toEqual(
      [],
    );
    expect(cardPayableShares(paidEntry('captain', [share(ME, { rail: 'offline' })]), ME)).toEqual(
      [],
    );
    expect(cardPayableShares(paidEntry('captain', [mine], { admission: 'confirmed' }), ME)).toEqual(
      [],
    );
    expect(
      cardPayableShares(paidEntry('captain', [mine]), '0193a7c2-5d1e-4b3f-8a9c-000000000009'),
    ).toEqual([]);
    expect(myShare(paidEntry('captain', [mine, theirs]), ME)).toBe(mine);
  });

  it('lists owed offline shares to mark paid and decided refunds to mark refunded', () => {
    const owed = share(ME, { rail: 'offline' });
    const refund = share(PARTNER, { rail: 'offline', status: 'refund_pending', refundMinor: 2500 });
    const waiting = paidEntry('captain', [owed]);
    const withdrawn = paidEntry('captain', [refund], {
      id: '0193a7c2-5d1e-4b3f-8a9c-000000000031',
      admission: 'withdrawn',
    });
    const rows = offlineSharesToMark([waiting, withdrawn, paidEntry('captain', [share(ME)])]);
    expect(rows.map((row) => [row.payment.id, row.mark])).toEqual([
      [owed.id, 'paid'],
      [refund.id, 'refunded'],
    ]);
    // An owed offline share on an entry no longer holding its place is not for marking.
    expect(offlineSharesToMark([paidEntry('captain', [owed], { admission: 'withdrawn' })])).toEqual(
      [],
    );
  });

  it('draws the viewer’s share, the deadline and a pay button per payable share', () => {
    wrap(
      <EntryPayment
        csrf="csrf"
        tournamentId={TOURNAMENT}
        entry={paidEntry('captain', [share(ME), share(PARTNER)])}
        viewerId={ME}
        timezone="UTC"
        publishableKey="pk_test_made_up"
      />,
    );
    const panel = screen.getByTestId('tournament-payment');
    expect(within(panel).getByTestId('tournament-payment-mine').textContent).toBe(
      'Your share: $25.00 (to pay).',
    );
    expect(panel.textContent).toContain('The place is held until');
    expect(
      within(panel)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Pay $25.00', 'Pay Bea’s share ($25.00)']);
  });

  it('starts a checkout for the pressed share with one key, kept across a retry', async () => {
    actions.checkoutTournamentShare.mockResolvedValue({
      ok: false,
      message: 'gone',
      fieldErrors: [],
      code: 'tournament:hold_expired',
    });
    const partnerShare = share(PARTNER);
    wrap(
      <EntryPayment
        csrf="csrf"
        tournamentId={TOURNAMENT}
        entry={paidEntry('captain', [partnerShare])}
        viewerId={ME}
        timezone="UTC"
        publishableKey="pk_test_made_up"
      />,
    );
    const press = screen.getByRole('button', { name: 'Pay Bea’s share ($25.00)' });
    fireEvent.click(press);
    await waitFor(() => expect(actions.checkoutTournamentShare).toHaveBeenCalledTimes(1));
    const first = actions.checkoutTournamentShare.mock.calls[0]?.[1] as FormData;
    expect(first.get('paymentId')).toBe(partnerShare.id);
    expect(first.get('entryId')).toBe(ENTRY);
    expect(first.get(CSRF_FIELD)).toBe('csrf');
    expect((await screen.findByTestId('tournament-refusal')).textContent).toBe(
      'The time to pay for this place has run out.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pay Bea’s share ($25.00)' }));
    await waitFor(() => expect(actions.checkoutTournamentShare).toHaveBeenCalledTimes(2));
    const second = actions.checkoutTournamentShare.mock.calls[1]?.[1] as FormData;
    expect(second.get('idempotencyKey')).toBe(first.get('idempotencyKey'));
  });

  it('says how an offline entry is paid and offers no button', () => {
    wrap(
      <EntryPayment
        csrf="csrf"
        tournamentId={TOURNAMENT}
        entry={paidEntry('captain', [share(ME, { rail: 'offline' })], { paymentRail: 'offline' })}
        viewerId={ME}
        timezone="UTC"
        publishableKey="pk_test_made_up"
      />,
      'es',
    );
    expect(screen.getByTestId('tournament-payment-offline').textContent).toMatch(/fuera de línea/u);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('draws nothing for an entry not waiting for payment', () => {
    const { container } = wrap(
      <EntryPayment
        csrf="csrf"
        tournamentId={TOURNAMENT}
        entry={paidEntry('captain', [share(ME, { status: 'paid' })], { admission: 'confirmed' })}
        viewerId={ME}
        timezone="UTC"
        publishableKey="pk_test_made_up"
      />,
    );
    expect(container.textContent).toBe('');
  });
});

describe('the organizer’s money', () => {
  it('marks an offline share paid with the reference typed', async () => {
    actions.markOfflineShare.mockResolvedValue({ ok: true, data: null });
    const owed = share(ME, { rail: 'offline' });
    wrap(
      <OfflineShareForm
        csrf="csrf"
        tournamentId={TOURNAMENT}
        row={{ entry: paidEntry('captain', [owed]), payment: owed, mark: 'paid' }}
        payer="Ana"
      />,
    );
    const form = screen.getByRole('form', { name: 'Mark Ana’s share paid (Ana / Bea)' });
    expect(form.textContent).toContain('Ana (Ana / Bea) owes $25.00.');
    const box = within(form).getByLabelText(/^Reference/u) as HTMLInputElement;
    expect(box.required).toBe(true);
    box.value = 'GCash 0042';
    fireEvent.click(within(form).getByRole('button', { name: 'Mark paid' }));
    await waitFor(() => expect(actions.markOfflineShare).toHaveBeenCalledTimes(1));
    const sent = actions.markOfflineShare.mock.calls[0]?.[1] as FormData;
    expect(sent.get('reference')).toBe('GCash 0042');
    expect(sent.get('mark')).toBe('paid');
    expect(sent.get('paymentId')).toBe(owed.id);
    expect(typeof sent.get('idempotencyKey')).toBe('string');
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it('offers Pay now on an owed fee bill only, and says a past-due standing', () => {
    const bill = {
      id: '0193a7c2-5d1e-4b3f-8a9c-000000000050',
      tournamentId: TOURNAMENT,
      tournamentTitle: 'Spring Open',
      organizerUserId: ME,
      currency: 'USD',
      amountMinor: 1200,
      attempts: 3,
      nextAttemptAt: null,
      paidAt: null,
      waivedReason: null,
      createdAt: '2026-11-25T12:00:00.000Z',
      updatedAt: '2026-11-25T12:00:00.000Z',
    } as const;
    wrap(
      <FeeBillsList
        csrf="csrf"
        bills={{
          standing: 'past_due',
          items: [
            { ...bill, status: 'failed' },
            { ...bill, id: '0193a7c2-5d1e-4b3f-8a9c-000000000051', status: 'paid' },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('fee-bills')).toHaveAttribute('data-standing', 'past_due');
    expect(screen.getByRole('status').textContent).toMatch(/past due/u);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Pay $12.00 now',
    ]);
  });
});

describe('email invitations', () => {
  it('reads one token of the minted shape from the link', () => {
    expect(inviteTokenOf(TOKEN)).toBe(TOKEN);
    expect(inviteTokenOf(undefined)).toBeUndefined();
    expect(inviteTokenOf([TOKEN, TOKEN])).toBeUndefined();
    expect(inviteTokenOf('short')).toBeUndefined();
    expect(inviteTokenOf(`${TOKEN}<script>`)).toBeUndefined();
  });

  it('knows a partner invited by address and not yet claimed', () => {
    expect(
      isInvitedByEmail({
        userId: null,
        displayName: 'Invited partner',
        role: 'partner',
        status: 'invited',
        inviteExpiresAt: '2026-12-02T12:00:00.000Z',
      }),
    ).toBe(true);
    expect(
      isInvitedByEmail({
        userId: PARTNER,
        displayName: 'Bea',
        role: 'partner',
        status: 'invited',
        inviteExpiresAt: '2026-12-02T12:00:00.000Z',
      }),
    ).toBe(false);
  });

  it('posts the token in the form body with a key kept across a retry', async () => {
    actions.claimTournamentInvitation.mockResolvedValue({
      ok: false,
      message: 'lapsed',
      fieldErrors: [],
      code: 'tournament:invite_expired',
    });
    wrap(<JoinInvitationForm csrf="csrf" tournamentId={TOURNAMENT} token={TOKEN} />);
    const form = screen.getByRole('form', { name: 'Accept the invitation' });
    fireEvent.click(within(form).getByRole('button', { name: 'Accept invitation' }));
    await waitFor(() => expect(actions.claimTournamentInvitation).toHaveBeenCalledTimes(1));
    const first = actions.claimTournamentInvitation.mock.calls[0]?.[1] as FormData;
    expect(first.get('token')).toBe(TOKEN);
    expect(first.get('tournamentId')).toBe(TOURNAMENT);
    expect(first.get(CSRF_FIELD)).toBe('csrf');
    expect((await screen.findByTestId('tournament-refusal')).textContent).toBe(
      'That invitation has lapsed.',
    );
    fireEvent.click(within(form).getByRole('button', { name: 'Accept invitation' }));
    await waitFor(() => expect(actions.claimTournamentInvitation).toHaveBeenCalledTimes(2));
    const second = actions.claimTournamentInvitation.mock.calls[1]?.[1] as FormData;
    expect(second.get('idempotencyKey')).toBe(first.get('idempotencyKey'));
  });
});

describe('refusal copy', () => {
  it('words every refusal the forms know, in both languages, and no longer the paid-entry wait', () => {
    expect(TOURNAMENT_REFUSALS as readonly string[]).not.toContain('paid_entry_not_available');
    for (const messages of [en, es]) {
      const refusal = messages.tournaments.refusal as Record<string, string>;
      for (const reason of TOURNAMENT_REFUSALS) {
        expect(refusal[reason], reason).toMatch(/\S/u);
      }
      expect(refusal['paid_entry_not_available']).toBeUndefined();
    }
  });
});
