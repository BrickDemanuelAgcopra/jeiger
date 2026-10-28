/**
 * The co-host section of the edit page (TASK-171 · `EVT-14`; PRD §12 q1271).
 *
 * - The creator sees each person's status, may withdraw a pending invitation,
 *   remove an accepted co-host, hand over before Send, and ask people from the
 *   picker — never somebody already on the list.
 * - A co-host sees the list and "Stop co-hosting" on their own row, and none
 *   of the creator's controls.
 * - After Send, nobody is offered the hand-over.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventCohostList, InviteeSuggestion } from '@jeiger/contracts';

import en from '../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/actions/cohost.actions', () => ({
  inviteCohost: vi.fn(async () => ({ ok: true, data: null })),
  removeCohost: vi.fn(async () => ({ ok: true, data: null })),
  handOverToCohost: vi.fn(async () => ({ ok: true, data: null })),
  leaveCohosting: vi.fn(async () => ({ ok: true, data: null })),
  answerCohostInvitation: vi.fn(async () => ({ ok: true, data: null })),
}));

const { CohostsForm } = await import('@/components/events/cohosts-form');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ANA = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const BEN = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';
const CARA = '7d6c5b4a-3f2e-4d1c-9b0a-8f7e6d5c4b3a';

function list(manage: boolean, selfId?: string): EventCohostList {
  return {
    open: true,
    manage,
    max: 10,
    items: [
      {
        userId: ANA,
        displayName: 'Ana López',
        status: 'accepted',
        invitedAt: '2026-10-24T10:00:00.000Z',
        answeredAt: '2026-10-24T10:05:00.000Z',
        self: selfId === ANA,
      },
      {
        userId: BEN,
        displayName: 'Ben Okafor',
        status: 'pending',
        invitedAt: '2026-10-24T11:00:00.000Z',
        answeredAt: null,
        self: selfId === BEN,
      },
    ],
  };
}

const PICKABLE: InviteeSuggestion[] = [
  { userId: BEN, displayName: 'Ben Okafor', sources: ['friends'] },
  { userId: CARA, displayName: 'Cara Diaz', sources: ['past_guests'] },
];

function draw(cohosts: EventCohostList, handOverOpen = true) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CohostsForm
        csrf="csrf-token"
        eventId={EVENT}
        cohosts={cohosts}
        invitees={cohosts.manage ? PICKABLE : []}
        handOverOpen={handOverOpen}
      />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('the co-host section', () => {
  it('gives the creator every control, and asks only people not on the list', () => {
    draw(list(true));
    const listed = screen.getByRole('list', { name: 'Co-hosts' });
    expect(within(listed).getByText('Co-host')).toBeTruthy();
    expect(within(listed).getByText('Invited')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make Ana López the creator' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Ana López as a co-host' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Withdraw the invitation to Ben Okafor' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Make Ben Okafor the creator' })).toBeNull();

    const pickable = screen.getByRole('list', { name: 'People you can ask' });
    expect(within(pickable).getAllByRole('listitem')).toHaveLength(1);
    const ask = screen.getByRole('button', { name: 'Ask Cara Diaz to co-host' });
    const data = new FormData(ask.closest('form') as HTMLFormElement);
    expect(data.get('userId')).toBe(CARA);
    expect(String(data.get('idempotencyKey'))).toMatch(/^[0-9a-f-]{36}:/u);
  });

  it('gives a co-host the list and a way out, and none of the creator’s controls', () => {
    draw(list(false, ANA));
    expect(screen.getByRole('button', { name: 'Stop co-hosting' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Make .* the creator/u })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove|Withdraw/u })).toBeNull();
    expect(screen.queryByTestId('cohost-picker')).toBeNull();
  });

  it('offers no hand-over once the invitations have gone out', () => {
    draw(list(true), false);
    expect(screen.queryByRole('button', { name: 'Make Ana López the creator' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove Ana López as a co-host' })).toBeTruthy();
  });

  it('stops offering the picker when the event is full', () => {
    draw({ ...list(true), max: 2 });
    expect(screen.queryByTestId('cohost-picker')).toBeNull();
    expect(screen.getByText('This event has 2 co-hosts, the most it can have.')).toBeTruthy();
  });
});
