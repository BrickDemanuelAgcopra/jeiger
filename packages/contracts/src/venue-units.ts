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
import {
  VenueExtraAsksSchema,
  VenueExtraHoldOptionsSchema,
  VenuePaymentLineSchema,
} from './venue-extras.js';
import {
  VenueTeeHoldOptionsSchema,
  VenueTeeHolesSchema,
  VenueTeeNineSchema,
} from './venue-tee-sheets.js';
import { VenueManualPaymentViewSchema, VenuePaymentRailSchema } from './venue-manual-payment.js';
import { VenueSlotQuoteSchema } from './venue-pricing.js';
import type { VenueBlockKind } from './venue-blocks.js';
import { VenuePromoCodeSchema } from './venue-promos.js';
import { VenueBookingUrlSchema, VenueCancellationPolicySchema } from './venue-types.js';
import type { VenueDetailValue, VenueFieldDef, VenueUnitAdjacency } from './venue-types.js';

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

/**
 * TASK-285 (`BIZ-11`; PRD §12 q1498 (6)): what one court says about itself —
 * OpenCourt lists each court's sports, indoor or not and VIP or regular, and
 * one venue mixes pickleball courts with a table-tennis table (read
 * 2026-12-12). Labels only: a VIP court's price is the offer's rates' job.
 */
export const VENUE_UNIT_TIERS = ['regular', 'vip'] as const;
export const VenueUnitTierSchema = z.enum(VENUE_UNIT_TIERS);
export type VenueUnitTier = z.infer<typeof VenueUnitTierSchema>;

export const VenueUnitDetailsSchema = z
  .object({
    /** Sports played on it, as `GAME_SPORTS` keys or the venue's own words. */
    sports: z.array(z.string().trim().min(1).max(40)).max(10),
    /** `null`: not said. */
    indoor: z.boolean().nullable(),
    tier: VenueUnitTierSchema,
    surface: z.string().trim().max(40).nullable(),
  })
  .strict();
export type VenueUnitDetails = z.infer<typeof VenueUnitDetailsSchema>;

/** `PUT /businesses/:businessId/venue-units/:unitId/details`. */
export const VenueUnitDetailsWriteSchema = VenueUnitDetailsSchema;
export type VenueUnitDetailsWrite = VenueUnitDetails;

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
    /** TASK-285: absent or `null` until the venue describes the unit. */
    details: VenueUnitDetailsSchema.nullable().optional(),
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
  /** TASK-284: present when the venue's own block takes the cell, not a booking. */
  readonly blockKind?: VenueBlockKind;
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
  options: { readonly adjacency?: VenueUnitAdjacency } = {},
): U[] | null {
  const free = freeVenueUnits(units, holds, slot);
  const adjacency = options.adjacency ?? 'none';
  // TASK-243b: neighbouring units, when asked for and more than one is taken.
  if (adjacency !== 'none' && count > 1) {
    if (preferred !== undefined && preferred.length > 0) {
      const picked = pickVenueUnits(units, holds, slot, count, preferred);
      if (picked === null) return null;
      return adjacency === 'required' && !venueUnitsContiguous(picked) ? null : picked;
    }
    const run = contiguousVenueRun(free, count);
    if (run !== null || adjacency === 'required') return run;
  }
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
 * TASK-243b (`RST-6`, ADR-181 §1): do these units, together, cover one
 * contiguous run of cells in one space, with no cell taken twice? Lanes 5, 6
 * and 7 do; lanes 5 and 7 do not; a pair over {5,6} and lane 7 do.
 */
export function venueUnitsContiguous(units: readonly VenueUnitCells[]): boolean {
  if (units.length === 0) return false;
  const spaceId = units[0]?.spaceId;
  if (units.some((unit) => unit.spaceId !== spaceId)) return false;
  const cells: number[] = [];
  for (const unit of units) cells.push(...unit.cells);
  const distinct = new Set(cells);
  if (distinct.size !== cells.length) return false;
  return Math.max(...cells) - Math.min(...cells) + 1 === distinct.size;
}

/**
 * `count` free units that neighbour each other, or `null` when no space has
 * such a run free. From every starting cell of every space (in the order the
 * spaces are given, cells ascending) it lays units end to end, each the
 * smallest free unit beginning at the next cell; the run with the smallest
 * footprint wins, the earliest on a tie — so three bowling groups take lanes
 * 1–3 rather than a pair and a lane, and a pair over lanes 1–2 never hides
 * the single lanes 1 and 2.
 */
export function contiguousVenueRun<U extends VenueUnitCells>(
  free: readonly U[],
  count: number,
): U[] | null {
  // space → first cell → the units beginning there whose own cells are contiguous.
  const bySpace = new Map<string, Map<number, U[]>>();
  for (const unit of free) {
    if (unit.cells.length === 0 || !venueUnitsContiguous([unit])) continue;
    const starts = bySpace.get(unit.spaceId) ?? new Map<number, U[]>();
    const first = Math.min(...unit.cells);
    const list = starts.get(first) ?? [];
    list.push(unit);
    starts.set(first, list);
    bySpace.set(unit.spaceId, starts);
  }
  let best: { units: U[]; footprint: number } | null = null;
  for (const starts of bySpace.values()) {
    for (const list of starts.values()) list.sort((a, b) => a.cells.length - b.cells.length);
    const firstCells = [...starts.keys()];
    firstCells.sort((a, b) => a - b);
    for (const startCell of firstCells) {
      const chosen: U[] = [];
      let next = startCell;
      while (chosen.length < count) {
        const unit = starts.get(next)?.[0];
        if (unit === undefined) break;
        chosen.push(unit);
        next += unit.cells.length;
      }
      if (chosen.length !== count) continue;
      const footprint = next - startCell;
      if (best === null || footprint < best.footprint) best = { units: chosen, footprint };
    }
  }
  return best?.units ?? null;
}

/**
 * TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1416): the venue's lanes **by number**.
 * A tournament's start list names lanes the way a bowling centre does — "lane
 * 7" — and the centre's units are its lanes in the order it lays them out
 * (the order its calendar draws and `defaultVenueUnitLabel` numbers: lane `n`
 * of a venue that laid nothing out is "Lane n"). So lane `n` is the `n`-th
 * **active single-cell** unit in the order given (the layout's, active units
 * first, by position); a unit over several cells (a pair booked as one) is no
 * lane of its own and is left out of the count. Lanes `first…last` answer
 * those units in lane order, or `null` when the venue has fewer lanes.
 */
export function venueLanesByNumber<U extends VenueUnitCells>(
  units: readonly U[],
  first: number,
  last: number,
): { readonly lane: number; readonly unit: U }[] | null {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first) {
    return null;
  }
  const lanes = units.filter(
    (unit) => (unit.status ?? 'active') === 'active' && unit.cells.length === 1,
  );
  if (last > lanes.length) return null;
  const answer: { readonly lane: number; readonly unit: U }[] = [];
  for (let lane = first; lane <= last; lane += 1) {
    const unit = lanes[lane - 1];
    /* c8 ignore next -- `last <= lanes.length` above */
    if (unit === undefined) return null;
    answer.push({ lane, unit });
  }
  return answer;
}

/**
 * TASK-243b: how many units a booking needs — what its set-up asks for, and at
 * least ⌈party ÷ maxPerUnit⌉ when the offer caps people per unit (8 bowlers at
 * 6 a lane need 2). Only the capacity floor: allocation still applies adjacency
 * and the conflict rule.
 */
export function venueUnitsNeeded(input: {
  readonly requested: number;
  readonly partySize: number;
  readonly maxPerUnit: number | null | undefined;
}): number {
  const requested = Math.max(1, Math.trunc(input.requested));
  const max = input.maxPerUnit;
  if (max === null || max === undefined || max < 1) return requested;
  return Math.max(requested, Math.ceil(Math.max(0, input.partySize) / max));
}

/**
 * TASK-243b: the interval a booking's cells are held for — its slot, plus the
 * offer's turnaround after it (a lane being reset). The booking's own slot,
 * what the organizer and the calendar read, is unchanged.
 */
export function venueHoldSlot(
  slot: { readonly start: Date; readonly end: Date },
  turnaroundMinutes: number | null | undefined,
): { readonly start: Date; readonly end: Date } {
  const minutes = Math.max(0, Math.trunc(turnaroundMinutes ?? 0));
  if (minutes === 0) return slot;
  return { start: slot.start, end: new Date(slot.end.getTime() + minutes * 60_000) };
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
    /** TASK-243p: the price copied onto the booking when it was held or accepted, if one was. */
    price: VenueSlotQuoteSchema.optional(),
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

/* ------------------------------------------- verification tiers (TASK-241e) */

/**
 * How far a venue has proved it is who it says (`BIZ-9`, ADR-180 §6) — Google
 * Business Profile's unclaimed / claimed / verified ladder, plus a licence. Derived
 * from the listing's own columns every time, never stored, so a revoked
 * verification is a lower tier at once.
 */
export const VENUE_TIERS = ['listed', 'claimed', 'verified', 'licensed'] as const;
export const VenueTierSchema = z.enum(VENUE_TIERS);
export type VenueTier = z.infer<typeof VenueTierSchema>;

export function venueTier(listing: {
  readonly ownerUserId: string | null;
  readonly verifiedAt: Date | string | null;
  readonly licenseVerifiedAt: Date | string | null;
}): VenueTier {
  if (listing.ownerUserId === null) return 'listed';
  if (listing.verifiedAt === null) return 'claimed';
  return listing.licenseVerifiedAt === null ? 'verified' : 'licensed';
}

/** Is `tier` at least `floor` on the ladder? */
export function venueTierAtLeast(tier: VenueTier, floor: VenueTier): boolean {
  return VENUE_TIERS.indexOf(tier) >= VENUE_TIERS.indexOf(floor);
}

/* ---------------------------------------------- instant booking (TASK-241c) */

/**
 * `POST /events/:eventId/venue-hold`: which units to hold (the first free ones
 * when absent). For a golf course (TASK-243c) the units are tee-time places:
 * how many, whether the group takes the tee time whole, and which round.
 */
export const VenueHoldWriteSchema = z
  .object({
    unitIds: z.array(IdSchema).min(1).max(50).optional(),
    places: z.int().min(1).max(8).optional(),
    exclusive: z.boolean().optional(),
    holes: VenueTeeHolesSchema.optional(),
    /**
     * TASK-243j: start on the back nine (hole 10), a course with a turn only — a
     * 9-hole round, or 18 holes where the course runs two-tee starts (TASK-243k).
     */
    nine: VenueTeeNineSchema.optional(),
    /** TASK-243d: priced extras taken with the hold (carts, shoes, rental clubs). */
    extras: VenueExtraAsksSchema.optional(),
    /**
     * TASK-286 (q1498 (8)): the organizer agrees to the venue's court rules —
     * required where the offer states any, as OpenCourt asks before paying.
     */
    acceptRules: z.literal(true).optional(),
    /** TASK-287: a venue promo code, money off the courts. */
    promoCode: VenuePromoCodeSchema.optional(),
  })
  .strict();
export type VenueHoldWrite = z.infer<typeof VenueHoldWriteSchema>;

/** Why an event cannot hold its venue's units at once; the form then sends a request. */
export const VENUE_HOLD_REFUSALS = [
  'off',
  'no_venue',
  'no_slot',
  'no_setup',
  'not_instant',
  'tier',
  'notice',
  'unit_taken',
  'already_booked',
  // TASK-243c: the event's start is not one of the course's tee times, or it is full.
  'no_tee_time',
  'tee_full',
  // TASK-243d: an extra asked for has too few left over the event's slot.
  'extra_unavailable',
  // TASK-243e: more golfers than one tee time takes — an outing, asked by request and quoted.
  'outing',
  // TASK-243g: the venue takes this booking on its own site (`externalBookingUrl`).
  'external',
  // TASK-286: the venue states court rules and the organizer has not agreed to them.
  'rules',
  // TASK-287: the promo code typed does not apply (`promoRefusal` on the error says why).
  'promo',
] as const;
export const VenueHoldRefusalSchema = z.enum(VENUE_HOLD_REFUSALS);
export type VenueHoldRefusal = z.infer<typeof VenueHoldRefusalSchema>;

/**
 * `GET /events/:eventId/venue-hold`: whether this event may hold its venue's
 * units now, which are free for its slot, and the hold it has.
 */
export const VenueHoldOptionsSchema = z
  .object({
    available: z.boolean(),
    /** Why not, when `available` is false. */
    refusal: VenueHoldRefusalSchema.nullable(),
    holdMinutes: z.int().min(1),
    unitsRequested: z.int().min(1),
    /** The free units of the set-up's type for the event's slot, in the venue's order. */
    freeUnits: z.array(z.object({ id: IdSchema, label: z.string() }).strict()),
    /** The event's live hold, if any. */
    hold: z
      .object({
        bookingId: IdSchema,
        expiresAt: IsoDateTimeSchema,
        unitIds: z.array(IdSchema),
      })
      .strict()
      .nullable(),
    /** TASK-243c: present only for a golf course with a tee sheet. */
    tee: VenueTeeHoldOptionsSchema.optional(),
    /** TASK-243d: present only where the offer sells extras. */
    extras: VenueExtraHoldOptionsSchema.optional(),
    /** TASK-243g: the venue's own booking page, present only with the `external` refusal. */
    externalBookingUrl: VenueBookingUrlSchema.optional(),
    /**
     * TASK-243p: what the courts or lanes cost for the event's slot, by the one
     * price rule (`venueSlotPrice`) — the held booking's copy once held
     * (`locked`), else a quote. Present only while `venue_dynamic_pricing` is on
     * and the offer is priced.
     */
    price: VenueSlotQuoteSchema.optional(),
    /** TASK-286: the offer's court rules, one per line, agreed to before holding. */
    rules: z.array(z.string()).optional(),
    /** TASK-287: present while `venue_promo_codes` is on: a code box is drawn. */
    promoCodes: z.boolean().optional(),
    /** TASK-287: the code the live hold carries, and what it takes off the courts. */
    promo: z
      .object({ code: z.string(), discountMinor: z.int().min(0) })
      .strict()
      .optional(),
    /** TASK-288: the live hold's reference (`venueBookingReference`). */
    reference: z.string().optional(),
  })
  .strict();
export type VenueHoldOptions = z.infer<typeof VenueHoldOptionsSchema>;

/* ------------------------------------------- the facility payment (TASK-241d) */

/**
 * What an organizer prepays for courts: units × hours × the price of one unit
 * for one hour, in minor units, rounded half up to a whole minor unit once.
 * Integer arithmetic throughout (CLAUDE.md: no float money).
 */
export function venueFacilityAmount(input: {
  readonly unitPriceMinor: number;
  readonly units: number;
  readonly durationMin: number;
}): number {
  const numerator = input.unitPriceMinor * input.units * input.durationMin;
  return Math.floor((numerator + 30) / 60);
}

/**
 * How many unit prices a set of held units costs (TASK-241d, prod walk
 * 2026-11-22). A unit is priced in multiples of the **smallest unit of its type
 * on its space**: with pickleball courts of one part each, a half court of two
 * parts costs two courts and a full court of four costs four, so taking more of
 * the hall costs more; a full court that is the only unit of its type costs one.
 * Each unit is at least one price; a held id the layout does not know counts one.
 */
export function venuePricedUnits(
  heldIds: readonly string[],
  units: readonly {
    readonly id: string;
    readonly venueTypeId: string;
    readonly spaceId: string;
    readonly cells: readonly number[];
    readonly status?: string;
  }[],
): number {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  let total = 0;
  for (const id of heldIds) {
    const unit = byId.get(id);
    if (unit === undefined) {
      total += 1;
      continue;
    }
    let smallest = unit.cells.length;
    for (const other of units) {
      if (other.status !== undefined && other.status !== 'active') continue;
      if (other.venueTypeId !== unit.venueTypeId || other.spaceId !== unit.spaceId) continue;
      smallest = Math.min(smallest, other.cells.length);
    }
    total += Math.max(1, Math.round(unit.cells.length / Math.max(1, smallest)));
  }
  return total;
}

/**
 * May an organizer who cancels at `now` be refunded, for a slot starting at
 * `startsAt`? TASK-279 (q1497): under `final_resale` never — the slot is
 * released for others instead.
 */
export function venueFacilityRefundable(
  cancelCutoffHours: number | null,
  startsAt: Date,
  now: Date,
  policy: 'cutoff' | 'final_resale' = 'cutoff',
): boolean {
  if (policy === 'final_resale') return false;
  if (cancelCutoffHours === null) return true;
  return startsAt.getTime() - now.getTime() >= cancelCutoffHours * 3_600_000;
}

/** A court payment's life: owed, paid, given back, or no longer owed. */
export const VENUE_BOOKING_PAYMENT_STATUSES = ['due', 'paid', 'refunded', 'void'] as const;
export const VenueBookingPaymentStatusSchema = z.enum(VENUE_BOOKING_PAYMENT_STATUSES);
export type VenueBookingPaymentStatus = z.infer<typeof VenueBookingPaymentStatusSchema>;

/** `GET|POST /events/:eventId/venue-payment`: what the organizer owes the venue, and the card step. */
export const VenueFacilityPaymentSchema = z
  .object({
    id: IdSchema,
    bookingId: IdSchema,
    status: VenueBookingPaymentStatusSchema,
    amountMinor: z.int().min(0),
    currency: z.string().length(3),
    units: z.int().min(1),
    durationMin: z.int().min(1),
    unitPriceMinor: z.int().min(0),
    /** Pay by this instant, or the hold lapses / the accepted booking is withdrawn. */
    dueAt: IsoDateTimeSchema,
    paidAt: IsoDateTimeSchema.nullable(),
    /** Present only on the checkout's answer: what Stripe Elements confirms. */
    clientSecret: z.string().nullable(),
    /**
     * TASK-243c: `player` when priced per player (a tee time: `units` places ×
     * `unitPriceMinor`, no hours); TASK-243e: `quote` when it is what an
     * accepted quote asks; TASK-243p: `dynamic` when the courts were priced by
     * time of day or demand (`price` says how; `unitPriceMinor` is then the
     * average per unit-hour); absent for units × hours.
     */
    basis: z.enum(['player', 'quote', 'dynamic']).optional(),
    /** TASK-243p: with `basis: dynamic`, the price copied onto the booking when it was held. */
    price: VenueSlotQuoteSchema.optional(),
    /** TASK-243e: with `basis: quote`, what the accepted quote comes to (the amount is its deposit or whole). */
    quoteTotalMinor: z.int().min(0).optional(),
    /**
     * TASK-243d: the extras taken with the booking, each a line of `amountMinor`
     * beside the courts or places; absent when none were.
     */
    lines: z.array(VenuePaymentLineSchema).optional(),
    /**
     * TASK-279 (q1497): the terms copied when the payment opened — what the
     * organizer's withdrawal refunds. Absent from a release before them: `cutoff`.
     */
    cancellationPolicy: VenueCancellationPolicySchema.optional(),
    cancelCutoffHours: z.int().min(0).nullable().optional(),
    /**
     * TASK-282 (`EVT-26`): how it is paid — `card` (Stripe, as before) or
     * `manual_qr` (the venue's QR, confirmed by the venue; `manual` says how).
     * Absent from a release before it: `card`.
     */
    rail: VenuePaymentRailSchema.optional(),
    manual: VenueManualPaymentViewSchema.optional(),
    /** TASK-287: a promo code took `discountMinor` off the courts (already out of `amountMinor`). */
    promo: z
      .object({ code: z.string(), discountMinor: z.int().min(0) })
      .strict()
      .optional(),
    /** TASK-288: the booking's reference, as the venue sees it. */
    reference: z.string().optional(),
  })
  .strict();
export type VenueFacilityPayment = z.infer<typeof VenueFacilityPaymentSchema>;

/* ------------------------------------------ location-only places (TASK-241f) */

/**
 * `BIZ-10` (ADR-180 §6): a listing is either a bookable venue or a place an
 * event is simply held at (a park, a public court). A place never receives a
 * request, a hold or a payment; an unclaimed listing reads as one while
 * `venue_tiers` is on.
 */
export const VENUE_MODES = ['bookable', 'location_only'] as const;
export const VenueModeSchema = z.enum(VENUE_MODES);
export type VenueMode = z.infer<typeof VenueModeSchema>;

/** `PUT /businesses/:id/venue-mode` and the admin twin. */
export const VenueModeWriteSchema = z.object({ mode: VenueModeSchema }).strict();
export type VenueModeWrite = z.infer<typeof VenueModeWriteSchema>;

/**
 * `GET …/venue-bookings/:bookingId/units` (TASK-241a follow-up): the courts an
 * acceptance may give this booking — each of the set-up's type, free or not for
 * its slot — and how many it asks for. The venue ticks them, or leaves them
 * for the first free ones. `null` from the route when units are not in play.
 */
export const VenueUnitChoicesSchema = z
  .object({
    requested: z.int().min(1),
    units: z.array(z.object({ id: IdSchema, label: z.string(), free: z.boolean() }).strict()),
  })
  .strict();
export type VenueUnitChoices = z.infer<typeof VenueUnitChoicesSchema>;
