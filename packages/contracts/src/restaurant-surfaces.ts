/**
 * What a restaurant surface *offers*, and where its links point (P81b ·
 * TASK-081b; shared with `apps/mobile` at TASK-094).
 *
 * `reservations.ts` and `waitlist.ts` hold the engine — what fits, what a line
 * looks like, what a policy costs. This holds the two things a *screen* needs
 * that a second copy could decide differently:
 *
 * 1. **Which controls exist.** "May the host mark this one a no-show yet?" is
 *    answered by `ReservationService.hostAction` under a row lock, and a
 *    console that worked it out separately would eventually draw a button that
 *    409s — or, worse, hide one that would have worked. So the tables below are
 *    derived from the same transition tables and the same `noShowAllowed` the
 *    service asks, and the unit test sweeps every status against both.
 * 2. **Where a link goes.** The seeded notification copy already carries
 *    `/reservations/{{reservationId}}` and `/waitlist/{{partyId}}`, and
 *    `RestaurantAnnouncer` already builds absolute URLs from them. Those paths
 *    are a contract between three things that never import each other — the
 *    API's copy, `apps/web`'s routes and (later) the phone's deep links — so
 *    they are written once here and a test holds the seed to them (PRD §12
 *    q541, whose whole subject is a deep link that silently pointed nowhere).
 *
 * Nothing here decides what the API decides. Every refusal is still the
 * service's, under its lock; a control this module offers is a control the
 * screen may *draw*, not one the platform has agreed to.
 */

import {
  RESERVATION_HOST_ACTIONS,
  RESERVATION_HOST_ACTION_STATUS,
  canTransitionReservation,
  isModifiableReservation,
  noShowAllowed,
  type ReservationHostActionName,
  type ReservationSlot,
  type ReservationStatus,
} from './reservations.js';
import {
  WAITLIST_HOST_ACTIONS,
  WAITLIST_HOST_ACTION_STATUS,
  canTransitionWaitlist,
  type WaitlistHostActionName,
  type WaitlistStatus,
} from './waitlist.js';

/*
 * ---------------------------------------------------------------------------
 * Paths
 * ---------------------------------------------------------------------------
 */

/**
 * A guest's own booking.
 *
 * The template form (`/reservations/{{reservationId}}`) is what the seeded
 * `deep_link_tpl` carries; this is the same path with a real id in it. Relative
 * on purpose — `DeepLinkTemplateSchema` takes a path so each surface can put
 * its own origin in front, which is exactly what q541 found sixty-eight rows
 * getting wrong.
 */
export function reservationPath(reservationId: string): string {
  return `/reservations/${encodeURIComponent(reservationId)}`;
}

/** A guest's own place in a line, when they have an account to sign in with. */
export function waitlistPartyPath(partyId: string): string {
  return `/waitlist/${encodeURIComponent(partyId)}`;
}

/**
 * The live-status page a party with **no account** is texted.
 *
 * The token is the whole credential, so it is a query parameter rather than a
 * path segment — `t` is already in the API's `SENSITIVE_KEYS`, which is what
 * keeps it out of pino and OTel. Called with no token it is the bare route,
 * which is what a page uses to build its own form action.
 */
export function waitlistStatusPath(token?: string): string {
  return token === undefined
    ? '/waitlist/status'
    : `/waitlist/status?t=${encodeURIComponent(token)}`;
}

/**
 * The guest experience survey a visitor is texted after their meal (P85d ·
 * `REV-3`).
 *
 * `waitlistStatusPath`'s shape and for its reason: the token is the whole
 * credential, so it rides as `?t=` — the one query parameter already in the
 * API's `SENSITIVE_KEYS`, which is what keeps it out of pino and OTel. Called
 * with no token it is the bare route, which is what the page uses to build its
 * own form action.
 *
 * There is deliberately **no signed-in twin**. A survey is answered by whoever
 * ate the meal, who is often not the account that booked the table, so the link
 * is the identity for everybody and the notification has no push channel to
 * need a path-only deep link for (ADR-102 §4).
 */
export function surveyAnswerPath(token?: string): string {
  return token === undefined ? '/survey' : `/survey?t=${encodeURIComponent(token)}`;
}

/** Where a booking link's ten-character code lands a guest. */
export function bookingLinkPath(code: string): string {
  return `/book/${encodeURIComponent(code)}`;
}

/** The `deep_link_tpl` forms, for the test that holds the seeded copy to these paths. */
export const RESTAURANT_DEEP_LINK_TEMPLATES = {
  reservation: '/reservations/{{reservationId}}',
  waitlistParty: '/waitlist/{{partyId}}',
} as const;

/*
 * ---------------------------------------------------------------------------
 * Which controls a screen may draw
 * ---------------------------------------------------------------------------
 */

/** What the front of house is asked about a booking before it can act. */
export interface HostReservationContext {
  readonly status: ReservationStatus;
  readonly startsAt: Date;
  readonly now: Date;
  /** `reservation.no_show_grace_minutes`, read from the API's own view. */
  readonly graceMinutes: number;
}

/**
 * The actions the book offers on one booking, in the order a shift works
 * through them.
 *
 * Exactly what `hostAction` accepts: the transition must be legal, and a
 * no-show additionally needs the grace after the start to have passed. A
 * screen that offered `no_show` early would earn a `too_early` 409 the person
 * can do nothing about except wait, so it is drawn only once it would work —
 * and the API still re-checks, because `now` moves between the render and the
 * click.
 */
export function hostReservationActionsFor(
  context: HostReservationContext,
): readonly ReservationHostActionName[] {
  return RESERVATION_HOST_ACTIONS.filter((action) => {
    if (!canTransitionReservation(context.status, RESERVATION_HOST_ACTION_STATUS[action])) {
      return false;
    }
    if (action !== 'no_show') return true;
    return noShowAllowed(context.startsAt, context.now, context.graceMinutes);
  });
}

/**
 * The actions the queue offers on one waiting party.
 *
 * `notify` is here whenever the transition allows it, which means a party
 * already notified is not offered it again — telling somebody twice that their
 * table is ready is the thing `notify`'s "told once" rule exists to prevent.
 */
export function waitlistHostActionsFor(status: WaitlistStatus): readonly WaitlistHostActionName[] {
  return WAITLIST_HOST_ACTIONS.filter((action) =>
    canTransitionWaitlist(status, WAITLIST_HOST_ACTION_STATUS[action]),
  );
}

/** What a guest may do to their own booking. */
export const GUEST_RESERVATION_ACTIONS = ['modify', 'cancel'] as const;
export type GuestReservationAction = (typeof GUEST_RESERVATION_ACTIONS)[number];

/**
 * The controls a guest's own booking page draws.
 *
 * Cancelling is deliberately wider than changing: `modify` is `confirmed`
 * alone (`isModifiableReservation`), while `cancel` covers anything that can
 * still reach `cancelled` — including a hold somebody wants to give back
 * before it lapses. Nobody may be kept in a booking, which is why the API's
 * cancel route carries no capability check either.
 */
export function guestReservationActionsFor(
  status: ReservationStatus,
): readonly GuestReservationAction[] {
  return GUEST_RESERVATION_ACTIONS.filter((action) =>
    action === 'modify'
      ? isModifiableReservation(status)
      : canTransitionReservation(status, 'cancelled'),
  );
}

/*
 * ---------------------------------------------------------------------------
 * The availability picker
 * ---------------------------------------------------------------------------
 */

/**
 * The buckets a day's slots are offered in.
 *
 * Not the restaurant's shifts: a shift is a business's own name for a window
 * and two of them can overlap, while this is only "which part of the day is
 * this", so a guest scanning forty starts can find seven o'clock. The
 * boundaries are wall-clock hours in the venue's zone.
 */
export const SLOT_PERIODS = ['morning', 'afternoon', 'evening'] as const;
export type SlotPeriod = (typeof SLOT_PERIODS)[number];

/** Local hour at which each period begins; anything earlier is `morning`. */
const PERIOD_FROM_HOUR: readonly (readonly [SlotPeriod, number])[] = [
  ['evening', 17],
  ['afternoon', 12],
  ['morning', 0],
];

export interface SlotGroup {
  readonly period: SlotPeriod;
  readonly slots: readonly ReservationSlot[];
}

/**
 * A day's slots in the three buckets, earliest first, empty buckets dropped.
 *
 * `timezone` is the **venue's**, never the reader's: a table at seven in the
 * evening in Lisbon is an evening table whoever is booking it and wherever
 * they are sitting. The hour is read one numeric field at a time rather than
 * through `formatToParts`, because Hermes has no dependable implementation of
 * it and `apps/mobile` draws this same picker (the P56 rule).
 */
export function groupSlotsByPeriod(
  slots: readonly ReservationSlot[],
  timezone: string,
): readonly SlotGroup[] {
  const buckets = new Map<SlotPeriod, ReservationSlot[]>();
  // `.sort()` on a copy the spread just made, not `.toSorted()`: Hermes has none
  // of the ES2023 change-by-copy methods, and the phone calls this (P94e).
  const ordered = [...slots];
  ordered.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  for (const slot of ordered) {
    const period = periodOf(slot.startsAt, timezone);
    const bucket = buckets.get(period);
    if (bucket === undefined) buckets.set(period, [slot]);
    else bucket.push(slot);
  }
  return SLOT_PERIODS.flatMap((period) => {
    const found = buckets.get(period);
    return found === undefined ? [] : [{ period, slots: found }];
  });
}

/** Which part of the venue's day an instant falls in. */
export function periodOf(at: Date, timezone: string): SlotPeriod {
  const hour = localHourOf(at, timezone);
  for (const [period, from] of PERIOD_FROM_HOUR) {
    if (hour >= from) return period;
  }
  /* c8 ignore next -- `morning` is `>= 0`, so the loop always answers. */
  return 'morning';
}

/**
 * The wall-clock hour of an instant in a zone.
 *
 * One `format()` call for one numeric field. `hourCycle: 'h23'` because `'h24'`
 * renders midnight as 24 and `hour12` renders it as 12 — both of which would
 * put a midnight slot in the evening bucket of the day before.
 */
function localHourOf(at: Date, timezone: string): number {
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    hourCycle: 'h23',
  }).format(at);
  const hour = Number.parseInt(text, 10);
  return Number.isNaN(hour) ? 0 : hour;
}
