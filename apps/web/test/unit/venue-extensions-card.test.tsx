/**
 * The organizer's "Extend the session" card (TASK-243r, `RST-6`): past
 * extensions are listed with who pressed it, the new end and what the extra
 * time added or left owed; an open booking offers the minutes box and Extend;
 * a closed one says why; a refusal is worded by its reason; nothing renders
 * when the booking was never extended and cannot be; every refusal is worded
 * in both languages.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VENUE_EXTENSION_REFUSALS, type VenueBookingExtension } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({ extendEventVenueSession: vi.fn() }));

const { VenueExtensionsCard, extensionRefusalOf } =
  await import('@/components/events/venue-extensions-card');

afterEach(cleanup);

const EVENT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const extension = (overrides: Partial<VenueBookingExtension>): VenueBookingExtension => ({
  id: '0193a7c2-5d1e-7b3f-8a9c-000000000501',
  bookingId: '0193a7c2-5d1e-7b3f-8a9c-000000000502',
  minutes: 30,
  previousEnd: '2030-06-07T21:00:00.000Z',
  newEnd: '2030-06-07T21:30:00.000Z',
  by: 'organizer',
  payment: 'none',
  amountMinor: null,
  currency: null,
  createdAt: '2030-06-07T20:40:00.000Z',
  ...overrides,
});

function draw(
  extensions: readonly VenueBookingExtension[],
  open: boolean,
  locale: 'en' | 'es' = 'en',
) {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      <VenueExtensionsCard
        csrf="x"
        eventId={EVENT}
        extensions={extensions}
        open={open}
        timezone="UTC"
      />
    </NextIntlClientProvider>,
  );
}

describe('VenueExtensionsCard', () => {
  it('offers the minutes box and Extend on an open booking with none yet', () => {
    draw([], true);
    expect(screen.getByText('This booking has not been extended.')).toBeTruthy();
    const box = screen.getByLabelText('Extra minutes') as HTMLInputElement;
    expect(box.name).toBe('minutes');
    expect(box.min).toBe('5');
    expect(box.max).toBe('240');
    expect(box.step).toBe('5');
    expect(screen.getByRole('button', { name: 'Extend' })).toBeTruthy();
    const form = screen.getByTestId('venue-extension-form') as HTMLFormElement;
    const data = new FormData(form);
    expect(data.get('eventId')).toBe(EVENT);
    expect(data.get('minutes')).toBe('30');
  });

  it('lists each extension with who, the new end and what it added or left owed', () => {
    draw(
      [
        extension({ payment: 'added', amountMinor: 1_250, currency: 'USD' }),
        extension({
          id: '0193a7c2-5d1e-7b3f-8a9c-000000000503',
          minutes: 15,
          by: 'venue',
          newEnd: '2030-06-07T21:45:00.000Z',
          payment: 'owed',
          amountMinor: 600,
          currency: 'USD',
        }),
      ],
      true,
    );
    const list = screen.getByTestId('venue-extensions-list').textContent ?? '';
    expect(list).toMatch(/30 more minutes, by you: now ends 9:30/);
    expect(list).toMatch(/\$12\.50 added to the court payment still due\./);
    expect(list).toMatch(/15 more minutes, by the venue: now ends 9:45/);
    expect(list).toMatch(/\$6\.00 owed for the extra time/);
  });

  it('says why a closed booking cannot be extended, and draws no form', () => {
    draw([extension({})], false);
    expect(
      screen.getByText('Only an accepted booking that has not ended can be extended.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders nothing for a booking never extended that cannot be', () => {
    const { container } = draw([], false);
    expect(container.textContent).toBe('');
  });

  it('reads a refusal from the action’s code, and nothing else', () => {
    expect(
      extensionRefusalOf({
        ok: false,
        message: 'x',
        fieldErrors: [],
        code: 'extension:unit_taken',
      }),
    ).toBe('unit_taken');
    expect(
      extensionRefusalOf({ ok: false, message: 'x', fieldErrors: [], code: 'extension:made_up' }),
    ).toBeNull();
    expect(
      extensionRefusalOf({ ok: false, message: 'x', fieldErrors: [], code: 'waitlist:no_offer' }),
    ).toBeNull();
    expect(extensionRefusalOf({ ok: true, data: null })).toBeNull();
  });

  it('words every refusal, party and payment in both languages', () => {
    for (const messages of [en, es]) {
      const panel = (
        messages.events as unknown as Record<
          string,
          {
            refusal: Record<string, string>;
            by: Record<string, string>;
            payment: Record<string, string>;
          }
        >
      ).venueExtensions!;
      for (const reason of VENUE_EXTENSION_REFUSALS) {
        expect(panel.refusal[reason], reason).toBeTruthy();
      }
      for (const by of ['organizer', 'venue']) expect(panel.by[by], by).toBeTruthy();
      for (const payment of ['added', 'owed', 'none']) {
        expect(panel.payment[payment], payment).toBeTruthy();
      }
    }
  });

  it('draws in Spanish', () => {
    draw([], true, 'es');
    expect(screen.getByRole('button', { name: 'Alargar' })).toBeTruthy();
  });
});
