/**
 * The league card (TASK-243m, `RST-6`): the offer words the owner's two rules
 * before the press (a missed week is still charged; cancelling stops later
 * charges and refunds a paid week only before the cut-off); a refusal is a
 * sentence with no button; a running league lists its weeks — an unpaid week
 * says it stays booked — and offers Cancel; every state and refusal is worded
 * in both languages.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VENUE_LEAGUE_REFUSALS,
  VENUE_LEAGUE_STATUSES,
  VENUE_LEAGUE_WEEK_STATES,
  type VenueLeague,
  type VenueLeagueWeek,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({ changeVenueLeague: vi.fn() }));

const { VenueLeagueCard } = await import('@/components/events/venue-league-card');

afterEach(cleanup);

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const week = (n: number, state: VenueLeagueWeek['state']): VenueLeagueWeek => ({
  week: n,
  eventId: `0193a7c2-5d1e-7b3f-8a9c-0000000001${String(n).padStart(2, '0')}`,
  bookingId:
    state === 'unbooked' ? null : `0193a7c2-5d1e-7b3f-8a9c-0000000002${String(n).padStart(2, '0')}`,
  startsAt: new Date(Date.UTC(2026, 11, 1 + 7 * (n - 1), 19)).toISOString(),
  state,
  amountMinor: state === 'unbooked' ? null : 4_000,
  chargeAt: new Date(Date.UTC(2026, 10, 28 + 7 * (n - 1), 19)).toISOString(),
  attempts: state === 'unpaid' ? 3 : state === 'paid' ? 1 : 0,
  nextAttemptAt: null,
  lastFailure: state === 'unpaid' ? 'card_declined' : null,
  bookingRefusal: state === 'unbooked' ? 'unit_taken' : null,
});
const LEAGUE: VenueLeague = {
  id: '0193a7c2-5d1e-7b3f-8a9c-000000000301',
  seriesId: '0193a7c2-5d1e-7b3f-8a9c-000000000302',
  businessId: '0193a7c2-5d1e-7b3f-8a9c-000000000303',
  status: 'active',
  weeks: 10,
  currency: 'USD',
  totalMinor: 12_000,
  paidMinor: 4_000,
  createdAt: '2026-11-25T12:00:00.000Z',
  cancelledAt: null,
  schedule: [week(1, 'paid'), week(2, 'unpaid'), week(3, 'scheduled'), week(4, 'unbooked')],
};

function draw(view: Parameters<typeof VenueLeagueCard>[0]['view'], locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      <VenueLeagueCard csrf="x" eventId={EVENT} view={view} timezone="UTC" locked={false} />
    </NextIntlClientProvider>,
  );
}

describe('the offer', () => {
  it('says what a league charges, and both of the owner’s rules, before the press', () => {
    draw({ league: null, offer: { weeks: 10, refusal: null } });
    expect(screen.getByRole('button', { name: 'Start the 10-week league' })).toBeTruthy();
    expect(screen.getByText(/A week nobody turns up for is still charged/)).toBeTruthy();
    expect(screen.getByText(/Cancelling stops every later charge/)).toBeTruthy();
    expect(screen.getByText(/never an open-ended subscription/)).toBeTruthy();
  });

  it('a refusal is a sentence with no button', () => {
    draw({ league: null, offer: { weeks: 10, refusal: 'no_saved_card' } });
    expect(screen.getByTestId('venue-league-refusal').textContent).toMatch(/Save a card/);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('draws nothing when there is neither a league nor an offer', () => {
    const { container } = draw({ league: null, offer: null });
    expect(container.textContent).toBe('');
  });
});

describe('a running league', () => {
  it('lists each week and offers Cancel', () => {
    draw({ league: LEAGUE, offer: null });
    expect(screen.getByTestId('venue-league-status').textContent).toMatch(
      /A 10-week league: \$40\.00 paid of \$120\.00/,
    );
    const weeks = screen.getByTestId('venue-league-weeks');
    expect(weeks.querySelectorAll('li')).toHaveLength(4);
    expect(weeks.querySelector('[data-state="unpaid"]')?.textContent).toMatch(
      /stays booked and unpaid; the league goes on/,
    );
    expect(weeks.querySelector('[data-state="unbooked"]')?.textContent).toMatch(/not charged/);
    expect(screen.getByText(/6 later weeks are booked as the dates are added/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel the league' })).toBeTruthy();
  });

  it('a cancelled league offers nothing to press but a new start', () => {
    draw({
      league: { ...LEAGUE, status: 'cancelled', cancelledAt: '2026-12-02T00:00:00.000Z' },
      offer: { weeks: 10, refusal: null },
    });
    expect(screen.queryByRole('button', { name: 'Cancel the league' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start the 10-week league' })).toBeTruthy();
  });
});

describe('copy', () => {
  it.each([
    ['en', en],
    ['es', es],
  ] as const)('words every status, week state and refusal in %s', (_locale, messages) => {
    const copy = messages.events.venueLeague as unknown as {
      status: Record<string, string>;
      state: Record<string, string>;
      refusal: Record<string, string>;
    };
    expect(Object.keys(copy.status).toSorted()).toEqual([...VENUE_LEAGUE_STATUSES].toSorted());
    expect(Object.keys(copy.state).toSorted()).toEqual([...VENUE_LEAGUE_WEEK_STATES].toSorted());
    expect(Object.keys(copy.refusal).toSorted()).toEqual([...VENUE_LEAGUE_REFUSALS].toSorted());
  });
});
