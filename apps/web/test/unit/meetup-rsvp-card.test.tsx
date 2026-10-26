/**
 * A Meetup's RSVPs on screen (TASK-173 · `RSVP-6`–`RSVP-9`; PRD §12 q1264,
 * q1275).
 *
 * - The card: a signed-in person answers; a visitor gives a name and an email
 *   when the share link may answer, and is sent to sign in when it may not;
 *   Maybe only when the hosts allow it; the caller's place in line; the names
 *   and the count unless the hosts hid them.
 * - The hosts' panel: the deadline on the event's own clock, and the decisions
 *   each kind of guest can be given.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  MeetupGuestList,
  MeetupPublicGuests,
  MeetupRsvpSettingsView,
  MyMeetupGuest,
} from '@jeiger/contracts';

import en from '../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/actions/meetup-rsvp.actions', () => ({
  answerMeetup: vi.fn(async () => ({ ok: true, data: null })),
  answerMeetupWithPass: vi.fn(async () => ({ ok: true, data: null })),
  requestMeetupCode: vi.fn(async () => ({ ok: true, data: null })),
  verifyMeetupCode: vi.fn(async () => ({ ok: true, data: null })),
  decideMeetupGuest: vi.fn(async () => ({ ok: true, data: null })),
  saveMeetupRsvpSettings: vi.fn(async () => ({ ok: true, data: null })),
}));

// Radix's checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const { MeetupRsvpCard } = await import('@/components/events/meetup-rsvp-card');
const { MeetupGuestsPanel } = await import('@/components/events/meetup-guests-panel');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

const VIEW: MeetupPublicGuests = {
  open: true,
  listHidden: false,
  countHidden: false,
  going: ['Ana', 'Ben'],
  maybe: [],
  goingCount: 2,
  maybeCount: 0,
  allowMaybe: true,
  shareLinkRsvp: true,
  plusOnesMax: 1,
  plusOneNamesRequired: false,
  closesAt: null,
  questions: [],
  restrictedQuestionIds: [],
};

function card(
  mode: 'signed_in' | 'pass' | 'visitor' | 'sign_in',
  view: Partial<MeetupPublicGuests> = {},
  mine: MyMeetupGuest | null = null,
) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MeetupRsvpCard
        csrf="csrf"
        eventId={EVENT}
        view={{ ...VIEW, ...view }}
        mine={mine}
        mode={mode}
      />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('the RSVP card', () => {
  it('lets a signed-in person answer, with Maybe when the hosts allow it', () => {
    card('signed_in');
    expect(screen.getByRole('radio', { name: 'Maybe' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send my answer' })).toBeTruthy();
    cleanup();
    card('signed_in', { allowMaybe: false });
    expect(screen.queryByRole('radio', { name: 'Maybe' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Can’t go' })).toBeTruthy();
  });

  it('shows the caller where they stand, and offers to change the answer', () => {
    card(
      'pass',
      {},
      {
        guestId: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
        status: 'waitlist',
        plusOnes: 1,
        plusOneNames: ['Kai'],
        waitlistPosition: 2,
      },
    );
    const status = screen.getByTestId('meetup-rsvp-status');
    expect(status.textContent).toContain('On the waitlist');
    expect(status.textContent).toContain('Number 2 in line');
    expect(status.textContent).toContain('Bringing 1 guest');
    expect(screen.getByRole('button', { name: 'Change my answer' })).toBeTruthy();
  });

  it('asks a visitor for a name and an email — or to sign in when the link may not answer', () => {
    card('visitor');
    expect(screen.getByLabelText('Your name')).toBeTruthy();
    expect(screen.getByLabelText('Your email')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Email me a code' })).toBeTruthy();
    cleanup();
    card('visitor', { shareLinkRsvp: false });
    expect(screen.queryByLabelText('Your email')).toBeNull();
    expect(screen.getByRole('link', { name: 'Sign in to answer' }).getAttribute('href')).toBe(
      `/login?next=${encodeURIComponent(`/events/${EVENT}`)}`,
    );
  });

  it('names who is going unless the hosts hid the list, and drops the block when both are hidden', () => {
    card('sign_in');
    const going = screen.getByRole('list', { name: 'Going' });
    expect(within(going).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('2 going')).toBeTruthy();
    cleanup();
    card('sign_in', { listHidden: true, going: [] });
    expect(screen.queryByRole('list', { name: 'Going' })).toBeNull();
    expect(screen.getByText('2 going')).toBeTruthy();
    cleanup();
    card('sign_in', { listHidden: true, countHidden: true, going: [], goingCount: null });
    expect(screen.queryByTestId('meetup-guests-public')).toBeNull();
  });
});

const SETTINGS: MeetupRsvpSettingsView = {
  open: true,
  capacity: 1,
  closesAt: '2026-11-04T00:00:00.000Z',
  maxGuests: 1,
  maxGuestsCeiling: 5,
  questions: [],
  options: {
    allowMaybe: true,
    approvalRequired: true,
    plusOneNamesRequired: false,
    shareLinkRsvp: true,
    hideGuestList: false,
    hideGuestCount: false,
  },
  placesTaken: 1,
};

const GUESTS: MeetupGuestList = {
  open: true,
  counts: {
    going: 1,
    maybe: 0,
    waitlist: 1,
    pendingApproval: 1,
    declined: 0,
    placesTaken: 2,
    capacity: 1,
  },
  items: [
    {
      id: 'participant:7d6c5b4a-3f2e-4d1c-9b0a-8f7e6d5c4b3a',
      source: 'participant',
      name: 'Cara',
      status: 'going',
      plusOnes: 0,
      plusOneNames: [],
      answers: [],
      firstRsvpAt: null,
      waitlistPosition: null,
    },
    {
      id: 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59',
      source: 'in_app',
      name: 'Femi',
      status: 'pending_approval',
      plusOnes: 1,
      plusOneNames: ['Kai'],
      answers: [],
      firstRsvpAt: '2026-10-24T10:00:00.000Z',
      waitlistPosition: null,
    },
    {
      id: '0f1e2d3c-4b5a-4968-8776-655443322110',
      source: 'share_link',
      name: 'Vee',
      status: 'waitlist',
      plusOnes: 0,
      plusOneNames: [],
      answers: [],
      firstRsvpAt: '2026-10-24T11:00:00.000Z',
      waitlistPosition: 1,
    },
  ],
};

describe('the hosts’ panel', () => {
  it('shows the deadline on the event’s own clock and keeps the saved options', () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <MeetupGuestsPanel
          csrf="csrf"
          eventId={EVENT}
          timezone="America/Toronto"
          settings={SETTINGS}
          guests={GUESTS}
          exportHref="/export.csv"
        />
      </NextIntlClientProvider>,
    );
    const deadline = screen.getByLabelText('RSVPs close (America/Toronto)') as HTMLInputElement;
    expect(deadline.value).toBe('2026-11-03T19:00');
    const settings = screen.getByRole('form', { name: 'RSVP settings' });
    expect(new FormData(settings as HTMLFormElement).get('timezone')).toBe('America/Toronto');
    expect(
      screen
        .getByRole('checkbox', { name: 'Approve each guest yourself' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('offers approval to the guest waiting for it, the override to the waitlist, and nothing to a participant', () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <MeetupGuestsPanel
          csrf="csrf"
          eventId={EVENT}
          timezone="America/Toronto"
          settings={SETTINGS}
          guests={GUESTS}
          exportHref="/export.csv"
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'Approve Femi' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Decline Femi' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Let Vee in over capacity' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cara/u })).toBeNull();
    expect(screen.getByText('+1 (Kai)')).toBeTruthy();
    expect(screen.getByText('#1 in line')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download the answers (CSV)' })).toBeTruthy();
  });
});
