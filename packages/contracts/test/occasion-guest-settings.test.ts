import { describe, expect, it } from 'vitest';

import type { GameDetails, PartyDetails } from '../src/event-occasions.js';
import type { MeetupRsvpSettingsView } from '../src/meetup-guests.js';
import {
  gameGuestSettings,
  partyGuestSettings,
  withdrawClosed,
} from '../src/occasion-guest-settings.js';

/** TASK-260 / TASK-261 (`EVT-24`, q1486): an occasion's answers, enforced by the guest pipeline. */

const current: MeetupRsvpSettingsView = {
  open: true,
  capacity: null,
  closesAt: null,
  maxGuests: 2,
  maxGuestsCeiling: 3,
  questions: [],
  options: {
    allowMaybe: true,
    approvalRequired: false,
    plusOneNamesRequired: false,
    shareLinkRsvp: true,
    hideGuestList: false,
    hideGuestCount: false,
    remindersEnabled: true,
    guestUploads: true,
  },
  placesTaken: 0,
  invitationsOpen: false,
};

const party: PartyDetails = {
  partyKind: 'birthday',
  capacity: 40,
  waitlist: false,
  plusOnesPerGuest: 5,
  plusOneNamesRequired: true,
  guestApproval: true,
  allowMaybe: false,
  guestListVisibility: 'count_only',
  rsvpCloseHours: 24,
  bringList: [],
  askDietary: true,
  payer: 'host',
  reminders: false,
};

describe('partyGuestSettings', () => {
  it('writes every answer the guest pipeline enforces', () => {
    expect(partyGuestSettings(party, '2027-03-06T18:00:00.000Z', current)).toEqual({
      capacity: 40,
      closesAt: '2027-03-05T18:00:00.000Z',
      maxGuests: 3,
      questions: [],
      waitlistEnabled: false,
      options: {
        ...current.options,
        allowMaybe: false,
        approvalRequired: true,
        plusOneNamesRequired: true,
        hideGuestList: true,
        hideGuestCount: false,
        remindersEnabled: false,
      },
    });
  });

  it('keeps the deadline with no start, and hides both for a hidden list', () => {
    const written = partyGuestSettings(
      { ...party, capacity: undefined, guestListVisibility: 'hidden', plusOnesPerGuest: 0 },
      null,
      current,
    );
    expect(written.capacity).toBeNull();
    expect('closesAt' in written).toBe(false);
    expect(written.options.hideGuestList && written.options.hideGuestCount).toBe(true);
    expect(written.options.plusOneNamesRequired).toBe(false);
  });
});

describe('gameGuestSettings', () => {
  it('counts the host in the players and takes no plus-ones', () => {
    const game = {
      sport: 'pickleball',
      playersMin: 4,
      playersMax: 8,
      skill: 'any',
      gender: 'any',
      waitlist: true,
      hostApproval: true,
    } as unknown as GameDetails;
    const written = gameGuestSettings(game, current);
    expect(written).toMatchObject({ capacity: 7, maxGuests: 0, waitlistEnabled: true });
    expect(written.options.approvalRequired).toBe(true);
  });
});

describe('withdrawClosed (TASK-261)', () => {
  const startsAt = new Date('2027-03-06T18:00:00.000Z');
  it('closes from the cutoff onwards', () => {
    expect(
      withdrawClosed({ cutoffHours: 12, startsAt, now: new Date('2027-03-06T05:59:59Z') }),
    ).toBe(false);
    expect(
      withdrawClosed({ cutoffHours: 12, startsAt, now: new Date('2027-03-06T06:00:00Z') }),
    ).toBe(true);
  });
  it('never closes without a cutoff or a start', () => {
    expect(withdrawClosed({ cutoffHours: null, startsAt, now: startsAt })).toBe(false);
    expect(withdrawClosed({ cutoffHours: 12, startsAt: null, now: startsAt })).toBe(false);
  });
});
