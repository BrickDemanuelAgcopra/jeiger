/**
 * The participants form's invitee picker (TASK-170 · `EVT-11`; PRD §12 q1266).
 *
 * - Open, it lists the server's first page with each person's sources, and
 *   each **Invite** posts the account's `userId` and display name — the one
 *   thing that lets the in-app invitation find them.
 * - Typing searches the BFF route by display name; the answer replaces the
 *   list, and an empty answer says so.
 * - Closed (`open: false`, the flag off or a Date Event), there is no picker
 *   and the typed row looks as it always did.
 *
 * The action is mocked; what it sends is `event-actions.test.ts`.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InviteeSuggestion } from '@jeiger/contracts';

import en from '../../messages/en.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({
  addParticipant: vi.fn(async () => ({ ok: true, data: null })),
  removeParticipant: vi.fn(async () => ({ ok: true, data: null })),
}));

const { ParticipantsForm } = await import('@/components/events/participants-form');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ANA: InviteeSuggestion = {
  userId: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
  displayName: 'Ana López',
  sources: ['friends', 'group_members'],
};
const BEN: InviteeSuggestion = {
  userId: 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59',
  displayName: 'Ben Okafor',
  sources: ['past_guests'],
};

function draw(invitees: { open: boolean; items: readonly InviteeSuggestion[] }) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ParticipantsForm
        csrf="csrf-token"
        eventId={EVENT}
        participants={[]}
        cap={50}
        isDate={false}
        locked={false}
        phoneCountries={[]}
        phoneDefault={undefined}
        invitees={{ open: invitees.open, items: [...invitees.items] }}
      />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the invitee picker', () => {
  it('lists the first page with sources, and Invite posts the account', () => {
    draw({ open: true, items: [ANA, BEN] });
    const list = screen.getByRole('list', { name: 'People you can invite' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Friend')).toBeTruthy();
    expect(within(list).getByText('In your group')).toBeTruthy();
    expect(within(list).getByText('Past guest')).toBeTruthy();

    const invite = screen.getByRole('button', { name: 'Invite Ana López' });
    const form = invite.closest('form') as HTMLFormElement;
    const data = new FormData(form);
    expect(data.get('userId')).toBe(ANA.userId);
    expect(data.get('name')).toBe('Ana López');
    expect(data.get('eventId')).toBe(EVENT);
    expect(data.get('email')).toBeNull();
    // And the typed row is labelled as the way in for everybody else.
    expect(screen.getByRole('heading', { name: 'Someone not on JEIGER' })).toBeTruthy();
  });

  it('searches by name as it is typed, through the BFF route', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({ open: true, items: [BEN] }, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    draw({ open: true, items: [ANA, BEN] });

    fireEvent.change(screen.getByLabelText('Find people on JEIGER'), { target: { value: 'ben' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(fetch).toHaveBeenCalledWith(`/api/events/${EVENT}/invitee-suggestions?q=ben`);
    const list = screen.getByRole('list', { name: 'People you can invite' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('Ben Okafor')).toBeTruthy();
  });

  it('says so when a search finds nobody', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ open: true, items: [] }, { status: 200 })),
    );
    draw({ open: true, items: [ANA] });
    fireEvent.change(screen.getByLabelText('Find people on JEIGER'), { target: { value: 'zed' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(screen.getByText('Nobody by that name. Type their details below instead.')).toBeTruthy();
  });

  it('is not drawn while closed, and the typed row is as it was', () => {
    draw({ open: false, items: [] });
    expect(screen.queryByTestId('invitee-picker')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Someone not on JEIGER' })).toBeNull();
    expect(screen.getByRole('form', { name: 'Add a participant' })).toBeTruthy();
  });
});
