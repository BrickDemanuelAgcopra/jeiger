/**
 * What the phone's restaurant screens say (P94e · TASK-094e · `RST-1`).
 *
 * The phone has no message catalogue, so these are the web's English
 * (`apps/web/messages/en.json` → `reservations`). Every status is **worded**,
 * never printed as its enum (q459's rule), and each table is total over its
 * contracts list — `satisfies Record<…>` makes a new status a compile error
 * here rather than a raw `no_show` on somebody's screen.
 *
 * What a screen may *do* is not decided here: which controls a booking offers,
 * how a day's slots are grouped and where a link points are
 * `@jeiger/contracts`' (`restaurant-surfaces.ts`), shared with the web.
 */

import type {
  CancellationPolicy,
  ReservationStatus,
  SlotPeriod,
  WaitlistStatus,
} from '@jeiger/contracts';

export const RESERVATION_STATUS_LABEL = {
  held: 'Held',
  confirmed: 'Confirmed',
  arrived: 'You have arrived',
  seated: 'Seated',
  completed: 'Finished',
  cancelled: 'Cancelled',
  no_show: 'Recorded as a no-show',
  expired: 'The hold ran out',
} as const satisfies Record<ReservationStatus, string>;

export const WAITLIST_STATUS_LABEL = {
  waiting: 'Waiting',
  notified: 'Table ready',
  seated: 'Seated',
  no_show: 'Missed',
  cancelled: 'Left the line',
  removed: 'Removed',
} as const satisfies Record<WaitlistStatus, string>;

/** What a party that is no longer in the line is told, by how it left. */
export const WAITLIST_GONE = {
  waiting: 'You are in the line.',
  notified: 'Your table is ready.',
  seated: 'You have been seated. Enjoy your meal.',
  no_show: 'The table went to the next party.',
  cancelled: 'You have left the line.',
  removed: 'The restaurant has taken you out of the line.',
} as const satisfies Record<WaitlistStatus, string>;

export const SLOT_PERIOD_LABEL = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  evening: 'Evening',
} as const satisfies Record<SlotPeriod, string>;

/**
 * The restaurant's terms, in one sentence. Since TASK-330 (`RST-8`) a venue
 * may charge the fee its policy fixed to the held card, so the sentence says so
 * before a card is entered.
 */
export function policySentence(policy: CancellationPolicy): string {
  if (policy.freeCancelMinutes === 0 && policy.cardRequired === 'never') {
    return 'Free to cancel at any time.';
  }
  const free = `Free to cancel up to ${String(policy.freeCancelMinutes)} minutes before.`;
  return policy.cardRequired === 'never'
    ? free
    : `${free} This restaurant asks for a card on some bookings, and may charge it a fee if you cancel late or do not arrive.`;
}

/** "2 people". */
export function peopleLabel(count: number): string {
  return `${String(count)} ${count === 1 ? 'person' : 'people'}`;
}

/**
 * A start as the **venue's** wall clock — its seven o'clock, wherever the
 * phone is. One `format()` call, which Hermes supports; only `formatToParts`
 * is the unreliable one, and nothing is parsed back out of this string.
 */
export function slotTimeLabel(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/**
 * A booking's day and time. In the venue's zone when the screen knows it (the
 * Reserve screen has the options' `timezone`); otherwise the phone's own,
 * because a `Reservation` carries no zone (PRD §12 q848).
 */
export function bookingWhenLabel(iso: string, timezone?: string | null): string {
  return new Intl.DateTimeFormat(undefined, {
    ...(timezone === undefined || timezone === null ? {} : { timeZone: timezone }),
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/**
 * A `YYYY-MM-DD` the venue offers, as "Mon 3 Oct".
 *
 * Noon UTC formatted **in UTC**: the date is already the venue's, so no zone
 * may move it — the web's reasoning, and the reason it is not `new Date(day)`.
 */
export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${date}T12:00:00Z`));
}

/**
 * Whole minutes until an instant, never negative — "4 min left" is true in
 * every zone (P60's rule for time in copy). `now` is a parameter so a test can
 * hold it.
 */
export function minutesUntil(iso: string, now: Date): number {
  const ms = Date.parse(iso) - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / 60_000);
}
