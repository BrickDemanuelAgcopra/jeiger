/**
 * Courts, shared spaces and per-court calendars — TASK-241a/b (`RST-5`; PRD §12
 * q1348, ADR-180 §1–2).
 *
 * A venue's offer (`business_venue_types.units`, TASK-240) said "four pickleball
 * courts" as a number. A booking could not say *which* four, and a gym that is a
 * basketball court **or** two half courts **or** four pickleball courts could
 * not say that booking one takes the others away.
 *
 * Every linked-resource booking product (ClubSpark's linked resources,
 * Playtomic's shared courts, Skedda's space sharing, Spacebring's overlapping
 * resources) models the same thing: each configuration is its own bookable
 * resource, linked to what it physically overlaps. Here the overlap is data:
 *
 * - a **space** is a floor made of `cells` (one gym = 4 cells);
 * - a **unit** (a court, a table, a room) belongs to one venue type and covers a
 *   set of a space's cells (full court = {1,2,3,4}, half A = {1,2}, pickleball
 *   1 = {1});
 * - two bookings **conflict** when they share a cell of a space and their
 *   half-open slots overlap.
 *
 * A venue that lays nothing out gets one single-cell space per unit, so units
 * never conflict with each other — the old meaning of "four courts".
 *
 * The database refuses a conflict (an exclusion constraint per cell); the
 * functions here answer the calendar and choose free units, and they are the
 * same predicate, so what the calendar offers is what an acceptance takes.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { VenueBookingStatusSchema } from './venue-booking.js';
import type { VenueDetailValue, VenueFieldDef } from './venue-types.js';

/** A unit is retired, never deleted: bookings that held it still name it. */
export const VENUE_UNIT_STATUSES = ['active', 'retired'] as const;
export const VenueUnitStatusSchema = z.enum(VENUE_UNIT_STATUSES);
export type VenueUnitStatus = z.infer<typeof VenueUnitStatusSchema>;

/** The most cells one space is cut into: 8 × 8 is more than any hall is used as. */
export const VENUE_SPACE_CELLS_MAX = 64;
/**
 * A cell's key in `venue_cell_holds` is `cellBase * VENUE_CELL_KEY_STRIDE +
 * cell`, where `cellBase` is unique per space: one number per (space, cell).
 */
export const VENUE_CELL_KEY_STRIDE = VENUE_SPACE_CELLS_MAX;

/** The most spaces and units one layout holds. */
export const VENUE_LAYOUT_SPACES_MAX = 100;
export const VENUE_LAYOUT_UNITS_MAX = 300;

export const VenueSpaceSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    cells: z.int().min(1).max(VENUE_SPACE_CELLS_MAX),
    position: z.int(),
  })
  .strict();
export type VenueSpace = z.infer<typeof VenueSpaceSchema>;

export const VenueUnitSchema = z
  .object({
    id: IdSchema,
    venueTypeId: IdSchema,
    spaceId: IdSchema,
    label: z.string(),
    /** 1-based cells of the space this unit covers, ascending. */
    cells: z.array(z.int().min(1).max(VENUE_SPACE_CELLS_MAX)).min(1),
    status: VenueUnitStatusSchema,
    position: z.int(),
  })
  .strict();
export type VenueUnit = z.infer<typeof VenueUnitSchema>;

/** `GET /businesses/:businessId/venue-spaces`. */
export const VenueLayoutSchema = z
  .object({
    spaces: z.array(VenueSpaceSchema),
    /** Active units first, each group in position order; retired ones are kept for history. */
    units: z.array(VenueUnitSchema),
  })
  .strict();
export type VenueLayout = z.infer<typeof VenueLayoutSchema>;

const LabelSchema = z.string().trim().min(1).max(60);

/**
 * `PUT /businesses/:businessId/venue-spaces` (TASK-241b): the whole layout.
 *
 * A space or unit with an `id` keeps it (bookings name units by id); one
 * without is new. A unit names its space by the space's `ref`, so a new space
 * and the units on it are written in one body. A unit left out is retired, and
 * each offered type's unit count becomes the number of its active units.
 */
export const VenueLayoutWriteSchema = z
  .object({
    spaces: z
      .array(
        z
          .object({
            id: IdSchema.nullable(),
            ref: z.string().min(1).max(40),
            name: LabelSchema,
            cells: z.int().min(1).max(VENUE_SPACE_CELLS_MAX),
          })
          .strict(),
      )
      .max(VENUE_LAYOUT_SPACES_MAX),
    units: z
      .array(
        z
          .object({
            id: IdSchema.nullable(),
            venueTypeId: IdSchema,
            spaceRef: z.string().min(1).max(40),
            label: LabelSchema,
            cells: z
              .array(z.int().min(1).max(VENUE_SPACE_CELLS_MAX))
              .min(1)
              .max(VENUE_SPACE_CELLS_MAX),
          })
          .strict(),
      )
      .max(VENUE_LAYOUT_UNITS_MAX),
  })
  .strict()
  .superRefine((body, ctx) => {
    for (const problem of venueLayoutProblems(body)) {
      ctx.addIssue({ code: 'custom', path: problem.path, message: problem.message });
    }
  });
export type VenueLayoutWrite = z.infer<typeof VenueLayoutWriteSchema>;

export interface VenueLayoutProblem {
  readonly path: (string | number)[];
  readonly message: string;
}

/**
 * Every structural problem with a layout, each naming where it is: a repeated
 * ref or id, a unit on a space the body does not have, a cell outside its
 * space, a cell repeated within one unit.
 */
export function venueLayoutProblems(body: {
  readonly spaces: readonly { id: string | null; ref: string; cells: number }[];
  readonly units: readonly { id: string | null; spaceRef: string; cells: readonly number[] }[];
}): VenueLayoutProblem[] {
  const problems: VenueLayoutProblem[] = [];
  const cellsByRef = new Map<string, number>();
  const ids = new Set<string>();
  body.spaces.forEach((space, index) => {
    if (cellsByRef.has(space.ref)) {
      problems.push({ path: ['spaces', index, 'ref'], message: 'A space is listed twice.' });
    }
    cellsByRef.set(space.ref, space.cells);
    if (space.id !== null) {
      if (ids.has(space.id)) {
        problems.push({ path: ['spaces', index, 'id'], message: 'A space is listed twice.' });
      }
      ids.add(space.id);
    }
  });
  body.units.forEach((unit, index) => {
    if (unit.id !== null) {
      if (ids.has(unit.id)) {
        problems.push({ path: ['units', index, 'id'], message: 'A unit is listed twice.' });
      }
      ids.add(unit.id);
    }
    const cells = cellsByRef.get(unit.spaceRef);
    if (cells === undefined) {
      problems.push({
        path: ['units', index, 'spaceRef'],
        message: 'No such space in this layout.',
      });
      return;
    }
    if (new Set(unit.cells).size !== unit.cells.length) {
      problems.push({ path: ['units', index, 'cells'], message: 'A cell is repeated.' });
    }
    if (unit.cells.some((cell) => cell > cells)) {
      problems.push({
        path: ['units', index, 'cells'],
        message: `This space has ${cells} cell${cells === 1 ? '' : 's'}.`,
      });
    }
  });
  return problems;
}

/* ------------------------------------------------------------ the arithmetic */

/** A cell of a space taken for a half-open interval. */
export interface VenueCellHold {
  readonly spaceId: string;
  readonly cell: number;
  readonly start: Date;
  readonly end: Date;
}

/** The part of a unit the arithmetic needs. */
export interface VenueUnitCells {
  readonly id: string;
  readonly spaceId: string;
  readonly cells: readonly number[];
  readonly status?: VenueUnitStatus;
}

/** Do two units share a cell? (A unit always conflicts with itself.) */
export function venueUnitsConflict(a: VenueUnitCells, b: VenueUnitCells): boolean {
  return a.spaceId === b.spaceId && a.cells.some((cell) => b.cells.includes(cell));
}

/** The cell holds a unit's booking for `[start, end)` writes. */
export function venueCellHoldsFor(
  unit: VenueUnitCells,
  slot: { readonly start: Date; readonly end: Date },
): VenueCellHold[] {
  return [...new Set(unit.cells)].map((cell) => ({
    spaceId: unit.spaceId,
    cell,
    start: slot.start,
    end: slot.end,
  }));
}

/**
 * The active units among `units` that no hold overlapping `slot` touches, in
 * the order given. This is the predicate the exclusion constraint enforces —
 * same space, same cell, overlapping half-open slots — so a unit offered here
 * is one an acceptance can take.
 */
export function freeVenueUnits<U extends VenueUnitCells>(
  units: readonly U[],
  holds: readonly VenueCellHold[],
  slot: { readonly start: Date; readonly end: Date },
): U[] {
  const taken = new Set<string>();
  for (const hold of holds) {
    if (hold.start.getTime() < slot.end.getTime() && hold.end.getTime() > slot.start.getTime()) {
      taken.add(`${hold.spaceId}:${hold.cell}`);
    }
  }
  return units.filter(
    (unit) =>
      (unit.status ?? 'active') === 'active' &&
      !unit.cells.some((cell) => taken.has(`${unit.spaceId}:${cell}`)),
  );
}

/**
 * Choose `count` units for one booking: the `preferred` ones when given (each
 * must be free and they must not overlap each other), otherwise the first free
 * units — smallest footprint first, then in order — that do not overlap one
 * already chosen, so a full court is not taken where two half courts were
 * asked for. `null` when it cannot.
 */
export function pickVenueUnits<U extends VenueUnitCells>(
  units: readonly U[],
  holds: readonly VenueCellHold[],
  slot: { readonly start: Date; readonly end: Date },
  count: number,
  preferred?: readonly string[],
): U[] | null {
  const free = freeVenueUnits(units, holds, slot);
  // `.sort()` on the array `freeVenueUnits` just made, not `.toSorted()`: the
  // phone calls this and Hermes has none of the ES2023 change-by-copy methods.
  const smallestFirst = free.filter(() => true);
  smallestFirst.sort((a, b) => a.cells.length - b.cells.length);
  const candidates =
    preferred === undefined || preferred.length === 0
      ? smallestFirst
      : preferred.map((id) => free.find((unit) => unit.id === id));
  if (preferred !== undefined && preferred.length > 0) {
    if (preferred.length !== count || candidates.some((unit) => unit === undefined)) return null;
  }
  const chosen: U[] = [];
  for (const unit of candidates) {
    if (unit === undefined) return null;
    if (chosen.some((other) => venueUnitsConflict(other, unit))) {
      if (preferred !== undefined && preferred.length > 0) return null;
      continue;
    }
    chosen.push(unit);
    if (chosen.length === count) return chosen;
  }
  return null;
}

/**
 * How many units an event's set-up asks for: the answer to the type's `number`
 * event field whose unit is the type's unit noun, singular or plural ("Courts
 * needed" in courts on a type whose unit is a court), else 1. The administrator
 * decides it by how the field is written, so no second question is asked.
 */
export function venueUnitsRequested(
  type: { readonly unitNoun: string; readonly eventFields: readonly VenueFieldDef[] },
  details: Readonly<Record<string, VenueDetailValue>>,
): number {
  const noun = type.unitNoun.trim().toLowerCase();
  const field = type.eventFields.find((candidate) => {
    if (candidate.type !== 'number' || candidate.unit === undefined) return false;
    const unit = candidate.unit.trim().toLowerCase();
    return unit === noun || unit === `${noun}s` || unit === `${noun}es`;
  });
  if (field === undefined) return 1;
  const value = details[field.key];
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : 1;
}

/** "Court 1", "Court 2": the label of the n-th unit a venue did not lay out. */
export function defaultVenueUnitLabel(unitNoun: string, ordinal: number): string {
  const noun = unitNoun.trim();
  return `${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${ordinal}`;
}

/* -------------------------------------------------------------- the calendar */

/** `GET /businesses/:businessId/venue-calendar?from&to`: the bookings on each unit. */
export const VenueCalendarQuerySchema = z
  .object({ from: IsoDateTimeSchema, to: IsoDateTimeSchema })
  .strict()
  .refine((query) => Date.parse(query.to) > Date.parse(query.from), {
    message: 'The window must end after it starts',
    path: ['to'],
  });
export type VenueCalendarQuery = z.infer<typeof VenueCalendarQuerySchema>;

export const VenueCalendarEntrySchema = z
  .object({
    bookingId: IdSchema,
    eventTitle: z.string().max(200).nullable(),
    status: VenueBookingStatusSchema,
    slotStart: IsoDateTimeSchema,
    slotEnd: IsoDateTimeSchema,
    partySize: z.int().min(1),
    /** The units it holds; empty for a booking accepted before units existed. */
    unitIds: z.array(IdSchema),
  })
  .strict();
export type VenueCalendarEntry = z.infer<typeof VenueCalendarEntrySchema>;

export const VenueCalendarSchema = z
  .object({
    layout: VenueLayoutSchema,
    entries: z.array(VenueCalendarEntrySchema),
  })
  .strict();
export type VenueCalendar = z.infer<typeof VenueCalendarSchema>;
