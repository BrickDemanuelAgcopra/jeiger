/**
 * Who holds a place at a Meetup, who waits, and who is next (TASK-173 ·
 * `RSVP-6`, `RSVP-8`; PDD §8.13; PRD §12 q1274).
 *
 * **Pure.** No database, no clock: the service loads the event's guests under
 * its row lock, asks this file what changes, and writes exactly that. So the
 * rules can be property-tested (FIFO, never over capacity) and walked as a
 * matrix (approval × waitlist) without a database.
 *
 * ## The rules
 *
 * - **A place** is held by `going`, `approved` and `pending_approval`, each
 *   with its +1s, plus the accepted cost-share participants (passed in as a
 *   number: they are the cost share's, mirrored, not ours to move).
 * - **Going**, with room: `going` — or `pending_approval` when the hosts
 *   approve guests and this one has not been approved. Without room:
 *   `waitlist`. A guest who already holds a place keeps it when they answer
 *   Going again.
 * - **Maybe** and **Declined** hold no place. Leaving a place frees it.
 * - **More +1s than the room left** is refused, never a demotion: a guest who
 *   is in stays in.
 * - **Promotion is FIFO by `firstRsvpAt`** and strict: if the head of the
 *   queue does not fit (their +1s), nobody behind them jumps it. A promoted
 *   guest who still needs approval becomes `pending_approval`, holding the
 *   place.
 * - **The hosts' decisions**: `approve` (pending → approved), `decline` (any →
 *   declined, freeing a place), `admit` (→ approved whatever the count — the
 *   capacity override).
 * - **Capacity lowered** never evicts anybody; it only stops promotions until
 *   enough places free.
 */

import type { MeetupAnswer, MeetupGuestDecision, MeetupGuestStatus } from '@jeiger/contracts';

export interface PolicyGuest {
  readonly id: string;
  readonly status: MeetupGuestStatus;
  readonly plusOnes: number;
  /** The first answer's instant, in ms — kept through changes of mind. */
  readonly firstRsvpAt: number;
  /** The hosts approved this guest once; a later Going needs no new approval. */
  readonly approved: boolean;
}

export interface PolicySettings {
  /** `null`: no limit. */
  readonly capacity: number | null;
  readonly approvalRequired: boolean;
  /**
   * TASK-260 (q1486): `false` refuses an answer that does not fit instead of
   * queueing it — a party whose host turned the waitlist off. Absent: on.
   */
  readonly waitlistEnabled?: boolean;
}

export type PolicyRefusal = 'no_room_for_plus_ones' | 'not_pending' | 'full';

export interface PolicyResult {
  readonly guests: readonly PolicyGuest[];
  /** The ids whose status changed, the answering guest first. */
  readonly changed: readonly string[];
}

const HOLDS = new Set<MeetupGuestStatus>(['going', 'approved', 'pending_approval']);

export function holdsPlace(status: MeetupGuestStatus): boolean {
  return HOLDS.has(status);
}

/** Places taken: the place-holding guests with their +1s, and the accepted participants. */
export function placesTaken(guests: readonly PolicyGuest[], participantsTaking: number): number {
  let taken = participantsTaking;
  for (const guest of guests) if (holdsPlace(guest.status)) taken += 1 + guest.plusOnes;
  return taken;
}

function freePlaces(
  guests: readonly PolicyGuest[],
  settings: PolicySettings,
  participantsTaking: number,
): number {
  if (settings.capacity === null) return Number.POSITIVE_INFINITY;
  return settings.capacity - placesTaken(guests, participantsTaking);
}

/** The status a guest holding (or being given) a place has. */
function placedStatus(
  guest: Pick<PolicyGuest, 'approved'>,
  settings: PolicySettings,
): MeetupGuestStatus {
  if (!settings.approvalRequired) return 'going';
  return guest.approved ? 'approved' : 'pending_approval';
}

/** The waitlist, first come first served. */
export function waitlistOrder(guests: readonly PolicyGuest[]): PolicyGuest[] {
  return guests
    .filter((guest) => guest.status === 'waitlist')
    .toSorted((a, b) => a.firstRsvpAt - b.firstRsvpAt || a.id.localeCompare(b.id));
}

/** Promote from the head of the waitlist while the head fits. Strict FIFO. */
function promote(
  guests: PolicyGuest[],
  settings: PolicySettings,
  participantsTaking: number,
  changed: string[],
): void {
  for (;;) {
    const [head] = waitlistOrder(guests);
    if (head === undefined) return;
    if (freePlaces(guests, settings, participantsTaking) < 1 + head.plusOnes) return;
    const index = guests.findIndex((guest) => guest.id === head.id);
    guests[index] = { ...head, status: placedStatus(head, settings) };
    if (!changed.includes(head.id)) changed.push(head.id);
  }
}

/**
 * One guest answers. `guestId` must be in `guests` (a new guest is added by
 * the caller with status `invited` and its `firstRsvpAt` set to now).
 */
export function applyAnswer(
  current: readonly PolicyGuest[],
  settings: PolicySettings,
  participantsTaking: number,
  change: { readonly guestId: string; readonly answer: MeetupAnswer; readonly plusOnes: number },
): PolicyResult | PolicyRefusal {
  const guests = [...current];
  const index = guests.findIndex((guest) => guest.id === change.guestId);
  const before = guests[index];
  if (before === undefined) throw new Error(`no guest ${change.guestId}`);
  const changed: string[] = [change.guestId];

  if (change.answer !== 'going') {
    guests[index] = { ...before, status: change.answer, plusOnes: change.plusOnes };
    promote(guests, settings, participantsTaking, changed);
    return { guests, changed };
  }

  if (holdsPlace(before.status)) {
    // Already in: only the +1s can change, and only into room that exists.
    const without = guests.filter((guest) => guest.id !== before.id);
    if (freePlaces(without, settings, participantsTaking) < 1 + change.plusOnes) {
      return 'no_room_for_plus_ones';
    }
    guests[index] = { ...before, plusOnes: change.plusOnes };
    promote(guests, settings, participantsTaking, changed);
    return { guests, changed };
  }

  const others = guests.filter((guest) => guest.id !== before.id);
  // Somebody already waiting is ahead of a newcomer: nobody jumps the queue.
  const queueAhead = waitlistOrder(others).some((guest) => guest.firstRsvpAt <= before.firstRsvpAt);
  const fits = freePlaces(others, settings, participantsTaking) >= 1 + change.plusOnes;
  // TASK-260: with the waitlist off, an answer that would queue is refused.
  if ((!fits || queueAhead) && settings.waitlistEnabled === false) return 'full';
  guests[index] = {
    ...before,
    plusOnes: change.plusOnes,
    status: fits && !queueAhead ? placedStatus(before, settings) : 'waitlist',
  };
  promote(guests, settings, participantsTaking, changed);
  return { guests, changed };
}

/** A host decides about one guest. */
export function applyDecision(
  current: readonly PolicyGuest[],
  settings: PolicySettings,
  participantsTaking: number,
  change: { readonly guestId: string; readonly decision: MeetupGuestDecision },
): PolicyResult | PolicyRefusal {
  const guests = [...current];
  const index = guests.findIndex((guest) => guest.id === change.guestId);
  const before = guests[index];
  if (before === undefined) throw new Error(`no guest ${change.guestId}`);
  const changed: string[] = [change.guestId];

  switch (change.decision) {
    case 'approve': {
      if (before.status !== 'pending_approval') return 'not_pending';
      guests[index] = { ...before, status: 'approved', approved: true };
      break;
    }
    case 'decline': {
      guests[index] = { ...before, status: 'declined' };
      break;
    }
    case 'admit': {
      guests[index] = { ...before, status: 'approved', approved: true };
      break;
    }
  }
  promote(guests, settings, participantsTaking, changed);
  return { guests, changed };
}

/** The settings changed (capacity raised, approval switched): promote what now fits. */
export function settle(
  current: readonly PolicyGuest[],
  settings: PolicySettings,
  participantsTaking: number,
): PolicyResult {
  const guests = [...current];
  const changed: string[] = [];
  promote(guests, settings, participantsTaking, changed);
  return { guests, changed };
}
