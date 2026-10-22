/**
 * Create Event ▸ Date Event sits beside Meetup Event even without Date Mode
 * (owner, 2026-10-22, TASK-145, PRD §12 q1238 · `HOME-3`).
 *
 * `can('event.create.date')` refuses for `mode` while Date Mode is off, and
 * `gateOutcome` hides a `mode` refusal, so the submenu showed Meetup Event
 * alone. The feed now draws an action `productCardModePrompts` names, unmarked,
 * and its press opens the Date Mode switch in Settings instead of making a
 * draft the API would refuse.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';

const push = vi.fn();
const router = { refresh: vi.fn(), push };
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const createEventDraft = vi.fn();
const dateInvitees = vi.fn(async () => []);
vi.mock('@/actions/product.actions', () => ({
  createEventDraft: (...args: unknown[]) => createEventDraft(...args),
  dateInvitees: () => dateInvitees(),
  recordProductAction: vi.fn(),
}));

const { MasonryFeed } = await import('@/components/feed/masonry-feed');

const card = {
  productId: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
  productSlug: 'croissant',
  name: 'Croissant',
  priceMinor: 250,
  currency: 'USD',
  stockStatus: 'in_stock',
  businessId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427',
  businessName: 'Corner Bakery',
  businessSlug: 'corner-bakery',
  image: {
    mediaId: '9b2f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e0f',
    aspect: 1,
    variants: [{ name: 'card', url: 'https://cdn.jeiger.test/c.webp', width: 400, height: 400 }],
  },
  share: { url: 'https://jeiger.test/p', appUrl: 'jeiger://p' },
  visitUrl: null,
  featured: false,
  sponsored: false,
} as const;

function openCreateEvent(modePrompts?: readonly 'create-date-event'[]): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <MasonryFeed
        csrf="token"
        signedIn
        initialItems={[card] as never[]}
        initialCursor={null}
        initialHasMore={false}
        columns={{ sm: 1, md: 2, lg: 3, xl: 4, colMinPx: 200, gapPx: 16 }}
        // What `cardAvailability` makes of a Date Event refused for `mode`.
        availability={{ 'create-meetup-event': 'allow', 'create-date-event': 'hide' }}
        {...(modePrompts === undefined ? {} : { modePrompts })}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Croissant' }), {
    key: 'Enter',
  });
  fireEvent.keyDown(screen.getByRole('menuitem', { name: /^Create Event/u }), {
    key: 'ArrowRight',
  });
}

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  push.mockReset();
  createEventDraft.mockReset();
  dateInvitees.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Create Event ▸ Date Event without Date Mode (TASK-145)', () => {
  it('draws Date Event beside Meetup Event, unmarked', async () => {
    openCreateEvent(['create-date-event']);
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: 'Meetup Event' })).toBeTruthy(),
    );
    expect(screen.getByRole('menuitem', { name: 'Date Event' })).toBeTruthy();
  });

  it('opens the Date Mode switch in Settings and makes no draft', async () => {
    openCreateEvent(['create-date-event']);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Date Event' }));
    expect(push).toHaveBeenCalledWith('/settings#date-mode');
    expect(dateInvitees).not.toHaveBeenCalled();
    expect(createEventDraft).not.toHaveBeenCalled();
  });

  it('still hides it when nothing asks for the prompt', async () => {
    openCreateEvent();
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: 'Meetup Event' })).toBeTruthy(),
    );
    expect(screen.queryByRole('menuitem', { name: 'Date Event' })).toBeNull();
  });
});
