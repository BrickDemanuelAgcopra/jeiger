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

/** The P44 prompt's five, verbatim. */
export const VENUE_BOOKING_STATUSES = [
  'requested',
  'accepted',
  'declined',
  'proposed_time',
  'cancelled',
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
 * - `declined` and `cancelled` are terminal. A new request is a new row.
 */
export const VENUE_BOOKING_TRANSITIONS: Readonly<
  Record<VenueBookingStatus, readonly VenueBookingStatus[]>
> = {
  requested: ['accepted', 'declined', 'proposed_time', 'cancelled'],
  proposed_time: ['accepted', 'declined', 'cancelled'],
  accepted: ['cancelled'],
  declined: [],
  cancelled: [],
};

export function canTransitionVenueBooking(
  from: VenueBookingStatus,
  to: VenueBookingStatus,
): boolean {
  return VENUE_BOOKING_TRANSITIONS[from].includes(to);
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
} as const;
export type BusinessThreadSubjectType =
  (typeof BUSINESS_THREAD_SUBJECT_TYPES)[keyof typeof BUSINESS_THREAD_SUBJECT_TYPES];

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
