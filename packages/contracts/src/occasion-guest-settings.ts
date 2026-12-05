/**
 * A party's and a game's answers as the Meetup guest settings that enforce
 * them — TASK-260 / TASK-261 (`EVT-24`, `EVT-23`, `RSVP-1`; PRD §12 q1486).
 *
 * TASK-251 stored what a host chose (a cap, a waitlist, plus-ones, approval,
 * Maybe, who sees the list, an RSVP deadline, reminders) beside the event, and
 * nothing read it. The Meetup's own guest pipeline already decides each of
 * these under the event's lock, so the occasion's answers are written there —
 * one rule decides — through `PUT /events/:id/guests/settings`. What the form
 * does not ask (the questions, the share link) is carried over unchanged.
 *
 * A game's player limits count the host: `playersMax` 8 is the host and seven
 * more, as `occasionInviteLimit` reads it, and a game takes no plus-ones.
 */

import type { GameDetails, PartyDetails } from './event-occasions.js';
import type { MeetupRsvpSettingsView, MeetupRsvpSettingsWrite } from './meetup-guests.js';

const HOUR_MS = 3_600_000;

/**
 * TASK-261 (q1486, CourtReserve's "prevent withdrawing within…"): has a game's
 * drop-out window closed? Only a game that set one, from that many hours
 * before the start onwards; a game with no start never closes it.
 */
export function withdrawClosed(input: {
  readonly cutoffHours: number | null;
  readonly startsAt: Date | null;
  readonly now: Date;
}): boolean {
  if (input.cutoffHours === null || input.startsAt === null) return false;
  return input.now.getTime() >= input.startsAt.getTime() - input.cutoffHours * HOUR_MS;
}

/** `hours` before `startsAt`, or `undefined` (keep the deadline) when either is missing. */
function deadline(startsAt: string | null, hours: number | undefined): string | undefined {
  if (startsAt === null || hours === undefined || hours <= 0) return undefined;
  const start = Date.parse(startsAt);
  if (Number.isNaN(start)) return undefined;
  return new Date(start - hours * HOUR_MS).toISOString();
}

export function partyGuestSettings(
  details: PartyDetails,
  startsAt: string | null,
  current: MeetupRsvpSettingsView,
): MeetupRsvpSettingsWrite {
  const closesAt = deadline(startsAt, details.rsvpCloseHours);
  return {
    capacity: details.capacity ?? null,
    ...(closesAt === undefined ? {} : { closesAt }),
    maxGuests: Math.min(details.plusOnesPerGuest, current.maxGuestsCeiling),
    questions: current.questions,
    waitlistEnabled: details.waitlist,
    options: {
      ...current.options,
      allowMaybe: details.allowMaybe,
      approvalRequired: details.guestApproval,
      plusOneNamesRequired: details.plusOnesPerGuest > 0 && details.plusOneNamesRequired,
      hideGuestList: details.guestListVisibility !== 'everyone',
      hideGuestCount: details.guestListVisibility === 'hidden',
      remindersEnabled: details.reminders,
    },
  };
}

export function gameGuestSettings(
  details: GameDetails,
  current: MeetupRsvpSettingsView,
): MeetupRsvpSettingsWrite {
  return {
    capacity: Math.max(1, details.playersMax - 1),
    maxGuests: 0,
    questions: current.questions,
    waitlistEnabled: details.waitlist,
    options: {
      ...current.options,
      approvalRequired: details.hostApproval,
      plusOneNamesRequired: false,
    },
  };
}
