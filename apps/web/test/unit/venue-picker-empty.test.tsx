/**
 * TASK-134 · `EVT-4` — a venue search that finds nothing offers the address box.
 *
 * On prod no business is venue-capable yet, so every search came back empty
 * and the form said only "No venues match." with nowhere to go. The empty
 * state now links to the details form's address box and focuses it.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({ setEventVenue: vi.fn() }));
vi.mock('@/components/search/search-map', () => ({ SearchMap: () => null }));

const { VenuePicker } = await import('@/components/events/venue-picker');
const { EVENT_ADDRESS_ID } = await import('@/components/events/event-fields');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the venue picker’s empty search (TASK-134)', () => {
  it('says nothing was found and takes the organizer to the address box', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 })),
    );
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <VenuePicker
          csrf="x"
          eventId="5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11"
          current={null}
          startsAt={null}
          durationMin={null}
          partySize={2}
          locked={false}
        />
        <label htmlFor={EVENT_ADDRESS_ID}>Address</label>
        <input id={EVENT_ADDRESS_ID} />
      </NextIntlClientProvider>,
    );
    const address = screen.getByLabelText('Address');
    address.scrollIntoView = vi.fn();

    fireEvent.change(screen.getByLabelText(messages.events.venue.searchLabel), {
      target: { value: 'cafe' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: messages.events.venue.search }));
    });

    expect(screen.getByTestId('venue-none').textContent).toBe(
      'No venues found. Enter an address instead',
    );
    const link = screen.getByRole('link', { name: messages.events.venue.useAddress });
    expect(link).toHaveAttribute('href', `#${EVENT_ADDRESS_ID}`);
    fireEvent.click(link);
    expect(document.activeElement).toBe(address);
  });
});
