/**
 * The instant booking panel (TASK-241c, `EVT-22`): every refusal the API can
 * give is worded in both languages, a live hold draws its courts and the time
 * left from the server's clock, and an open venue offers its free courts.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VENUE_HOLD_REFUSALS, type VenueHoldOptions } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

// Radix's checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({
  holdEventVenue: vi.fn(),
  releaseEventVenueHold: vi.fn(),
}));

const { VenueHoldPanel, remainingOf } = await import('@/components/events/venue-hold-panel');

afterEach(cleanup);

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const NOW = '2026-12-01T18:00:00.000Z';
const BASE: VenueHoldOptions = {
  available: true,
  refusal: null,
  holdMinutes: 10,
  unitsRequested: 2,
  freeUnits: [
    { id: '0193a7c2-5d1e-7b3f-8a9c-000000000001', label: 'Court 1' },
    { id: '0193a7c2-5d1e-7b3f-8a9c-000000000002', label: 'Court 2' },
  ],
  hold: null,
};

function draw(options: VenueHoldOptions) {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <VenueHoldPanel csrf="x" eventId={EVENT} options={options} now={NOW} locked={false} />
    </NextIntlClientProvider>,
  );
}

describe('the instant booking panel', () => {
  it('words every refusal in English and Spanish', () => {
    for (const messages of [en, es]) {
      const refusals = messages.events.venueHold.refusals as Record<string, string>;
      for (const reason of VENUE_HOLD_REFUSALS) expect(refusals[reason]).toBeTruthy();
    }
  });

  it('offers the free courts and the hold button', () => {
    draw(BASE);
    expect(screen.getByLabelText('Court 1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hold the courts' })).toBeTruthy();
  });

  it('draws a live hold with the time left from the server’s clock', () => {
    draw({
      ...BASE,
      hold: {
        bookingId: '0193a7c2-5d1e-7b3f-8a9c-0000000000aa',
        expiresAt: '2026-12-01T18:07:05.000Z',
        unitIds: [BASE.freeUnits[0]!.id],
      },
    });
    expect(screen.getByTestId('venue-hold-held').textContent).toBe('Held: Court 1. 7:05 left.');
  });

  it('says why when it cannot, and draws nothing when the flag is off', () => {
    draw({ ...BASE, available: false, refusal: 'notice', freeUnits: [] });
    expect(screen.getByTestId('venue-hold-refusal').textContent).toContain('too soon');
    cleanup();
    const { container } = draw({ ...BASE, available: false, refusal: 'off' });
    expect(container.innerHTML).toBe('');
  });

  it('sends the organizer to the venue’s own site in external mode (TASK-243g)', () => {
    const site = 'https://bookings.example-lanes.ph/reserve';
    draw({
      ...BASE,
      available: false,
      refusal: 'external',
      freeUnits: [],
      externalBookingUrl: site,
    });
    const link = screen.getByRole('link', { name: 'Book on the venue’s site' });
    expect(link.getAttribute('href')).toBe(site);
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByRole('button', { name: 'Hold the courts' })).toBeNull();
  });

  it('offers a back-nine start only where the course has a turn, and says the turn (TASK-243j)', () => {
    const at = '2026-12-02T10:10:00.000Z';
    const tee: NonNullable<VenueHoldOptions['tee']> = {
      pairing: 'open',
      playersPerTeeTime: 4,
      minPlayers: 1,
      products: [
        { holes: 9, pricePerPlayerMinor: 3500 },
        { holes: 18, pricePerPlayerMinor: 6000 },
      ],
      turnMin: 130,
      currency: 'GBP',
      teeTime: at,
      teeTimes: [{ at, free: 4, freeBack: 1 }],
      held: null,
    };
    draw({ ...BASE, freeUnits: [], tee });
    expect(
      screen.getByLabelText('Start a 9-hole round on the 10th tee (1 free there)'),
    ).toBeTruthy();
    expect(screen.getByTestId('venue-hold-route').textContent).toContain('about 130 minutes');
    cleanup();
    draw({ ...BASE, freeUnits: [], tee: { ...tee, turnMin: null, teeTimes: [{ at, free: 4 }] } });
    expect(screen.queryByTestId('venue-hold-route')).toBeNull();
    cleanup();
    draw({
      ...BASE,
      freeUnits: [],
      hold: {
        bookingId: '0193a7c2-5d1e-7b3f-8a9c-0000000000aa',
        expiresAt: '2026-12-01T18:07:05.000Z',
        unitIds: [],
      },
      tee: {
        ...tee,
        teeTime: '2026-12-02T08:00:00.000Z',
        held: {
          places: 2,
          exclusive: false,
          holes: 18,
          nine: 'front',
          turnTime: at,
        },
      },
    });
    // The clock is the host's here (no zone is passed), so the time itself is not asserted.
    expect(screen.getByTestId('venue-hold-held-route').textContent).toMatch(
      /^Your 18 holes reach the 10th tee at .+; your places are held there too\.$/,
    );
  });

  it('offers a 10th-tee start for any round on a two-tee course, and says the crossing (TASK-243k)', () => {
    const at = '2026-12-02T08:00:00.000Z';
    const tee: NonNullable<VenueHoldOptions['tee']> = {
      pairing: 'open',
      playersPerTeeTime: 4,
      minPlayers: 1,
      products: [{ holes: 18, pricePerPlayerMinor: 6000 }],
      turnMin: 130,
      crossover: true,
      currency: 'GBP',
      teeTime: at,
      teeTimes: [{ at, free: 4, freeBack: 3 }],
      held: null,
    };
    draw({ ...BASE, freeUnits: [], tee });
    expect(screen.getByLabelText('Start on the 10th tee (3 free there)')).toBeTruthy();
    expect(screen.getByTestId('venue-hold-route').textContent).toContain('1st and 10th tees');
    cleanup();
    draw({
      ...BASE,
      freeUnits: [],
      hold: {
        bookingId: '0193a7c2-5d1e-7b3f-8a9c-0000000000aa',
        expiresAt: '2026-12-01T18:07:05.000Z',
        unitIds: [],
      },
      tee: {
        ...tee,
        held: {
          places: 2,
          exclusive: false,
          holes: 18,
          nine: 'back',
          turnTime: '2026-12-02T10:10:00.000Z',
        },
      },
    });
    expect(screen.getByTestId('venue-hold-held-route').textContent).toMatch(
      /^Your round starts on the 10th tee and crosses to the 1st tee at .+; your places are held there too\.$/,
    );
  });

  it('counts down whole seconds and never below zero', () => {
    expect(remainingOf('2026-12-01T18:01:30.000Z', Date.parse(NOW))).toEqual({
      minutes: 1,
      seconds: 30,
    });
    expect(remainingOf('2026-12-01T17:59:00.000Z', Date.parse(NOW))).toEqual({
      minutes: 0,
      seconds: 0,
    });
  });
});
