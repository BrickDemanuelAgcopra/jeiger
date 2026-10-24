/* oxlint-disable no-await-in-loop -- each status is one case, asked in turn. */
/**
 * Who adds photos to a Meetup's album, as the rsvp module answers it
 * (TASK-175 · `EVT-16`; PRD §12 q1283).
 */

import { describe, expect, it } from 'vitest';

import { MeetupMediaGateRegistry } from '../../../src/modules/event/access/meetup-media-gate.registry.js';
import { MeetupMediaGateContributor } from '../../../src/modules/rsvp/meetup/meetup-media.gate.js';

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const GUEST = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const PARTICIPANT = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';

function gate(
  options: {
    type?: string;
    flags?: Record<string, boolean>;
    guestUploads?: boolean | null;
    status?: string | null;
    participant?: 'going' | 'declined';
  } = {},
) {
  const flags = { meetup_rsvp: true, meetup_guest_media: true, ...options.flags };
  return new MeetupMediaGateContributor(
    new MeetupMediaGateRegistry(),
    { factsFor: async () => ({ type: options.type ?? 'meetup' }) } as never,
    {
      meetupParticipants: async () =>
        options.participant === undefined
          ? []
          : [{ participantId: 'p', userId: PARTICIPANT, name: 'P', status: options.participant }],
    } as never,
    { isOn: async (key: string) => flags[key as keyof typeof flags] ?? false } as never,
    {
      settingsFor: async () =>
        options.guestUploads === null ? undefined : { guestUploads: options.guestUploads ?? true },
    } as never,
    {
      byUser: async (_eventId: string, userId: string) =>
        userId === GUEST && options.status !== null
          ? { status: options.status ?? 'going' }
          : undefined,
    } as never,
  );
}

describe('MeetupMediaGateContributor', () => {
  it('allows a guest who answered Going, Maybe, PendingApproval or Approved', async () => {
    for (const status of ['going', 'maybe', 'pending_approval', 'approved']) {
      expect(await gate({ status }).decide(GUEST, EVENT), status).toBe('allow');
    }
  });

  it('denies a guest who declined, waits in line, or was only invited, and a stranger', async () => {
    for (const status of ['declined', 'waitlist', 'invited', 'sent', 'withdrawn']) {
      expect(await gate({ status }).decide(GUEST, EVENT), status).toBe('deny');
    }
    expect(await gate().decide('someone-else', EVENT)).toBe('deny');
  });

  it('allows an accepted cost-share participant, not a declined one', async () => {
    expect(await gate({ status: null, participant: 'going' }).decide(PARTICIPANT, EVENT)).toBe(
      'allow',
    );
    expect(await gate({ status: null, participant: 'declined' }).decide(PARTICIPANT, EVENT)).toBe(
      'deny',
    );
  });

  it('denies every guest once the hosts switch guest photos off; a Meetup without settings allows', async () => {
    expect(await gate({ guestUploads: false }).decide(GUEST, EVENT)).toBe('deny');
    expect(await gate({ guestUploads: null }).decide(GUEST, EVENT)).toBe('allow');
  });

  it('abstains for another kind of event, or while either flag is off', async () => {
    expect(await gate({ type: 'standard' }).decide(GUEST, EVENT)).toBe('abstain');
    expect(await gate({ flags: { meetup_guest_media: false } }).decide(GUEST, EVENT)).toBe(
      'abstain',
    );
    expect(await gate({ flags: { meetup_rsvp: false } }).decide(GUEST, EVENT)).toBe('abstain');
  });
});
