/**
 * The availability calendar a venue's courts show before an organizer picks a
 * time — TASK-280 (`EVT-25`; PRD §12 q1493).
 *
 * After OpenCourt.ph (a date strip, "N slots open", one-hour starts on a court
 * grid), Bowlero (the booking window on the date field) and GolfNow (a list
 * of start times). One pure rule over what the venue declared and what is held:
 *
 * - **Starts** run every `slotMinutes` from each opening window of the day
 *   (the venue's own `BIZ-4` availability, else its opening hours) while the
 *   start plus the asked duration still fits the window.
 * - **A start is free** when `pickVenueUnits` finds the units needed over the
 *   slot widened by the turnaround — the hold's own rule, so a start offered
 *   here is one a hold can take (the exclusion constraint has the last word).
 * - **A start is unavailable** when it is past, inside the venue's notice or
 *   beyond its booking window.
 * - **A day** is `closed` with no window, `unavailable` when no start can be
 *   booked, `full` when none is free, `limited` when fewer than half its
 *   bookable starts are free, else `open`.
 *
 * It says free or taken only — never who holds a court. TASK-284 (q1498):
 * a court the venue blocked for itself says the block's kind (blocked,
 * coaching, open play, tournament), and each court's price for the slot
 * rides beside it when the offer is priced; the response names the venue's
 * booking window so a month view stops where the venue does.
 */

import { z } from 'zod';

import {
  addCalendarDays,
  CalendarDateSchema,
  openingWindows,
  type BusinessSchedule,
  type CalendarDate,
} from './business-hours.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { VenueBlockKindSchema } from './venue-blocks.js';
import {
  freeVenueUnits,
  pickVenueUnits,
  VenueUnitDetailsSchema,
  venueHoldSlot,
  venueUnitsConflict,
  type VenueCellHold,
  type VenueUnitCells,
} from './venue-units.js';
import type { VenueUnitAdjacency } from './venue-types.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** The most days one read covers; the route also caps it by `venue.calendar_max_days`. */
export const VENUE_CALENDAR_DAYS_MAX = 62;
/** Slots are listed with each day only for a read this short (a day or a week). */
export const VENUE_CALENDAR_SLOT_DAYS_MAX = 7;

export const VENUE_CALENDAR_DAY_STATES = [
  'open',
  'limited',
  'full',
  'closed',
  'unavailable',
] as const;
export const VenueCalendarDayStateSchema = z.enum(VENUE_CALENDAR_DAY_STATES);
export type VenueCalendarDayState = z.infer<typeof VenueCalendarDayStateSchema>;

export const VENUE_CALENDAR_SLOT_STATES = ['free', 'taken', 'unavailable'] as const;
export const VenueCalendarSlotStateSchema = z.enum(VENUE_CALENDAR_SLOT_STATES);
export type VenueCalendarSlotState = z.infer<typeof VenueCalendarSlotStateSchema>;

/** `GET /businesses/:businessId/venue-availability`. */
export const VenueCalendarAvailabilityQuerySchema = z
  .object({
    /** The offer, by id or (TASK-281, from a game's sport) by its type's key. */
    venueTypeId: IdSchema.optional(),
    venueTypeKey: z.string().min(1).max(60).optional(),
    /** The first local date, in the venue's zone. */
    from: CalendarDateSchema,
    days: z.coerce.number().int().min(1).max(VENUE_CALENDAR_DAYS_MAX).default(1),
    durationMin: z.coerce.number().int().min(15).max(1_440).default(60),
    /** Units asked for (courts, lanes); at least what the party needs. */
    units: z.coerce.number().int().min(1).max(50).default(1),
    partySize: z.coerce.number().int().min(1).max(10_000).optional(),
  })
  .strict()
  .refine((query) => (query.venueTypeId === undefined) !== (query.venueTypeKey === undefined), {
    message: 'Name the venue type by its id or its key, not both',
    path: ['venueTypeId'],
  });
export type VenueCalendarAvailabilityQuery = z.infer<typeof VenueCalendarAvailabilityQuerySchema>;

export const VenueCalendarSlotSchema = z
  .object({
    start: IsoDateTimeSchema,
    end: IsoDateTimeSchema,
    state: VenueCalendarSlotStateSchema,
    /** The units free for the whole slot, in the venue's order (empty unless `free` or `taken`). */
    freeUnitIds: z.array(IdSchema),
    /** TASK-284: units the venue's own block takes, and for what. */
    blocks: z.array(z.object({ unitId: IdSchema, kind: VenueBlockKindSchema }).strict()).optional(),
    /** TASK-284: one unit's price for this slot, by unit id, in `currency` (priced offers only). */
    unitPrices: z.record(IdSchema, z.int().min(0)).optional(),
  })
  .strict();
export type VenueCalendarSlot = z.infer<typeof VenueCalendarSlotSchema>;

export const VenueCalendarDaySchema = z
  .object({
    date: CalendarDateSchema,
    state: VenueCalendarDayStateSchema,
    /** Starts that can be booked (not past, inside notice and window), and how many are free. */
    bookableStarts: z.int().min(0),
    freeStarts: z.int().min(0),
    /** Present only when the read covers `VENUE_CALENDAR_SLOT_DAYS_MAX` days or fewer. */
    slots: z.array(VenueCalendarSlotSchema).optional(),
  })
  .strict();
export type VenueCalendarDay = z.infer<typeof VenueCalendarDaySchema>;

export const VenueCalendarAvailabilitySchema = z
  .object({
    venueTypeId: IdSchema,
    /** What one unit is called (court, lane, table, room). */
    unitNoun: z.string(),
    timezone: z.string().min(1),
    slotMinutes: z.int().min(5),
    durationMin: z.int().min(15),
    unitsNeeded: z.int().min(1),
    /** False when the venue states neither availability nor opening hours: every day reads closed. */
    hoursStated: z.boolean(),
    units: z.array(
      z
        .object({
          id: IdSchema,
          label: z.string(),
          /** TASK-285: what the court says about itself, when the venue said. */
          details: VenueUnitDetailsSchema.optional(),
        })
        .strict(),
    ),
    days: z.array(VenueCalendarDaySchema),
    /** TASK-284: the currency `unitPrices` are in; absent for an unpriced offer. */
    currency: z.string().length(3).optional(),
    /** TASK-284: how many days ahead the venue takes bookings (`null`: no limit it states). */
    maxAdvanceDays: z.int().min(1).nullable().optional(),
  })
  .strict();
export type VenueCalendarAvailability = z.infer<typeof VenueCalendarAvailabilitySchema>;

export interface VenueCalendarInput {
  /** The venue's availability (blackouts as closed days), else its opening hours. */
  readonly schedule: BusinessSchedule;
  readonly timezone: string;
  readonly from: CalendarDate;
  readonly days: number;
  readonly slotMinutes: number;
  readonly durationMin: number;
  readonly turnaroundMinutes: number;
  readonly adjacency: VenueUnitAdjacency;
  readonly unitsNeeded: number;
  readonly units: readonly VenueUnitCells[];
  /** Live cell holds overlapping the read, from every booking and hold. */
  readonly holds: readonly VenueCellHold[];
  readonly minNoticeHours: number | null;
  readonly maxAdvanceDays: number | null;
  readonly now: Date;
  readonly withSlots: boolean;
}

/** Each local date's state and, when asked, its starts. Pure and total. */
export function venueCalendarDays(input: VenueCalendarInput): VenueCalendarDay[] {
  const out: VenueCalendarDay[] = [];
  const step = Math.max(5, Math.trunc(input.slotMinutes)) * MS_PER_MINUTE;
  const length = Math.max(1, Math.trunc(input.durationMin)) * MS_PER_MINUTE;
  const needed = Math.max(1, Math.trunc(input.unitsNeeded));
  const active = input.units.filter((unit) => (unit.status ?? 'active') === 'active');
  const noticeMs = (input.minNoticeHours ?? 0) * MS_PER_HOUR;
  const windowMs = input.maxAdvanceDays === null ? null : input.maxAdvanceDays * MS_PER_DAY;

  const dates: CalendarDate[] = [];
  for (let offset = 0; offset < input.days; offset += 1) {
    dates.push(addCalendarDays(input.from, offset));
  }
  for (const date of dates) {
    const windows = openingWindows(input.schedule, input.timezone, date, 1);
    if (windows.length === 0) {
      out.push(day(date, 'closed', 0, 0, input.withSlots ? [] : undefined));
      continue;
    }
    const slots: VenueCalendarSlot[] = [];
    const seen = new Set<number>();
    for (const window of windows) {
      for (
        let start = window.opensAt.getTime();
        start + length <= window.closesAt.getTime();
        start += step
      ) {
        if (seen.has(start)) continue;
        seen.add(start);
        const slot = { start: new Date(start), end: new Date(start + length) };
        const lead = start - input.now.getTime();
        if (lead <= 0 || lead < noticeMs || (windowMs !== null && lead > windowMs)) {
          slots.push(view(slot, 'unavailable', []));
          continue;
        }
        const cellSlot = venueHoldSlot(slot, input.turnaroundMinutes);
        const fits =
          active.length >= needed &&
          pickVenueUnits(active, input.holds, cellSlot, needed, undefined, {
            adjacency: input.adjacency,
          }) !== null;
        const freeUnits = freeVenueUnits(active, input.holds, cellSlot);
        const free = freeUnits.map((unit) => unit.id);
        const blocks = blockedUnits(active, freeUnits, input.holds, cellSlot);
        slots.push(view(slot, fits ? 'free' : 'taken', free, blocks));
      }
    }
    slots.sort((left, right) => Date.parse(left.start) - Date.parse(right.start));
    const bookable = slots.filter((slot) => slot.state !== 'unavailable').length;
    const free = slots.filter((slot) => slot.state === 'free').length;
    const state: VenueCalendarDayState =
      slots.length === 0
        ? 'closed'
        : bookable === 0
          ? 'unavailable'
          : free === 0
            ? 'full'
            : free * 2 < bookable
              ? 'limited'
              : 'open';
    out.push(day(date, state, bookable, free, input.withSlots ? slots : undefined));
  }
  return out;
}

function view(
  slot: { readonly start: Date; readonly end: Date },
  state: VenueCalendarSlotState,
  freeUnitIds: readonly string[],
  blocks: readonly { unitId: string; kind: z.infer<typeof VenueBlockKindSchema> }[] = [],
): VenueCalendarSlot {
  return {
    start: slot.start.toISOString(),
    end: slot.end.toISOString(),
    state,
    freeUnitIds: [...freeUnitIds],
    ...(blocks.length === 0 ? {} : { blocks: [...blocks] }),
  };
}

/**
 * TASK-284: the taken units a venue block takes over `slot`, each with the
 * block's kind — the first block found on its cells; a unit a booking takes
 * is not listed, so the calendar never says more than "taken" about it.
 */
export function blockedUnits(
  units: readonly VenueUnitCells[],
  free: readonly VenueUnitCells[],
  holds: readonly VenueCellHold[],
  slot: { readonly start: Date; readonly end: Date },
): { unitId: string; kind: z.infer<typeof VenueBlockKindSchema> }[] {
  const out: { unitId: string; kind: z.infer<typeof VenueBlockKindSchema> }[] = [];
  const freeIds = new Set(free.map((unit) => unit.id));
  for (const unit of units) {
    if (freeIds.has(unit.id)) continue;
    const block = holds.find(
      (hold) =>
        hold.blockKind !== undefined &&
        hold.start.getTime() < slot.end.getTime() &&
        hold.end.getTime() > slot.start.getTime() &&
        venueUnitsConflict(unit, { id: '', spaceId: hold.spaceId, cells: [hold.cell] }),
    );
    if (block?.blockKind !== undefined) out.push({ unitId: unit.id, kind: block.blockKind });
  }
  return out;
}

function day(
  date: CalendarDate,
  state: VenueCalendarDayState,
  bookableStarts: number,
  freeStarts: number,
  slots: VenueCalendarSlot[] | undefined,
): VenueCalendarDay {
  return {
    date,
    state,
    bookableStarts,
    freeStarts,
    ...(slots === undefined ? {} : { slots }),
  };
}

/**
 * The schedule the calendar reads: the venue's own availability when it
 * declared one (its blackout dates as closed days), else its opening hours.
 */
export function venueCalendarSchedule(
  availability: {
    readonly weekly: BusinessSchedule['weekly'];
    readonly blackoutDates: readonly CalendarDate[];
  } | null,
  hours: BusinessSchedule,
): BusinessSchedule {
  if (availability === null) return hours;
  return {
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
}
