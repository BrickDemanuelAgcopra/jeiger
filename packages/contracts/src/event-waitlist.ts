/**
 * The event waitlist — `RSVP-2` (P86a · TASK-086a; feature map §14 row 2; PDD
 * §4 `rsvp`; ADR-103).
 *
 * > "Event waitlist: auto, capacity trigger, queue position, premium priority,
 * > auto-promotion, claim window, organizer override"
 *
 * Not to be confused with `waitlist.ts`, which is the **restaurant's** line
 * (`RST-1`, P81): that one is first come, first served and reads no plan, and
 * the two share nothing but the word. This one is ordered by a weighting an
 * administrator sets, promotes into a capped event, and holds the place it
 * offers until the claim window closes.
 *
 * ## The line is a pure function, because three things read it
 *
 * The API decides who to offer a freed place to, the organizer's console draws
 * the queue, and a waiting person is told their position. A second
 * implementation of "who is next" could disagree with the one that decides, so
 * the order lives here and every caller asks {@link eventWaitlistLine}.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

const MS_PER_MINUTE = 60_000;

/* ------------------------------------------------------------------ statuses */

/**
 * - `waiting` — in the queue.
 * - `offered` — a place has been held for them until `claimExpiresAt`. They are
 *   still *in* the line (an offer that lapses goes back to nobody, and the next
 *   person is offered instead), but their place is counted against capacity
 *   while the offer is live.
 * - `claimed` — they answered Yes inside the window. Terminal.
 * - `expired` — the window closed without an answer. Terminal, and the person
 *   may join again: losing a place is not a punishment.
 * - `cancelled` — they left the queue themselves. Terminal.
 * - `removed` — an organizer took them off. Terminal, and unlike `expired` the
 *   person cannot re-join, which is the `rsvps.removed` rule (PRD §12 q262).
 */
export const EVENT_WAITLIST_STATUSES = [
  'waiting',
  'offered',
  'claimed',
  'expired',
  'cancelled',
  'removed',
] as const;
export const EventWaitlistStatusSchema = z.enum(EVENT_WAITLIST_STATUSES);
export type EventWaitlistStatus = z.infer<typeof EventWaitlistStatusSchema>;

/** Still in the queue: waiting, or holding an offer. */
export const ACTIVE_EVENT_WAITLIST_STATUSES = [
  'waiting',
  'offered',
] as const satisfies readonly EventWaitlistStatus[];

/** The statuses whose headcount (`1 + guests`) is held against capacity. */
export const HOLDING_EVENT_WAITLIST_STATUSES = [
  'offered',
] as const satisfies readonly EventWaitlistStatus[];

const EVENT_WAITLIST_TRANSITIONS: Readonly<
  Record<EventWaitlistStatus, readonly EventWaitlistStatus[]>
> = {
  waiting: ['offered', 'cancelled', 'removed'],
  // `waiting` again: an organizer who reorders a queue may pull back an offer
  // they made by mistake, and the person is where they were.
  offered: ['claimed', 'expired', 'waiting', 'cancelled', 'removed'],
  claimed: [],
  expired: [],
  cancelled: [],
  removed: [],
};

export function canTransitionEventWaitlist(
  from: EventWaitlistStatus,
  to: EventWaitlistStatus,
): boolean {
  return EVENT_WAITLIST_TRANSITIONS[from].includes(to);
}

export function isActiveEventWaitlistStatus(status: EventWaitlistStatus): boolean {
  return (ACTIVE_EVENT_WAITLIST_STATUSES as readonly EventWaitlistStatus[]).includes(status);
}

/* --------------------------------------------------------------------- line */

export interface EventWaitlistEntry {
  readonly id: string;
  readonly status: EventWaitlistStatus;
  /** People this entry would bring, guests included: `1 + guests`. */
  readonly headcount: number;
  readonly joinedAt: Date;
  /**
   * The organizer's reorder. Lower is earlier, and any override precedes every
   * entry without one — "organizer override" in feature map §14 row 2.
   */
  readonly positionOverride: number | null;
  /** Whether `waitlist.priority` was allowed for this account at the last pass. */
  readonly priority: boolean;
}

/**
 * The effective instant an entry is ordered by: when it joined, moved earlier
 * by the administrator's weighting if this account holds `waitlist.priority`.
 *
 * **The bonus ships at zero** (`rsvp.waitlist_priority_bonus_minutes`), so out
 * of the box the queue is first come, first served and the perk changes
 * nothing nobody asked for. A large enough bonus is a strict tier. Feature map
 * §14 calls this "subscription weighting" and states no number, so there is
 * none to default to (PRD §12 q638).
 */
export function effectiveJoinedAt(entry: EventWaitlistEntry, bonusMinutes: number): number {
  const bonus = entry.priority ? Math.max(0, bonusMinutes) : 0;
  return entry.joinedAt.getTime() - bonus * MS_PER_MINUTE;
}

/**
 * The people still in the queue, in the order a freed place is offered to them.
 *
 * An organizer's override first (lowest number first), then the effective join
 * instant, then the id — so two entries made in the same millisecond have one
 * order everywhere, and the whole thing is a total order.
 *
 * Entries already holding an offer stay in the line and sort with everybody
 * else: they are not offered a second place, and pulling an offer back must
 * leave the person where they were.
 */
export function eventWaitlistLine<T extends EventWaitlistEntry>(
  entries: readonly T[],
  bonusMinutes: number,
): T[] {
  return entries
    .filter((entry) => isActiveEventWaitlistStatus(entry.status))
    .toSorted((left, right) => compareWaitlistEntries(left, right, bonusMinutes));
}

function compareWaitlistEntries(
  left: EventWaitlistEntry,
  right: EventWaitlistEntry,
  bonusMinutes: number,
): number {
  const leftOverride = left.positionOverride ?? Number.POSITIVE_INFINITY;
  const rightOverride = right.positionOverride ?? Number.POSITIVE_INFINITY;
  if (leftOverride !== rightOverride) return leftOverride - rightOverride;
  const byInstant = effectiveJoinedAt(left, bonusMinutes) - effectiveJoinedAt(right, bonusMinutes);
  return byInstant === 0 ? left.id.localeCompare(right.id) : byInstant;
}

/** An entry's place in the queue, from 1; null when it is not in it. */
export function eventWaitlistPositionOf(
  line: readonly EventWaitlistEntry[],
  id: string,
): number | null {
  const index = line.findIndex((entry) => entry.id === id);
  return index === -1 ? null : index + 1;
}

/**
 * Who the free places go to, and how many each takes.
 *
 * Walks the line offering whole entries: an entry that does not fit is skipped
 * rather than split, and the walk continues — a party of four must not block a
 * single place that the next person would take, and cutting a party in half is
 * not something anybody asked for. Entries already holding an offer are passed
 * over without consuming a place: the place they hold is already spent.
 */
export function nextEventWaitlistOffers<T extends EventWaitlistEntry>(
  line: readonly T[],
  placesFree: number,
): T[] {
  let left = placesFree;
  const offers: T[] = [];
  for (const entry of line) {
    if (left <= 0) break;
    if (entry.status !== 'waiting') continue;
    if (entry.headcount > left) continue;
    offers.push(entry);
    left -= entry.headcount;
  }
  return offers;
}

/** When an offer's claim window closes. */
export function claimWindowCloses(offeredAt: Date, claimWindowMinutes: number): Date {
  return new Date(offeredAt.getTime() + claimWindowMinutes * MS_PER_MINUTE);
}

/* ------------------------------------------------- what a surface may offer */

/**
 * Whether an offer is still worth anything.
 *
 * An offer's place is held **while `claim_expires_at` is ahead of the caller's
 * own `now`** and the delayed job that resolves it is bookkeeping (ADR-103 §2),
 * so the row can honestly say `offered` after the window has closed. Every
 * surface therefore asks the instant, not the status — `ticketHoldIsLive`'s
 * arrangement.
 */
export function eventWaitlistOfferIsLive(
  entry: { readonly status: EventWaitlistStatus; readonly claimExpiresAt: string | null },
  now: Date,
): boolean {
  if (entry.status !== 'offered' || entry.claimExpiresAt === null) return false;
  return Date.parse(entry.claimExpiresAt) > now.getTime();
}

/** What the person's own queue panel may draw. */
export interface EventWaitlistAttendeeActions {
  /** Claiming is answering Yes — there is no claim route (ADR-103 §4). */
  readonly canClaim: boolean;
  readonly canLeave: boolean;
  /** Offered, but the window closed before they got here. */
  readonly offerLapsed: boolean;
}

/**
 * A screen draws a control only where the owning service would accept it, and
 * derives that from the same transition table the service asks — a hand-written
 * list agrees today and drifts on the next transition (the P81b rule).
 */
export function eventWaitlistAttendeeActions(
  entry: { readonly status: EventWaitlistStatus; readonly claimExpiresAt: string | null },
  now: Date,
): EventWaitlistAttendeeActions {
  const live = eventWaitlistOfferIsLive(entry, now);
  return {
    canClaim: live,
    canLeave: canTransitionEventWaitlist(entry.status, 'cancelled'),
    offerLapsed: entry.status === 'offered' && !live,
  };
}

/** What one row of the organizer's line may draw. */
export interface EventWaitlistOrganizerActions {
  /** Offer this entry a place past capacity (`POST …/:entryId/offer`). */
  readonly canOffer: boolean;
  /** Move it in the queue (`PATCH …/:entryId`). */
  readonly canReorder: boolean;
  /** Take it off (`DELETE …/:entryId`). */
  readonly canRemove: boolean;
}

export function eventWaitlistOrganizerActions(
  status: EventWaitlistStatus,
): EventWaitlistOrganizerActions {
  return {
    canOffer: canTransitionEventWaitlist(status, 'offered'),
    canReorder: isActiveEventWaitlistStatus(status),
    canRemove: canTransitionEventWaitlist(status, 'removed'),
  };
}

/* ------------------------------------------------------------- wire shapes */

export const EventWaitlistJoinSchema = z
  .object({
    /** The same plus-ones an RSVP carries; bounded by the event's `maxGuests`. */
    guests: z.int().min(0).default(0),
  })
  .strict();
export type EventWaitlistJoin = z.infer<typeof EventWaitlistJoinSchema>;

/** Where an organizer puts an entry. `null` clears the override. */
export const EventWaitlistReorderSchema = z
  .object({ position: z.int().min(1).max(1_000_000).nullable() })
  .strict();
export type EventWaitlistReorder = z.infer<typeof EventWaitlistReorderSchema>;

const EventWaitlistEntryCoreSchema = z.object({
  id: IdSchema,
  eventId: IdSchema,
  status: EventWaitlistStatusSchema,
  guests: z.int().min(0),
  /** From 1 while in the queue; null once the entry is terminal. */
  position: z.int().min(1).nullable(),
  joinedAt: IsoDateTimeSchema,
  offeredAt: IsoDateTimeSchema.nullable(),
  /** When this person's held place is given back. */
  claimExpiresAt: IsoDateTimeSchema.nullable(),
  resolvedAt: IsoDateTimeSchema.nullable(),
});

/** A person's own entry. It never says whether anybody else is prioritised. */
export const EventWaitlistEntryViewSchema = EventWaitlistEntryCoreSchema.strict();
export type EventWaitlistEntryView = z.infer<typeof EventWaitlistEntryViewSchema>;

/**
 * An entry as the organizer sees it: who, and whether the queue's weighting
 * applied to them. A display name for the same reason the attendee list carries
 * one — a directory of user ids is not a directory.
 */
export const OrganizerWaitlistEntrySchema = EventWaitlistEntryCoreSchema.extend({
  userId: IdSchema,
  displayName: z.string().nullable(),
  priority: z.boolean(),
  positionOverride: z.int().nullable(),
}).strict();
export type OrganizerWaitlistEntry = z.infer<typeof OrganizerWaitlistEntrySchema>;

export const EventWaitlistLineSchema = z
  .object({
    eventId: IdSchema,
    /** Whether this event is taking waitlist entries at all. */
    open: z.boolean(),
    entries: z.array(OrganizerWaitlistEntrySchema),
    waitingCount: z.int().min(0),
    offeredCount: z.int().min(0),
    /** The weighting in force, so the console explains the order it drew. */
    priorityBonusMinutes: z.int().min(0),
    claimWindowMinutes: z.int().min(1),
  })
  .strict();
export type EventWaitlistLine = z.infer<typeof EventWaitlistLineSchema>;

/** One waitlist entry in the Super Admin list (§40 RSVPs & Attendance ▸ Waitlists). */
export const AdminWaitlistEntrySchema = OrganizerWaitlistEntrySchema.strict();
export type AdminWaitlistEntry = z.infer<typeof AdminWaitlistEntrySchema>;

export const AdminWaitlistListSchema = z
  .object({ items: z.array(AdminWaitlistEntrySchema), total: z.int().min(0) })
  .strict();
export type AdminWaitlistList = z.infer<typeof AdminWaitlistListSchema>;

/** The refusal codes the waitlist answers with, for clients to switch on. */
export const EVENT_WAITLIST_ERROR_CODES = [
  'waitlist_unavailable',
  'waitlist_closed',
  'waitlist_not_full',
  'waitlist_full',
  'waitlist_already_joined',
  'waitlist_already_rsvped',
  'waitlist_offer_expired',
  'waitlist_no_offer',
] as const;
export type EventWaitlistErrorCode = (typeof EVENT_WAITLIST_ERROR_CODES)[number];
