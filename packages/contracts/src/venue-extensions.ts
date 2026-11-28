/**
 * Session extensions — TASK-243o (`RST-6`; PRD §12 q1430, ADR-181 §5).
 *
 * An organizer, or the venue, extends a running or upcoming lane or court
 * booking by a number of minutes — only when the **same** units are free for
 * the extra time, the offer's turnaround included. Nothing is re-picked and no
 * other booking moves: the booking's cell holds are lengthened in place under
 * the venue lock, and the exclusion constraint on `venue_cell_holds` refuses
 * an overlap (`23P01` → `unit_taken`), so there is no pre-check to race.
 *
 * A priced court owes the extra time (TASK-241d): the difference between the
 * facility amount for the new length and for the old one, at the terms fixed
 * on the payment. A payment still due takes it (`added`); one already paid, or
 * with a card step in flight, leaves it recorded on the extension as `owed`
 * (collected at the venue — PRD §12 q1431). An unpriced booking owes nothing
 * (`none`).
 *
 * The predicate here (`venueExtensionClashes`) restates the constraint for the
 * same cells over the extra interval; the service never asks it before the
 * write — it is what tests sweep the constraint against.
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { venueFacilityAmount, type VenueCellHold } from './venue-units.js';

/** The shortest and longest extension one press asks for, in minutes, and its step. */
export const VENUE_EXTENSION_MINUTES_MIN = 5;
export const VENUE_EXTENSION_MINUTES_MAX = 240;
export const VENUE_EXTENSION_MINUTES_STEP = 5;

/** Who pressed it: the event's organizer, or somebody running the venue's book. */
export const VENUE_EXTENSION_PARTIES = ['organizer', 'venue'] as const;
export const VenueExtensionPartySchema = z.enum(VENUE_EXTENSION_PARTIES);
export type VenueExtensionParty = z.infer<typeof VenueExtensionPartySchema>;

/**
 * What the extension did to the court payment: `added` to a payment still due,
 * `owed` beside a payment already paid (or being paid), `none` when nothing is
 * priced.
 */
export const VENUE_EXTENSION_PAYMENTS = ['added', 'owed', 'none'] as const;
export const VenueExtensionPaymentSchema = z.enum(VENUE_EXTENSION_PAYMENTS);
export type VenueExtensionPayment = z.infer<typeof VenueExtensionPaymentSchema>;

/**
 * Why an extension was refused:
 * - `off` — `venue_session_extensions` is off;
 * - `not_extendable` — not an accepted booking of an event, or one holding
 *   tee-time places rather than units;
 * - `ended` — its slot is over;
 * - `no_units` — it holds no lanes or courts (a room booked by capacity);
 * - `unit_taken` — another booking holds one of its cells inside the extra
 *   time plus turnaround;
 * - `extra_unavailable` — an extra it took (shoes, a cart) is not free for the
 *   extra time.
 */
export const VENUE_EXTENSION_REFUSALS = [
  'off',
  'not_extendable',
  'ended',
  'no_units',
  'unit_taken',
  'extra_unavailable',
] as const;
export const VenueExtensionRefusalSchema = z.enum(VENUE_EXTENSION_REFUSALS);
export type VenueExtensionRefusal = z.infer<typeof VenueExtensionRefusalSchema>;

/** `POST …/extend` — how many more minutes. */
export const VenueBookingExtendWriteSchema = z
  .object({
    minutes: z
      .int()
      .min(VENUE_EXTENSION_MINUTES_MIN)
      .max(VENUE_EXTENSION_MINUTES_MAX)
      .multipleOf(VENUE_EXTENSION_MINUTES_STEP),
  })
  .strict();
export type VenueBookingExtendWrite = z.infer<typeof VenueBookingExtendWriteSchema>;

/** One extension, as both sides read it. */
export const VenueBookingExtensionSchema = z
  .object({
    id: IdSchema,
    bookingId: IdSchema,
    minutes: z.int().min(1).max(VENUE_EXTENSION_MINUTES_MAX),
    previousEnd: IsoDateTimeSchema,
    newEnd: IsoDateTimeSchema,
    by: VenueExtensionPartySchema,
    payment: VenueExtensionPaymentSchema,
    /** What the extra time costs, in `currency`'s minor units; `null` when `payment` is `none`. */
    amountMinor: z.int().min(0).nullable(),
    currency: CurrencyCodeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type VenueBookingExtension = z.infer<typeof VenueBookingExtensionSchema>;

/** A booking's extensions, oldest first. */
export const VenueBookingExtensionListSchema = z.array(VenueBookingExtensionSchema);

/** The extended interval: the same start, the end `minutes` later. */
export function venueExtendedSlot(
  slot: { readonly start: Date; readonly end: Date },
  minutes: number,
): { readonly start: Date; readonly end: Date } {
  return { start: slot.start, end: new Date(slot.end.getTime() + Math.trunc(minutes) * 60_000) };
}

/**
 * Would lengthening holds on `own` cells from `cellEnd` (the slot's end plus
 * the turnaround) by `minutes` overlap a hold of another booking on one of
 * those cells? Half-open, as the constraint is: a hold starting exactly at the
 * new end does not clash. `foreign` must not contain the booking's own holds.
 */
export function venueExtensionClashes(
  own: readonly { readonly spaceId: string; readonly cell: number }[],
  foreign: readonly VenueCellHold[],
  cellEnd: Date,
  minutes: number,
): boolean {
  const from = cellEnd.getTime();
  const to = from + Math.trunc(minutes) * 60_000;
  if (to <= from) return false;
  return foreign.some(
    (hold) =>
      own.some((cell) => cell.spaceId === hold.spaceId && cell.cell === hold.cell) &&
      hold.start.getTime() < to &&
      hold.end.getTime() > from,
  );
}

/**
 * What the extra time costs at a payment's fixed terms: the facility amount for
 * the new length less the amount for the old one, so a booking extended twice
 * owes exactly what one booking of the final length would (rounding included).
 */
export function venueExtensionAmount(input: {
  readonly unitPriceMinor: number;
  readonly units: number;
  readonly fromMinutes: number;
  readonly toMinutes: number;
}): number {
  const before = venueFacilityAmount({
    unitPriceMinor: input.unitPriceMinor,
    units: input.units,
    durationMin: input.fromMinutes,
  });
  const after = venueFacilityAmount({
    unitPriceMinor: input.unitPriceMinor,
    units: input.units,
    durationMin: input.toMinutes,
  });
  return Math.max(0, after - before);
}
