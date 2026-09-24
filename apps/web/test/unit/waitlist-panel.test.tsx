/**
 * The queue panel's four states, rendered (`RSVP-2`; P86c · TASK-086c).
 *
 * `eventWaitlistAttendeeActions` decides which of them a viewer is in, and is
 * property-tested in `@jeiger/contracts`. What is tested here is the half a
 * source grep cannot see: that the panel **asks it** rather than keeping its
 * own list of statuses, and that each answer draws the control it names.
 *
 * The case that matters most is the fourth. An offer whose claim window has
 * passed still says `offered` on the row — the job that resolves it is
 * bookkeeping (ADR-103 §2) — so a panel that switched on the status alone
 * would draw "Claim your place" on a place that is gone, and the person would
 * press it and be refused. The instant is what is asked, and the sentence is
 * what is shown.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { EventWaitlistEntryView } from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/attendance.actions', () => ({
  joinEventWaitlist: vi.fn(),
  leaveEventWaitlist: vi.fn(),
}));
vi.mock('@/actions/event.actions', () => ({ respondToEvent: vi.fn() }));

const { WaitlistPanel } = await import('@/components/events/waitlist-panel');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const NOW = Date.parse('2026-09-24T12:00:00.000Z');

function entry(over: Partial<EventWaitlistEntryView>): EventWaitlistEntryView {
  return {
    id: '7c1f9b1f-9b63-5b5f-ac5f-3e7f2e2d3b22',
    eventId: EVENT,
    status: 'waiting',
    guests: 0,
    position: 3,
    joinedAt: '2026-09-24T09:00:00.000Z',
    offeredAt: null,
    claimExpiresAt: null,
    resolvedAt: null,
    ...over,
  };
}

function draw(mine: EventWaitlistEntryView | null, waiting = 4): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <WaitlistPanel
        csrf="token"
        eventId={EVENT}
        entry={mine}
        maxGuests={2}
        waitingCount={waiting}
        now={NOW}
        locale="en"
      />
    </NextIntlClientProvider>,
  );
}

describe('somebody who is not in the queue', () => {
  it('is offered the way in, and told how long it is', () => {
    draw(null);
    expect(screen.getByTestId('waitlist-join')).toBeInTheDocument();
    expect(screen.getByTestId('waitlist-count')).toHaveTextContent('4 people are waiting');
    expect(screen.queryByTestId('waitlist-claim')).not.toBeInTheDocument();
  });

  it('is offered the way in when their entry is terminal, because it is over', () => {
    /*
     * `claimed`, `expired`, `cancelled` and `removed` all leave the queue, and
     * `eventWaitlistAttendeeActions` answers "nothing to do" for each. Three of
     * them may re-join and one may not, and the **API** decides which — so the
     * control is drawn and its refusal is what says no.
     */
    for (const status of ['claimed', 'expired', 'cancelled', 'removed'] as const) {
      cleanup();
      draw(entry({ status, position: null }));
      expect(screen.getByTestId('waitlist-join'), status).toBeInTheDocument();
      expect(screen.queryByTestId('waitlist-leave'), status).not.toBeInTheDocument();
    }
  });
});

describe('somebody waiting', () => {
  it('is told their place and offered the way out', () => {
    draw(entry({ status: 'waiting', position: 3 }));
    expect(screen.getByTestId('waitlist-position')).toHaveTextContent('number 3');
    expect(screen.getByTestId('waitlist-leave')).toBeInTheDocument();
    expect(screen.queryByTestId('waitlist-claim')).not.toBeInTheDocument();
  });

  it('is told they are on it when the API sent no position', () => {
    draw(entry({ status: 'waiting', position: null }));
    expect(screen.getByTestId('waitlist-position')).toHaveTextContent('on the waitlist');
  });
});

describe('somebody holding a live offer', () => {
  it('is offered the claim, and the window it runs on', () => {
    draw(
      entry({
        status: 'offered',
        claimExpiresAt: new Date(NOW + 3_600_000).toISOString(),
        guests: 1,
      }),
    );
    expect(screen.getByTestId('waitlist-claim')).toBeInTheDocument();
    expect(screen.getByTestId('waitlist-offered')).toHaveTextContent('2 places have come free');
    expect(screen.getByTestId('claim-countdown')).toBeInTheDocument();
    // Leaving stays available: an offer is not a commitment.
    expect(screen.getByTestId('waitlist-leave')).toBeInTheDocument();
  });

  it('sends the party the entry already carries, because the place is held for it', () => {
    draw(
      entry({ status: 'offered', claimExpiresAt: new Date(NOW + 60_000).toISOString(), guests: 2 }),
    );
    const hidden = document.querySelector<HTMLInputElement>('input[name="guests"]');
    expect(hidden?.value).toBe('2');
  });
});

describe('somebody whose window has closed', () => {
  /*
   * The whole reason the panel asks the instant. The row still says `offered`
   * until the delayed job settles it, and drawing Claim here would be a button
   * that is refused — on a place somebody was told was theirs.
   */
  it('is told so, and is not offered a claim', () => {
    draw(entry({ status: 'offered', claimExpiresAt: new Date(NOW - 1).toISOString() }));
    expect(screen.getByTestId('waitlist-lapsed')).toBeInTheDocument();
    expect(screen.queryByTestId('waitlist-claim')).not.toBeInTheDocument();
    expect(screen.queryByTestId('claim-countdown')).not.toBeInTheDocument();
  });

  it('may still leave the queue', () => {
    draw(entry({ status: 'offered', claimExpiresAt: new Date(NOW - 1).toISOString() }));
    expect(screen.getByTestId('waitlist-leave')).toBeInTheDocument();
  });
});
