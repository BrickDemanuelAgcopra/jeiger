/**
 * Venue bookings — `EVT-4`, `RST-4`, `INB-1` routing (PDD §8.5, feature map §11, §22, §24).
 *
 * > "`event.confirmed` (or `event.sent` if config `venue.request_on_send=true`) →
 * > `venue_bookings` row → routed into the business inbox as a "Venue request"
 * > thread with Accept / Decline / Propose time actions. Acceptance blocks
 * > capacity for the slot" — PDD §8.5
 *
 * This file is the vocabulary the API, the business dashboard (P54) and the
 * consumer event page agree on: the five statuses the P44 prompt names, which
 * of them may follow which, the three business decisions, and the pure
 * availability evaluation the venue search hints with. ADR-052 records why each
 * is shaped the way it is.
 */

import { z } from 'zod';

import {
  addCalendarDays,
  localDateOf,
  openingWindows,
  type BusinessSchedule,
} from './business-hours.js';
import type { VenueAvailability } from './business.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The machine
 * ---------------------------------------------------------------------------
 */

/**
 * The P44 prompt's five, verbatim, and TASK-241c's two (`EVT-22`, ADR-180 §3):
 * `held` is an instant booking's short hold on its courts, waiting for Send (or
 * the facility payment), and `expired` is a hold that lapsed before it.
 */
export const VENUE_BOOKING_STATUSES = [
  'requested',
  'accepted',
  'declined',
  'proposed_time',
  'cancelled',
  'held',
  'expired',
] as const;
export const VenueBookingStatusSchema = z.enum(VENUE_BOOKING_STATUSES);
export type VenueBookingStatus = z.infer<typeof VenueBookingStatusSchema>;

/**
 * The statuses in which a booking still stands for its event.
 *
 * At most one booking per event is in one of these — the migration's partial
 * unique index — which is what makes a redelivered `event.confirmed` create one
 * row rather than two.
 */
export const ACTIVE_VENUE_BOOKING_STATUSES = [
  'requested',
  'accepted',
  'proposed_time',
  'held',
] as const satisfies readonly VenueBookingStatus[];

export function isActiveVenueBooking(status: VenueBookingStatus): boolean {
  return (ACTIVE_VENUE_BOOKING_STATUSES as readonly VenueBookingStatus[]).includes(status);
}

/**
 * Which status may follow which.
 *
 * - A **request** is answered with any of the three decisions, or withdrawn.
 * - A **proposed time** may still be accepted or declined by the business —
 *   proposing is an opening offer, not a commitment — or withdrawn when the
 *   event is cancelled or moves.
 * - An **acceptance** can only be cancelled: a venue that can no longer host
 *   the event cancels, which releases the capacity, rather than "declining"
 *   something it already agreed to.
 * - A **hold** (TASK-241c) is confirmed by the platform — at Send, or when its
 *   facility payment settles — lapses to `expired`, or is withdrawn. The venue
 *   never answers one: it agreed in advance by offering instant booking.
 * - `declined`, `cancelled` and `expired` are terminal. A new request is a new row.
 */
export const VENUE_BOOKING_TRANSITIONS: Readonly<
  Record<VenueBookingStatus, readonly VenueBookingStatus[]>
> = {
  requested: ['accepted', 'declined', 'proposed_time', 'cancelled'],
  proposed_time: ['accepted', 'declined', 'cancelled'],
  accepted: ['cancelled'],
  declined: [],
  cancelled: [],
  held: ['accepted', 'expired', 'cancelled'],
  expired: [],
};

/**
 * The status a booking reads as at `now`: a hold past its deadline is
 * `expired` whether or not anything has written that yet — a hold expires by
 * being read (TASK-081a's rule), and the write follows on the next touch.
 */
export function venueBookingStatusAt(
  booking: { readonly status: VenueBookingStatus; readonly holdExpiresAt: Date | null },
  now: Date,
): VenueBookingStatus {
  if (
    booking.status === 'held' &&
    booking.holdExpiresAt !== null &&
    booking.holdExpiresAt.getTime() <= now.getTime()
  ) {
    return 'expired';
  }
  return booking.status;
}

export function canTransitionVenueBooking(
  from: VenueBookingStatus,
  to: VenueBookingStatus,
): boolean {
  return VENUE_BOOKING_TRANSITIONS[from].includes(to);
}

/**
 * Whether a booking is still waiting on the **venue's** answer: the dashboard's
 * "Needs an answer" queue. Read off the machine — the venue can still decline
 * it — so a `requested` or `proposed_time` row is in it, while an accepted one
 * (it can only be cancelled) and a hold (the platform confirms it, the venue
 * never answers) are not. The prod walk of 2026-11-23 found an accepted booking
 * counted there, because the queue was `isActiveVenueBooking`.
 */
export function venueBookingAwaitsVenue(status: VenueBookingStatus): boolean {
  return canTransitionVenueBooking(status, 'declined');
}

/** PDD §8.5's three inbox actions. */
export const VENUE_BOOKING_DECISIONS = ['accept', 'decline', 'propose_time'] as const;
export const VenueBookingDecisionSchema = z.enum(VENUE_BOOKING_DECISIONS);
export type VenueBookingDecision = z.infer<typeof VenueBookingDecisionSchema>;

/** The status each decision lands on. */
export const VENUE_BOOKING_DECISION_STATUS: Readonly<
  Record<VenueBookingDecision, VenueBookingStatus>
> = {
  accept: 'accepted',
  decline: 'declined',
  propose_time: 'proposed_time',
};

/**
 * What a business thread is *about* (`conversations.subject_type`).
 *
 * The dashboard reads it to render Accept / Decline / Propose time on a venue
 * request and nothing on a theme-product notice, without a second lookup.
 * Both are at most 32 characters, `ConversationSchema.subjectType`'s bound.
 */
export const BUSINESS_THREAD_SUBJECT_TYPES = {
  venueBooking: 'venue_booking',
  themeNotice: 'theme_notice',
  /** P80 · `SVC-1`: a Request-a-Quote lead — the project, the quote, the conversation. */
  serviceLead: 'service_lead',
  /**
   * TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1417): a tournament's request to keep
   * a round on the venue's tee sheet or lanes — its own subject, because the
   * venue-booking panel reads an event's booking wire.
   */
  tournamentHold: 'tournament_hold',
} as const;
export type BusinessThreadSubjectType =
  (typeof BUSINESS_THREAD_SUBJECT_TYPES)[keyof typeof BUSINESS_THREAD_SUBJECT_TYPES];

/**
 * "A thread about nothing in particular" — a customer's own message.
 *
 * `conversations.subject_type` is null for one, and null is not a value a query
 * string can carry, so the inbox filter names it. One literal, shared by the
 * dashboard's filter control, the DTO and the SQL, rather than three spellings
 * of the same idea.
 */
export const NO_THREAD_SUBJECT = 'none';

/** What `GET /businesses/:id/inbox?subjectType=` accepts. */
export const INBOX_SUBJECT_FILTERS = [
  BUSINESS_THREAD_SUBJECT_TYPES.venueBooking,
  BUSINESS_THREAD_SUBJECT_TYPES.themeNotice,
  NO_THREAD_SUBJECT,
] as const;
export const InboxSubjectFilterSchema = z.enum(INBOX_SUBJECT_FILTERS);
export type InboxSubjectFilter = z.infer<typeof InboxSubjectFilterSchema>;

/*
 * ---------------------------------------------------------------------------
 * Shapes
 * ---------------------------------------------------------------------------
 */

/** A half-open `[start, end)` interval. */
export const BookingSlotSchema = z
  .object({ start: IsoDateTimeSchema, end: IsoDateTimeSchema })
  .strict()
  .refine((slot) => Date.parse(slot.end) > Date.parse(slot.start), {
    message: 'A slot must end after it starts',
    path: ['end'],
  });
export type BookingSlot = z.infer<typeof BookingSlotSchema>;

/**
 * One themed product the venue is asked to prepare (`RST-4`, "pre-order themed
 * products").
 *
 * Price and currency are copied from the product when the request is made, so
 * the business sees what the organizer saw even if the catalogue changes later.
 */
export const VenuePreorderItemSchema = z
  .object({
    productId: IdSchema,
    name: z.string().min(1).max(200),
    quantity: z.int().min(1).max(10_000),
    unitPriceMinor: MinorUnitsSchema.min(0).nullable(),
    currency: CurrencyCodeSchema.nullable(),
  })
  .strict();
export type VenuePreorderItem = z.infer<typeof VenuePreorderItemSchema>;

export const VenueBookingSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    /**
     * The event's title as the venue is shown it, or null when the event has
     * none (or has since been erased).
     *
     * Resolved through `EVENT_BOOKINGS` at read time rather than stored: unlike
     * the pre-order — which is copied at request time so the business sees the
     * prices the organizer saw — a title that has been corrected should read as
     * corrected. A bookings calendar of unnamed rows is not a calendar.
     */
    eventTitle: z.string().max(200).nullable(),
    businessId: IdSchema,
    slotStart: IsoDateTimeSchema,
    slotEnd: IsoDateTimeSchema,
    partySize: z.int().min(1),
    status: VenueBookingStatusSchema,
    proposedSlot: BookingSlotSchema.nullable(),
    capacityBlocked: z.boolean(),
    preorder: z.array(VenuePreorderItemSchema),
    notes: z.string().nullable(),
    conversationId: IdSchema.nullable(),
    /** TASK-241c: a hold's deadline; null for anything that is not a hold. */
    holdExpiresAt: IsoDateTimeSchema.nullable().optional(),
    /** TASK-241c: confirmed by instant booking rather than by the venue. */
    instant: z.boolean().optional(),
    /** The courts/tables/rooms it holds (TASK-241a); absent or empty before units existed. */
    unitIds: z.array(IdSchema).optional(),
    decidedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type VenueBooking = z.infer<typeof VenueBookingSchema>;

/** `POST …/accept` and `POST …/decline`. The note reaches the organizer. */
export const VenueBookingNoteSchema = z
  .object({ notes: z.string().trim().min(1).max(1_000).optional() })
  .strict();
export type VenueBookingNote = z.infer<typeof VenueBookingNoteSchema>;

/**
 * `POST …/accept` (TASK-241a): the note, and optionally which units the venue
 * gives the booking. Without `unitIds` the first free ones are assigned.
 */
export const VenueBookingAcceptSchema = z
  .object({
    notes: z.string().trim().min(1).max(1_000).optional(),
    unitIds: z.array(IdSchema).min(1).max(50).optional(),
  })
  .strict();
export type VenueBookingAccept = z.infer<typeof VenueBookingAcceptSchema>;

/** `POST …/propose-time`. */
export const VenueBookingProposeTimeSchema = z
  .object({
    slot: BookingSlotSchema,
    notes: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict();
export type VenueBookingProposeTime = z.infer<typeof VenueBookingProposeTimeSchema>;

/** `GET /businesses/:businessId/venue-bookings` — the list and the bookings calendar. */
export const VenueBookingListQuerySchema = z
  .object({
    status: VenueBookingStatusSchema.optional(),
    /** Bookings whose slot ends after this instant. */
    from: IsoDateTimeSchema.optional(),
    /** Bookings whose slot starts before this instant. */
    to: IsoDateTimeSchema.optional(),
    limit: z.int().min(1).max(100).optional(),
    offset: z.int().min(0).optional(),
  })
  .strict();
export type VenueBookingListQuery = z.infer<typeof VenueBookingListQuerySchema>;

/*
 * ---------------------------------------------------------------------------
 * Occupancy — the capacity view, as arithmetic rather than a route
 * ---------------------------------------------------------------------------
 *
 * The venue's bookings calendar (P54) has to answer "how full is this slot
 * already, and does this party fit?" for every request on the screen. It is
 * the same question `VenueBookingService.decide` asks under a lock before it
 * accepts — but asked of what is on screen, so it is a *view*, not a decision:
 * the refusal is still the API's, taken under `pg_advisory_xact_lock` against
 * the database rather than against a page somebody loaded a minute ago.
 *
 * It is computed here rather than fetched because the list route's window is
 * already overlap-shaped (`from` = slot ends after, `to` = slot starts before),
 * so every accepted booking overlapping a slot in view is already in the page.
 * A per-booking capacity route would be one request per row for figures the
 * caller is holding.
 */

/** Half-open `[start, end)`: back-to-back slots do not overlap. */
export function slotsOverlap(
  a: { readonly start: Date; readonly end: Date },
  b: { readonly start: Date; readonly end: Date },
): boolean {
  return a.start.getTime() < b.end.getTime() && a.end.getTime() > b.start.getTime();
}

/** The part of a booking this arithmetic needs — so a caller may pass the wire shape or the row. */
export interface OccupyingBooking {
  readonly id: string;
  readonly status: VenueBookingStatus;
  readonly partySize: number;
  readonly slotStart: string | Date;
  readonly slotEnd: string | Date;
}

function slotOf(booking: OccupyingBooking): { start: Date; end: Date } {
  return {
    start: booking.slotStart instanceof Date ? booking.slotStart : new Date(booking.slotStart),
    end: booking.slotEnd instanceof Date ? booking.slotEnd : new Date(booking.slotEnd),
  };
}

/**
 * Places held by **accepted** bookings overlapping `slot`, excluding one id.
 *
 * Only `accepted` counts, because `capacity_blocked = (status = 'accepted')` is
 * a database CHECK: a requested booking holds nothing until somebody agrees to
 * it. `exceptId` leaves a booking out of its own count — the figure a decision
 * needs is what *other* bookings hold.
 */
export function placesHeldFor(
  bookings: readonly OccupyingBooking[],
  slot: { readonly start: Date; readonly end: Date },
  options: { readonly exceptId?: string } = {},
): number {
  let held = 0;
  for (const booking of bookings) {
    if (booking.status !== 'accepted') continue;
    if (options.exceptId !== undefined && booking.id === options.exceptId) continue;
    if (!slotsOverlap(slotOf(booking), slot)) continue;
    held += booking.partySize;
  }
  return held;
}

/**
 * The capacity view for one booking.
 *
 * `remaining` and `fits` are null when the venue has stated no capacity — an
 * unknown is not a zero, and a screen that rendered "0 places left" for a venue
 * that simply never filled the field would be lying about the one number this
 * panel exists for.
 */
export interface VenueOccupancy {
  readonly capacity: number | null;
  readonly held: number;
  readonly partySize: number;
  readonly remaining: number | null;
  readonly fits: boolean | null;
}

export function occupancyOf(
  bookings: readonly OccupyingBooking[],
  booking: OccupyingBooking,
  capacity: number | null,
): VenueOccupancy {
  const held = placesHeldFor(bookings, slotOf(booking), { exceptId: booking.id });
  if (capacity === null) {
    return { capacity: null, held, partySize: booking.partySize, remaining: null, fits: null };
  }
  const remaining = Math.max(0, capacity - held);
  return {
    capacity,
    held,
    partySize: booking.partySize,
    remaining,
    fits: held + booking.partySize <= capacity,
  };
}

/*
 * ---------------------------------------------------------------------------
 * Routing — how a request reaches a business inbox, read-only
 * ---------------------------------------------------------------------------
 *
 * Feature map §24 puts "Routing rules" in the Super Admin column, and no PRD or
 * PDD row gives a business editable ones. So what the dashboard is given is an
 * *explanation* of the routing in force — the trigger `venue.request_on_send`
 * resolves to for this business, which subject types land in the inbox, which
 * permission sees a thread and which one may answer it, and how many people at
 * this business hold each. PRD §12 q317 carries whether it should ever be
 * editable here.
 */

export const VENUE_REQUEST_TRIGGERS = ['sent', 'confirmed'] as const;
export const VenueRequestTriggerSchema = z.enum(VENUE_REQUEST_TRIGGERS);
export type VenueRequestTrigger = z.infer<typeof VenueRequestTriggerSchema>;

export const InboxRoutingSubjectSchema = z
  .object({
    subjectType: z.enum([
      BUSINESS_THREAD_SUBJECT_TYPES.venueBooking,
      BUSINESS_THREAD_SUBJECT_TYPES.themeNotice,
    ]),
    /** False for a notice: there is nothing to accept (PRD §12 q230). */
    decidable: z.boolean(),
  })
  .strict();
export type InboxRoutingSubject = z.infer<typeof InboxRoutingSubjectSchema>;

/** `GET /businesses/:businessId/venue-bookings/routing`. */
export const VenueRoutingSchema = z
  .object({
    requestTrigger: VenueRequestTriggerSchema,
    subjects: z.array(InboxRoutingSubjectSchema),
    /** Who sees the thread. */
    threadPermission: z.string().min(1).max(100),
    /** Who may accept, decline or propose a time. */
    decisionPermission: z.string().min(1).max(100),
    threadHolders: z.int().min(0),
    decisionHolders: z.int().min(0),
    venueCapable: z.boolean(),
    capacity: z.int().min(1).nullable(),
  })
  .strict();
export type VenueRouting = z.infer<typeof VenueRoutingSchema>;

/*
 * ---------------------------------------------------------------------------
 * Availability — a hint, never a refusal
 * ---------------------------------------------------------------------------
 */

/**
 * What a venue's declared availability says about one slot.
 *
 * A **hint**. `BIZ-4`'s availability is what a venue says it usually takes, and
 * the business still decides each request (`EVT-4`: "business receives booking
 * request and confirms availability"). The only hard rule is capacity, and it
 * is enforced when a booking is *accepted*, not here.
 *
 * - `unstated` — the venue declared no availability, so there is nothing to
 *   compare with; the slot is not known to be bad.
 * - `over_capacity` — the party does not fit beside what is already accepted.
 */
export const VENUE_AVAILABILITY_STATUSES = [
  'available',
  'unstated',
  'past',
  'too_far_ahead',
  'insufficient_notice',
  'blackout',
  'outside_availability',
  'over_capacity',
] as const;
export const VenueAvailabilityStatusSchema = z.enum(VENUE_AVAILABILITY_STATUSES);
export type VenueAvailabilityStatus = z.infer<typeof VenueAvailabilityStatusSchema>;

export const VenueAvailabilityHintSchema = z
  .object({
    status: VenueAvailabilityStatusSchema,
    /** Places left for the slot beside accepted bookings. Null when not known. */
    remainingCapacity: z.int().nullable(),
  })
  .strict();
export type VenueAvailabilityHint = z.infer<typeof VenueAvailabilityHintSchema>;

export interface VenueAvailabilityInput {
  readonly availability: VenueAvailability | null;
  /** The venue's IANA zone. Null means the weekly windows cannot be read. */
  readonly timezone: string | null;
  readonly capacity: number | null;
  /** Places already accepted for an overlapping slot. Null when not known. */
  readonly blockedPlaces: number | null;
  readonly slotStart: Date;
  readonly slotEnd: Date;
  readonly partySize: number | null;
  readonly now: Date;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Evaluate one slot against one venue. Pure and total.
 *
 * The order is the order a person would give the reasons in: a slot in the past
 * is past before it is anything else, and one a year away is too far ahead
 * before it is outside Friday's hours. Capacity comes after the calendar, so
 * "closed that day" is never reported as "full".
 */
export function evaluateVenueAvailability(input: VenueAvailabilityInput): VenueAvailabilityHint {
  const remainingCapacity =
    input.capacity === null || input.blockedPlaces === null
      ? null
      : Math.max(0, input.capacity - input.blockedPlaces);
  const hint = (status: VenueAvailabilityStatus): VenueAvailabilityHint => ({
    status,
    remainingCapacity,
  });

  const lead = input.slotStart.getTime() - input.now.getTime();
  if (lead < 0) return hint('past');

  const { availability, timezone } = input;
  if (availability !== null) {
    const maxAdvanceDays = availability.maxAdvanceDays ?? null;
    if (maxAdvanceDays !== null && lead > maxAdvanceDays * DAY_MS) return hint('too_far_ahead');

    const minNoticeHours = availability.minNoticeHours ?? null;
    if (minNoticeHours !== null && lead < minNoticeHours * HOUR_MS) {
      return hint('insufficient_notice');
    }

    if (timezone !== null) {
      if (availability.blackoutDates.includes(localDateOf(timezone, input.slotStart))) {
        return hint('blackout');
      }
      if (!fitsDeclaredWindow(availability, timezone, input.slotStart, input.slotEnd)) {
        return hint('outside_availability');
      }
    }
  }

  if (input.partySize !== null && input.capacity !== null) {
    if (input.partySize > (remainingCapacity ?? input.capacity)) return hint('over_capacity');
  }

  return availability === null || timezone === null ? hint('unstated') : hint('available');
}

/**
 * Does one declared window contain the whole slot?
 *
 * Read through the hours engine rather than restated: the weekly windows are an
 * opening schedule, and blackout dates become closed special days. Windows are
 * expanded from the day before the slot's local date, because an overnight
 * window belongs to the evening it opened — `openingWindows`' own rule.
 */
function fitsDeclaredWindow(
  availability: VenueAvailability,
  timezone: string,
  slotStart: Date,
  slotEnd: Date,
): boolean {
  const schedule: BusinessSchedule = {
    weekly: availability.weekly,
    special: availability.blackoutDates.map((date) => ({
      date,
      closed: true,
      intervals: [],
      label: null,
    })),
    holidays: [],
    closures: [],
  };
  const from = addCalendarDays(localDateOf(timezone, slotStart), -1);
  return openingWindows(schedule, timezone, from, 3).some(
    (window) =>
      window.opensAt.getTime() <= slotStart.getTime() &&
      window.closesAt.getTime() >= slotEnd.getTime(),
  );
}
