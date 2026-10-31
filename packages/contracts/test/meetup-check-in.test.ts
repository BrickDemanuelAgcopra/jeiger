/**
 * TASK-223 (q1343): which Meetup guests have a code and may be checked in —
 * Going and Approved, and nobody else — and the shape a check-in answers.
 */

import { describe, expect, it } from 'vitest';

import {
  MEETUP_CHECK_IN_STATUSES,
  MEETUP_GUEST_STATUSES,
  MeetupCheckInSchema,
  PLACE_HOLDING_STATUSES,
  meetupGuestMayCheckIn,
} from '../src/index.js';

describe('meetupGuestMayCheckIn', () => {
  it.each(MEETUP_GUEST_STATUSES)('%s', (status) => {
    expect(meetupGuestMayCheckIn(status)).toBe(status === 'going' || status === 'approved');
  });

  it('is the place-holding statuses less the one still waiting for the hosts', () => {
    expect([...MEETUP_CHECK_IN_STATUSES].toSorted()).toEqual(
      PLACE_HOLDING_STATUSES.filter((status) => status !== 'pending_approval').toSorted(),
    );
  });
});

describe('MeetupCheckInSchema', () => {
  const guest = {
    id: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
    source: 'share_link',
    name: 'Ana',
    status: 'going',
    plusOnes: 1,
    plusOneNames: ['Ben'],
    answers: [],
    lastSentAt: null,
    firstRsvpAt: '2026-10-31T10:00:00.000Z',
    waitlistPosition: null,
    checkedInAt: '2026-10-31T19:05:00.000Z',
  };

  it('carries the guest as the hosts see them and whether it was a repeat', () => {
    expect(MeetupCheckInSchema.parse({ guest, alreadyCheckedIn: true }).guest.checkedInAt).toBe(
      '2026-10-31T19:05:00.000Z',
    );
  });

  it('refuses a guest row without checkedInAt (the strict row schema)', () => {
    const { checkedInAt: _dropped, ...older } = guest;
    expect(MeetupCheckInSchema.safeParse({ guest: older, alreadyCheckedIn: false }).success).toBe(
      false,
    );
  });
});
