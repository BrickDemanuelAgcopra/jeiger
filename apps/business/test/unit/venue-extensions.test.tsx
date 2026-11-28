/**
 * The booking page's session extensions panel (TASK-243o · `RST-6`).
 *
 * Every refusal the API answers is worded in both catalogues; the list says
 * who extended, the new end and what the extra time owes; and the form is drawn
 * only while the booking is open, sending the minutes typed.
 */

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  VENUE_EXTENSION_PARTIES,
  VENUE_EXTENSION_PAYMENTS,
  VENUE_EXTENSION_REFUSALS,
  type VenueBookingExtension,
} from '@jeiger/contracts';

const actions = vi.hoisted(() => ({
  extendBookingAction: vi.fn(async (_previous: unknown, _form: FormData) => ({
    ok: false as const,
    message: 'The booking cannot be extended: unit_taken.',
    fieldErrors: [],
    code: 'unit_taken',
  })),
}));
vi.mock('@/actions/venue-booking.actions', () => actions);

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { VenueExtensionsPanel } from '@/components/bookings/venue-extensions';

const BUSINESS = 'dddddddd-0000-4000-8000-00000000d001';
const BOOKING = 'ffffffff-0000-4000-8000-000000000001';

const EXTENSION: VenueBookingExtension = {
  id: '44444444-0000-4000-8000-000000000001',
  bookingId: BOOKING,
  minutes: 30,
  previousEnd: '2030-06-07T20:00:00.000Z',
  newEnd: '2030-06-07T20:30:00.000Z',
  by: 'organizer',
  payment: 'added',
  amountMinor: 2000,
  currency: 'GBP',
  createdAt: '2030-06-07T19:00:00.000Z',
};

function draw(open: boolean, extensions: readonly VenueBookingExtension[] = []) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <VenueExtensionsPanel
        businessId={BUSINESS}
        bookingId={BOOKING}
        extensions={extensions}
        open={open}
        timezone="UTC"
        csrfField={<input type="hidden" name="csrf" value="token" />}
      />
    </NextIntlClientProvider>,
  );
}

describe('session extension copy', () => {
  it.each([
    ['en', messages],
    ['es', esMessages],
  ])('words every refusal, party and payment in %s', (_language, catalogue) => {
    const copy = catalogue.bookings.extensions;
    for (const refusal of VENUE_EXTENSION_REFUSALS) {
      expect(copy.refusal[refusal], refusal).toBeTruthy();
    }
    for (const party of VENUE_EXTENSION_PARTIES) expect(copy.by[party], party).toBeTruthy();
    for (const payment of VENUE_EXTENSION_PAYMENTS) {
      expect(copy.payment[payment], payment).toBeTruthy();
    }
  });
});

describe('VenueExtensionsPanel', () => {
  it('lists an extension: who, the new end and what was added to the court payment', () => {
    draw(true, [EXTENSION]);
    // ICU may join the time and the day period with a narrow no-break space.
    expect(
      screen.getByText(/^30 more minutes, by the organizer: now ends 8:30\sPM\.$/u),
    ).toBeTruthy();
    expect(screen.getByText(/added to the court payment still due/u)).toBeTruthy();
  });

  it('draws no form once the booking is not open', () => {
    draw(false);
    expect(screen.queryByTestId('venue-extension-form')).toBeNull();
    expect(
      screen.getByText('Only an accepted booking that has not ended can be extended.'),
    ).toBeTruthy();
  });

  it('sends the minutes typed and words a refusal by its reason', async () => {
    draw(true);
    const box = screen.getByLabelText('Extra minutes');
    await userEvent.clear(box);
    await userEvent.type(box, '45');
    await userEvent.click(screen.getByRole('button', { name: 'Extend' }));

    const form = actions.extendBookingAction.mock.calls.at(-1)?.[1];
    expect(form?.get('minutes')).toBe('45');
    expect(form?.get('bookingId')).toBe(BOOKING);
    expect(form?.get('businessId')).toBe(BUSINESS);
    expect(
      await screen.findByText(
        'Another booking needs one of these lanes or courts within the extra time (turnaround included). Try fewer minutes.',
      ),
    ).toBeTruthy();
  });
});
