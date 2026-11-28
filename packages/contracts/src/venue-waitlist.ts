/**
 * The lane waitlist — TASK-243n (`RST-6`; PRD §12 q1460–q1464, ADR-181 §5).
 *
 * When no lanes are free for an event's slot, its organizer may wait for it. A
 * lane that frees — a cancellation, a declined or withdrawn booking, a hold that
 * lapsed or was given back — is offered to the **head of the line**: the
 * platform holds the lanes for that organizer's event for a short claim window
 * (`venue.waitlist_claim_minutes`). Claiming turns the offer into an ordinary
 * hold (`venue.hold_minutes`, Send or the facility payment confirms it); an
 * unclaimed offer lapses and the lanes pass to the next in line. The restaurant
 * line's pattern (P77): one lock, a pure order, the head told once.
 *
 * Nobody is offered a lane that is still held: the pass reads the venue's live
 * cell holds under the venue lock (a hold counts while its deadline is ahead of
 * the pass's own `now`) and `venueWaitlistOffers` picks only free units, so a
 * lane another hold still has is never in an offer — and the exclusion
 * constraint on `venue_cell_holds` refuses one anyway.
 *
 * The order is first come, first served (`venueWaitlistLine`); an entry whose
 * lanes do not fit what freed (it needs two, one freed) is passed over and
 * keeps its place for the next lane (PRD §12 q1461).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import type { VenueBookingStatus } from './venue-booking.js';
import type { VenueUnitAdjacency } from './venue-types.js';
import {
  pickVenueUnits,
  venueCellHoldsFor,
  type VenueCellHold,
  type VenueUnitCells,
} from './venue-units.js';

/**
 * Where an entry is:
 * - `waiting` — in line;
 * - `offered` — lanes are held for it until `offer_expires_at`;
 * - `claimed` — the organizer kept the offer (it became their hold, or their
 *   booking);
 * - `lapsed` — the claim window closed unclaimed; the lanes went on down the line;
 * - `left` — the organizer left the line, or gave the offered lanes back;
 * - `closed` — the slot began, or the event no longer asks for this venue,
 *   slot or set-up, or it got a booking some other way.
 */
export const VENUE_WAITLIST_STATUSES = [
  'waiting',
  'offered',
  'claimed',
  'lapsed',
  'left',
  'closed',
] as const;
export const VenueWaitlistStatusSchema = z.enum(VENUE_WAITLIST_STATUSES);
export type VenueWaitlistStatus = z.infer<typeof VenueWaitlistStatusSchema>;

/** The statuses in which an entry is still in line (at most one per event, by index). */
export const LIVE_VENUE_WAITLIST_STATUSES = [
  'waiting',
  'offered',
] as const satisfies readonly VenueWaitlistStatus[];

/**
 * Why an organizer may not join:
 * - `off` — `venue_waitlist` is off;
 * - `available` — a lane is free for the slot: hold it instead;
 * - `not_waitable` — the slot cannot be held instantly for another reason
 *   (no venue, slot or set-up; not an instant offer; inside its notice; a golf
 *   tee time; already booked);
 * - `already_waiting` — the event is already in this line.
 */
export const VENUE_WAITLIST_JOIN_REFUSALS = [
  'off',
  'available',
  'not_waitable',
  'already_waiting',
] as const;
export const VenueWaitlistJoinRefusalSchema = z.enum(VENUE_WAITLIST_JOIN_REFUSALS);
export type VenueWaitlistJoinRefusal = z.infer<typeof VenueWaitlistJoinRefusalSchema>;

/** Why a claim was refused: there is no offer standing for the event. */
export const VENUE_WAITLIST_CLAIM_REFUSALS = ['no_offer'] as const;
export const VenueWaitlistClaimRefusalSchema = z.enum(VENUE_WAITLIST_CLAIM_REFUSALS);
export type VenueWaitlistClaimRefusal = z.infer<typeof VenueWaitlistClaimRefusalSchema>;

/** The event's place in the line, as its organizer reads it. */
export const VenueWaitlistEntrySchema = z
  .object({
    id: IdSchema,
    status: VenueWaitlistStatusSchema,
    joinedAt: IsoDateTimeSchema,
    slotStart: IsoDateTimeSchema,
    slotEnd: IsoDateTimeSchema,
    unitsRequested: z.int().min(1),
    /** 1 for the head of the line while `waiting`; null otherwise. */
    position: z.int().min(1).nullable(),
    /** While `offered`: when the lanes go to the next in line unless claimed. */
    offerExpiresAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type VenueWaitlistEntry = z.infer<typeof VenueWaitlistEntrySchema>;

/** `GET /events/:id/venue-waitlist`. */
export const VenueWaitlistViewSchema = z
  .object({
    /** The event's newest entry, live or not; null when it never joined. */
    entry: VenueWaitlistEntrySchema.nullable(),
    /** May the organizer join now? */
    joinable: z.boolean(),
    /** Why not, when not joinable and not already in line. */
    refusal: VenueWaitlistJoinRefusalSchema.nullable(),
    /** `venue.waitlist_claim_minutes`: how long an offer stands. */
    claimMinutes: z.int().min(1),
  })
  .strict();
export type VenueWaitlistView = z.infer<typeof VenueWaitlistViewSchema>;

/** An entry the line orders. */
export interface VenueWaitlistLineEntry {
  readonly id: string;
  readonly status: VenueWaitlistStatus;
  readonly joinedAt: Date;
}

/**
 * The line: the waiting entries, first come first served — the earlier join
 * first, and the id breaking a tie so two entries at one instant keep one order
 * on every read.
 */
export function venueWaitlistLine<E extends VenueWaitlistLineEntry>(entries: readonly E[]): E[] {
  // `.sort()` on a filtered copy, not `.toSorted()`: the phone has no ES2023 copies.
  const waiting = entries.filter((entry) => entry.status === 'waiting');
  waiting.sort(
    (a, b) =>
      a.joinedAt.getTime() - b.joinedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return waiting;
}

/** An entry in line, with what it needs: its units, how many, and over which interval. */
export interface VenueWaitlistCandidate<U extends VenueUnitCells> {
  readonly id: string;
  /** The interval its cells would be held for: its slot plus the offer's turnaround. */
  readonly cellSlot: { readonly start: Date; readonly end: Date };
  readonly count: number;
  /** The venue's active units of its type. */
  readonly units: readonly U[];
  readonly adjacency?: VenueUnitAdjacency;
}

export interface VenueWaitlistOffer<U extends VenueUnitCells> {
  readonly entryId: string;
  readonly units: U[];
}

/**
 * The offers one pass makes: down the line in order, each entry is offered the
 * units `pickVenueUnits` finds free over its interval against `holds` (the
 * venue's live cell holds) **and** every offer made before it in this pass. An
 * entry that does not fit is passed over and keeps its place. A unit any live
 * hold covers is never offered.
 */
export function venueWaitlistOffers<U extends VenueUnitCells>(
  line: readonly VenueWaitlistCandidate<U>[],
  holds: readonly VenueCellHold[],
): VenueWaitlistOffer<U>[] {
  const taken: VenueCellHold[] = [...holds];
  const offers: VenueWaitlistOffer<U>[] = [];
  for (const candidate of line) {
    if (candidate.count < 1) continue;
    const units = pickVenueUnits(
      candidate.units,
      taken,
      candidate.cellSlot,
      candidate.count,
      undefined,
      { adjacency: candidate.adjacency ?? 'none' },
    );
    if (units === null) continue;
    offers.push({ entryId: candidate.id, units });
    for (const unit of units) taken.push(...venueCellHoldsFor(unit, candidate.cellSlot));
  }
  return offers;
}

/**
 * What became of an offer, from the booking that holds its lanes:
 * - `offered` — still held and inside its window;
 * - `claimed` — no longer a hold but still standing (Send or the venue took it);
 * - `lapsed` — its window closed (`held` past its deadline, or written `expired`);
 * - `left` — given back (cancelled), or the booking is gone.
 */
export function venueWaitlistOfferOutcome(
  booking: { readonly status: VenueBookingStatus; readonly holdExpiresAt: Date | null } | null,
  now: Date,
): 'offered' | 'claimed' | 'lapsed' | 'left' {
  if (booking === null) return 'left';
  switch (booking.status) {
    case 'held':
      return booking.holdExpiresAt !== null && booking.holdExpiresAt.getTime() > now.getTime()
        ? 'offered'
        : 'lapsed';
    case 'expired':
      return 'lapsed';
    case 'requested':
    case 'accepted':
    case 'proposed_time':
      return 'claimed';
    default:
      return 'left';
  }
}
