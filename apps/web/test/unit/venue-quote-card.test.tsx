/**
 * The venue's quote card (TASK-243l, `RST-7`): a shotgun quote names the round,
 * the time every group tees off and the groups on each starting hole, in both
 * languages; a quote without one says nothing about it.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VenueQuote } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({ answerVenueQuote: vi.fn() }));

const { VenueQuoteCard } = await import('@/components/events/venue-quote-card');

afterEach(cleanup);

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const QUOTE: VenueQuote = {
  id: '0193a7c2-5d1e-7b3f-8a9c-000000000101',
  bookingId: '0193a7c2-5d1e-7b3f-8a9c-000000000102',
  status: 'accepted',
  expired: false,
  currency: 'PHP',
  totalMinor: 10_000_000,
  lines: [
    { label: 'Green fees', quantity: 40, unitPriceMinor: 250_000, startsAt: null, endsAt: null },
  ],
  depositMinor: 0,
  depositDueAt: null,
  balanceDueAt: null,
  finalHeadcountAt: null,
  cancellation: [],
  expiresAt: '2027-05-15T15:59:00.000Z',
  note: null,
  shotgun: {
    holes: 18,
    starts: [
      { hole: 1, groups: 2 },
      { hole: 10, groups: 1 },
    ],
  },
  sentAt: '2027-05-01T00:00:00.000Z',
  decidedAt: '2027-05-02T00:00:00.000Z',
};

function draw(quote: VenueQuote, locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      <VenueQuoteCard
        csrf="x"
        eventId={EVENT}
        quote={quote}
        timezone="UTC"
        startsAt="2027-06-01T08:00:00.000Z"
        locked={false}
      />
    </NextIntlClientProvider>,
  );
}

describe('a shotgun quote', () => {
  it('names the round, the tee-off and the groups per starting hole', () => {
    draw(QUOTE);
    const shotgun = screen.getByTestId('venue-quote-shotgun');
    expect(shotgun.textContent).toMatch(/Shotgun start, 18 holes/);
    expect(shotgun.textContent).toMatch(/08:00/);
    expect(screen.getByText('Hole 1: 2 groups')).toBeTruthy();
    expect(screen.getByText('Hole 10: 1 group')).toBeTruthy();
  });

  it('is worded in Spanish', () => {
    draw(QUOTE, 'es');
    expect(screen.getByText('Hoyo 10: 1 grupo')).toBeTruthy();
  });

  it('says nothing of a shotgun on a quote without one', () => {
    draw({ ...QUOTE, shotgun: null });
    expect(screen.queryByTestId('venue-quote-shotgun')).toBeNull();
  });
});
