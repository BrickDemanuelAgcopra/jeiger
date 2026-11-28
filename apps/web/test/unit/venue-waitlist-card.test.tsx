/**
 * The lane waitlist card (TASK-243n, `RST-6`): a full slot offers Join with the
 * claim window said; a waiting event shows its place and Leave; an offer shows
 * its deadline with Claim and Let them go; a lapsed offer says it went on; a
 * refusal is worded by its reason; nothing renders when the event cannot wait
 * and never did; every refusal is worded in both languages.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VENUE_WAITLIST_CLAIM_REFUSALS,
  VENUE_WAITLIST_JOIN_REFUSALS,
  type VenueWaitlistEntry,
  type VenueWaitlistView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({ changeVenueWaitlist: vi.fn() }));

const { VenueWaitlistCard, waitlistRefusalOf } =
  await import('@/components/events/venue-waitlist-card');

afterEach(cleanup);

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const entry = (overrides: Partial<VenueWaitlistEntry>): VenueWaitlistEntry => ({
  id: '0193a7c2-5d1e-7b3f-8a9c-000000000401',
  status: 'waiting',
  joinedAt: '2030-06-06T10:00:00.000Z',
  slotStart: '2030-06-07T19:00:00.000Z',
  slotEnd: '2030-06-07T21:00:00.000Z',
  unitsRequested: 1,
  position: 2,
  offerExpiresAt: null,
  ...overrides,
});
const view = (overrides: Partial<VenueWaitlistView>): VenueWaitlistView => ({
  entry: null,
  joinable: false,
  refusal: null,
  claimMinutes: 15,
  ...overrides,
});

function draw(shown: VenueWaitlistView, locale: 'en' | 'es' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      <VenueWaitlistCard csrf="x" eventId={EVENT} view={shown} timezone="UTC" locked={false} />
    </NextIntlClientProvider>,
  );
}

describe('VenueWaitlistCard', () => {
  it('offers Join for a full slot, with the claim window said', () => {
    draw(view({ joinable: true }));
    expect(screen.getByRole('button', { name: 'Join the waitlist' })).toBeTruthy();
    expect(screen.getByText(/held for the first in line for 15 minutes/)).toBeTruthy();
  });

  it('shows a waiting event its place, with Leave', () => {
    draw(view({ entry: entry({}) }));
    expect(screen.getByTestId('venue-waitlist-waiting').textContent).toMatch(/number 2 in line/);
    expect(screen.getByRole('button', { name: 'Leave the waitlist' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Join the waitlist' })).toBeNull();
  });

  it('shows an offer’s deadline with Claim and Let them go', () => {
    draw(
      view({
        entry: entry({
          status: 'offered',
          position: null,
          offerExpiresAt: '2030-06-06T12:15:00.000Z',
        }),
      }),
    );
    expect(screen.getByTestId('venue-waitlist-offered').textContent).toMatch(/until 12:15/);
    expect(screen.getByRole('button', { name: 'Claim the lanes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Let them go' })).toBeTruthy();
  });

  it('says a lapsed offer went to the next in line, and offers Join again when it may', () => {
    draw(view({ entry: entry({ status: 'lapsed', position: null }), joinable: true }));
    expect(screen.getByTestId('venue-waitlist-lapsed').textContent).toMatch(/next in line/);
    expect(screen.getByRole('button', { name: 'Join the waitlist' })).toBeTruthy();
  });

  it('renders nothing when the event cannot wait and never did', () => {
    const { container } = draw(view({ refusal: 'available' }));
    expect(container.textContent).toBe('');
    cleanup();
    const left = draw(view({ entry: entry({ status: 'left', position: null }) }));
    expect(left.container.textContent).toBe('');
  });

  it('draws no button while the event is locked', () => {
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <VenueWaitlistCard
          csrf="x"
          eventId={EVENT}
          view={view({ joinable: true })}
          timezone="UTC"
          locked
        />
      </NextIntlClientProvider>,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reads a refusal from the action’s code, and nothing else', () => {
    expect(
      waitlistRefusalOf({ ok: false, message: 'x', fieldErrors: [], code: 'waitlist:no_offer' }),
    ).toBe('no_offer');
    expect(
      waitlistRefusalOf({ ok: false, message: 'x', fieldErrors: [], code: 'waitlist:made_up' }),
    ).toBeNull();
    expect(
      waitlistRefusalOf({ ok: false, message: 'x', fieldErrors: [], code: 'hold:unit_taken' }),
    ).toBeNull();
    expect(waitlistRefusalOf({ ok: true, data: null })).toBeNull();
  });

  it('words every refusal in both languages', () => {
    for (const messages of [en, es]) {
      const refusal = (
        messages.events as unknown as Record<string, { refusal: Record<string, string> }>
      ).venueWaitlist!.refusal;
      for (const reason of [...VENUE_WAITLIST_JOIN_REFUSALS, ...VENUE_WAITLIST_CLAIM_REFUSALS]) {
        expect(refusal[reason], reason).toBeTruthy();
      }
    }
  });
});
