/**
 * The donations half of the organizer's Money page (TASK-103d · `RSVP-5`):
 * what `FundraisingMoney` draws from a summary — a refund only where the
 * service would take it, the payout as a figure or a reason, anonymity kept,
 * the currency locked once anybody gave, the start form when no campaign
 * exists — and what `giving-manage.actions.ts` sends: the deadline in the
 * **event's** zone (read from the API, not the form), the goal in the
 * campaign currency's own decimals, and a 5xx worded by its status.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FundraisingDonationRow, FundraisingSummary } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const apiFetch = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const eventView = vi.fn();

vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/events', () => ({ eventView: (id: string) => eventView(id) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/giving-manage.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { FundraisingMoney } = await import('@/components/events/fundraising-money');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ID = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';
const ID2 = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const ID3 = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';
const AT = '2026-01-15T10:00:00.000Z';

afterEach(cleanup);
beforeEach(() => {
  for (const mock of [apiFetch, revalidatePath, refresh, eventView]) mock.mockReset();
});

function withIntl(node: ReactNode): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

const donation = (overrides: Partial<FundraisingDonationRow>): FundraisingDonationRow => ({
  id: ID,
  eventId: EVENT,
  status: 'paid',
  currency: 'GBP',
  amountMinor: 5_000,
  feeMinor: 200,
  totalMinor: 5_200,
  refundedMinor: 0,
  anonymous: false,
  paidAt: AT,
  createdAt: AT,
  donorName: 'Ada',
  ...overrides,
});

const summary = (overrides: Partial<FundraisingSummary> = {}): FundraisingSummary => ({
  campaign: {
    eventId: EVENT,
    status: 'active',
    goalMinor: 100_000,
    currency: 'GBP',
    deadline: '2026-12-01T18:00:00.000Z',
    closedAt: null,
    totals: {
      goalMinor: 100_000,
      raisedMinor: 15_000,
      remainingMinor: 85_000,
      percent: 15,
      goalReached: false,
      donorCount: 2,
      donationCount: 3,
      pledgedMinor: 4_000,
      pledgeCount: 1,
    },
    updatedAt: AT,
  },
  feeMinor: 600,
  refundedMinor: 0,
  chargedBackMinor: 0,
  pendingMinor: 0,
  payout: {
    status: 'none',
    dueAt: null,
    paidOutAt: null,
    amountMinor: null,
    blockedReason: 'campaign_open',
  },
  donations: [
    donation({}),
    donation({ id: ID2, anonymous: true, donorName: null, amountMinor: 10_000 }),
    donation({ id: ID3, status: 'pending', donorName: null, paidAt: null }),
  ],
  pledges: [
    {
      id: ID,
      eventId: EVENT,
      status: 'open',
      currency: 'GBP',
      amountMinor: 4_000,
      anonymous: false,
      fulfilledDonationId: null,
      createdAt: AT,
      pledgerName: 'Grace',
    },
  ],
  ...overrides,
});

function draw(value: FundraisingSummary | null): void {
  render(
    withIntl(
      <FundraisingMoney
        csrf="x"
        eventId={EVENT}
        summary={value}
        zone="Europe/London"
        locale="en-GB"
        defaultCurrency="GBP"
      />,
    ),
  );
}

describe('FundraisingMoney', () => {
  it('draws the API’s figures, a dash and the reason for an unclaimed payout', () => {
    draw(summary());
    expect(screen.getByTestId('donation-raised')).toHaveTextContent('£150.00');
    expect(screen.getByTestId('donation-pledged')).toHaveTextContent('£40.00');
    const payout = screen.getByTestId('donation-payout');
    expect(payout).toHaveTextContent('—');
    expect(payout).toHaveTextContent('Paid out once the campaign closes.');
    expect(payout).not.toHaveTextContent('£0.00');
  });

  it('names a donor only by their choice, and offers refund on collected gifts alone', () => {
    draw(summary());
    const rows = screen.getAllByTestId('donation-row');
    expect(rows[0]).toHaveTextContent('Ada');
    expect(rows[1]).toHaveTextContent('Anonymous');
    expect(rows[2]).toHaveTextContent('A supporter');
    expect(within(rows[0]!).getByTestId('donation-refund')).toBeInTheDocument();
    expect(within(rows[1]!).getByTestId('donation-refund')).toBeInTheDocument();
    expect(within(rows[2]!).queryByTestId('donation-refund')).toBeNull();
  });

  it('offers no refund once the payout is claimed, and says when it was paid', () => {
    draw(
      summary({
        campaign: { ...summary().campaign, status: 'closed', closedAt: AT },
        payout: {
          status: 'paid',
          dueAt: AT,
          paidOutAt: '2026-12-05T10:00:00.000Z',
          amountMinor: 15_000,
          blockedReason: null,
        },
      }),
    );
    expect(screen.queryAllByTestId('donation-refund')).toEqual([]);
    expect(screen.getByTestId('donation-payout')).toHaveTextContent('£150.00');
    expect(screen.getByTestId('donation-payout')).toHaveTextContent('paid out');
    // A closed campaign is neither edited nor closed again.
    expect(screen.queryByTestId('campaign-form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close the campaign now' })).toBeNull();
  });

  it('locks the currency once anybody gave, and fills the deadline in the event’s zone', () => {
    draw(summary());
    expect(screen.getByTestId('campaign-currency-locked')).toHaveTextContent('GBP');
    expect(screen.queryByLabelText('Currency')).toBeNull();
    // 18:00Z on 1 December is 18:00 in London (GMT).
    expect(screen.getByLabelText('Last day (Europe/London)')).toHaveValue('2026-12-01');
    expect(screen.getByLabelText('Until')).toHaveValue('18:00');
    expect(screen.getByLabelText('Goal')).toHaveValue('1000.00');
  });

  it('offers payout set-up exactly when the payout waits for an account', () => {
    draw(summary());
    expect(screen.queryByTestId('donation-payouts')).toBeNull();
    cleanup();
    draw(
      summary({
        payout: {
          status: 'none',
          dueAt: null,
          paidOutAt: null,
          amountMinor: null,
          blockedReason: 'no_payout_account',
        },
      }),
    );
    expect(screen.getByTestId('donation-payouts')).toBeInTheDocument();
  });

  it('is the form that starts a campaign when none exists', () => {
    draw(null);
    expect(screen.getByTestId('campaign-none')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start the campaign' })).toBeInTheDocument();
    expect(screen.getByLabelText('Currency')).toHaveValue('GBP');
  });
});

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  form.set('csrf', 'x');
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

describe('saveCampaign', () => {
  it('reads the deadline in the event’s own zone, never a zone the form sent', async () => {
    eventView.mockResolvedValueOnce({ timezone: 'America/New_York' });
    apiFetch.mockResolvedValueOnce({});
    const result = await actions.saveCampaign(
      undefined,
      formOf({
        eventId: EVENT,
        goal: '1000',
        currency: 'usd',
        deadlineDate: '2026-12-01',
        deadlineTime: '18:00',
        zone: 'Asia/Tokyo',
      }),
    );
    expect(result.ok).toBe(true);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/events/${EVENT}/fundraising/manage/campaign`,
        // 18:00 in New York on 1 December (EST, UTC−5).
        body: { goalMinor: 100_000, currency: 'USD', deadline: '2026-12-01T23:00:00.000Z' },
      }),
    );
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('reads a yen goal with no decimals and refuses one with them before any call', async () => {
    eventView.mockResolvedValue({ timezone: 'Asia/Tokyo' });
    apiFetch.mockResolvedValue({});
    await actions.saveCampaign(
      undefined,
      formOf({ eventId: EVENT, goal: '50000', currency: 'JPY', deadlineDate: '2026-12-01' }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { goalMinor: 50_000, currency: 'JPY', deadline: '2026-12-01T14:59:00.000Z' },
    });
    apiFetch.mockClear();
    const refused = await actions.saveCampaign(
      undefined,
      formOf({ eventId: EVENT, goal: '500.5', currency: 'JPY', deadlineDate: '2026-12-01' }),
    );
    expect(refused.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('refundDonation', () => {
  it('words a 503 as nothing refunded and any other 5xx as "refresh to see"', async () => {
    const reasonless = (status: number) =>
      new ApiError(status, {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
        fieldErrors: [],
      } as never);
    const fields = { eventId: EVENT, donationId: ID, reason: 'Asked for it back' };

    apiFetch.mockRejectedValueOnce(reasonless(503));
    const unavailable = await actions.refundDonation(undefined, formOf(fields));
    expect(unavailable).toMatchObject({ ok: false, code: 'unavailable' });
    if (!unavailable.ok) expect(unavailable.message).toContain('Nothing was refunded');

    apiFetch.mockRejectedValueOnce(reasonless(500));
    const broken = await actions.refundDonation(undefined, formOf(fields));
    expect(broken).toMatchObject({ ok: false, code: 'server_error' });
    if (!broken.ok) expect(broken.message).not.toContain('Nothing was refunded');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps the module’s reason for a refusal that is a state', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'That donation cannot be refunded — it has already been paid out.',
        fieldErrors: [],
        details: { reason: 'fundraising_donation_not_refundable' },
      } as never),
    );
    const result = await actions.refundDonation(
      undefined,
      formOf({ eventId: EVENT, donationId: ID, reason: 'x' }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'fundraising_donation_not_refundable',
      message: expect.stringContaining('paid out'),
    });
  });
});

describe('the copy', () => {
  function keysOf(node: unknown, prefix = ''): string[] {
    if (typeof node !== 'object' || node === null) return [prefix];
    return Object.entries(node).flatMap(([key, value]) =>
      keysOf(value, prefix === '' ? key : `${prefix}.${key}`),
    );
  }

  it('has the same keys in English and Spanish, none of them empty', () => {
    const enKeys = keysOf(en.settlements.event.donations).sort();
    expect(keysOf(es.settlements.event.donations).sort()).toEqual(enKeys);
    for (const messages of [en, es]) {
      const strings = JSON.stringify(messages.settlements.event.donations);
      expect(strings).not.toContain('""');
    }
  });
});
