/**
 * Guest Manager — the front-of-house floor (`RST-2`; feature map §22 row 3;
 * P97a, ADR-130).
 *
 * Feature map §22 asks for "table mgmt, floor plans, assignment, statuses,
 * course status, server sections, party mgmt …" as a paid add-on. This file
 * holds the rules the API, the floor console and (later) the kiosk's host sync
 * must all apply the same way; `modules/restaurant/guest-manager` locks,
 * reads, asks one of these, writes and announces.
 *
 * ## A table's status is what is physically true of it
 *
 * `available → seated → cleaning → available`, plus `blocked` (out of
 * service). **"Reserved" is not a status**: a table assigned to a 21:00
 * booking is not reserved at noon, so reservation is a time-bounded
 * *assignment* and the console derives it for the instant it draws.
 *
 * ## A party sits at a seating, not at a table
 *
 * A seating is one party at one or more tables (tables are combined for a
 * large party), and it carries the course. Clearing a seating frees every
 * table it holds at once.
 *
 * ## What a seated walk-in holds (PRD §12 q535, answered here)
 *
 * P81's two books counted only reservations and venue bookings, because a
 * walk-in or a waitlist party was seated on "whatever is free" and JEIGER did
 * not know which table that was. With tables it does: an open seating of a
 * party that has **no reservation** holds its party in its tables' area from
 * the moment it sat down until it is expected to leave — the business's own
 * `durations` rule for that party size — and never less than "still here
 * now". A reservation's seating holds nothing extra: the reservation row
 * already does.
 *
 * ## What is deliberately not decided here
 *
 * - **Whether the business may set up a floor.** That is `can('guest_manager')`
 *   on the owner's plan, behind the `restaurant` flag.
 * - **The course names.** No document lists them; they are the
 *   `guest_manager.course_statuses` config row (PRD §12 q866).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import {
  durationFor,
  RESERVATION_PARTY_CEILING,
  type PartyDurationRule,
  type ReservationHolding,
} from './reservations.js';

const MS_PER_MINUTE = 60_000;

/*
 * ---------------------------------------------------------------------------
 * Ceilings — wire bounds, not product rules
 * ---------------------------------------------------------------------------
 */

/** A floor plan's extent, in the console's grid units. */
export const FLOOR_PLAN_MAX_EXTENT = 10_000;
/** Floor plans one business may keep (Main floor, Patio, Private room …). */
export const FLOOR_PLANS_MAX = 20;
/** Tables one business may keep across its floor plans. */
export const RESTAURANT_TABLES_MAX = 500;
/** Server sections one business may keep. */
export const TABLE_SECTIONS_MAX = 50;
/** Tables one party may be seated at, combined. */
export const SEATING_TABLES_MAX = 8;
/** The largest table; a party beyond it sits at combined tables. */
export const TABLE_COVERS_CEILING = 50;

/*
 * ---------------------------------------------------------------------------
 * The table machine
 * ---------------------------------------------------------------------------
 */

export const TABLE_STATUSES = ['available', 'seated', 'cleaning', 'blocked'] as const;
export const TableStatusSchema = z.enum(TABLE_STATUSES);
export type TableStatus = z.infer<typeof TableStatusSchema>;

const TABLE_TRANSITIONS: Readonly<Record<TableStatus, readonly TableStatus[]>> = {
  available: ['seated', 'blocked'],
  seated: ['cleaning', 'available'],
  cleaning: ['available'],
  blocked: ['available'],
};

export function canTransitionTable(from: TableStatus, to: TableStatus): boolean {
  return TABLE_TRANSITIONS[from].includes(to);
}

/**
 * What the host does to a table on its own. Seating and clearing are acts on
 * a *seating* (they take a party, and may span tables), so they are not here.
 */
export const TABLE_HOST_ACTIONS = ['block', 'unblock', 'mark_clean'] as const;
export const TableHostActionNameSchema = z.enum(TABLE_HOST_ACTIONS);
export type TableHostActionName = z.infer<typeof TableHostActionNameSchema>;

export const TABLE_HOST_ACTION_STATUS: Readonly<Record<TableHostActionName, TableStatus>> = {
  block: 'blocked',
  unblock: 'available',
  mark_clean: 'available',
};

/**
 * The status an action moves a table *from*. `unblock` and `mark_clean` both
 * land on `available`, and each is only the right word from one place: a
 * cleaned table was not blocked, an unblocked one was not dirty.
 */
export const TABLE_HOST_ACTION_FROM: Readonly<Record<TableHostActionName, TableStatus>> = {
  block: 'available',
  unblock: 'blocked',
  mark_clean: 'cleaning',
};

export function tableHostActionAllowed(status: TableStatus, action: TableHostActionName): boolean {
  return (
    TABLE_HOST_ACTION_FROM[action] === status &&
    canTransitionTable(status, TABLE_HOST_ACTION_STATUS[action])
  );
}

/** Where a cleared table goes: straight back to the floor, or to be bussed first. */
export const TABLE_CLEAR_TARGETS = ['cleaning', 'available'] as const;
export const TableClearTargetSchema = z.enum(TABLE_CLEAR_TARGETS);
export type TableClearTarget = z.infer<typeof TableClearTargetSchema>;

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

export const TABLE_SHAPES = ['round', 'square', 'rectangle', 'booth', 'bar'] as const;
export const TableShapeSchema = z.enum(TABLE_SHAPES);
export type TableShape = z.infer<typeof TableShapeSchema>;

/** Who is sitting at a seating. A reservation and a waitlist party keep their own rows. */
export const SEATING_PARTY_KINDS = ['reservation', 'waitlist', 'walk_in'] as const;
export const SeatingPartyKindSchema = z.enum(SEATING_PARTY_KINDS);
export type SeatingPartyKind = z.infer<typeof SeatingPartyKindSchema>;

/** What a table may be set aside for ahead of time (feature map §22 "venue bookings … block tables/rooms"). */
export const TABLE_ASSIGNMENT_SUBJECTS = ['reservation', 'venue_booking'] as const;
export const TableAssignmentSubjectSchema = z.enum(TABLE_ASSIGNMENT_SUBJECTS);
export type TableAssignmentSubject = z.infer<typeof TableAssignmentSubjectSchema>;

/** A course key, as `guest_manager.course_statuses` lists them. */
export const CourseStatusKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u);

/*
 * ---------------------------------------------------------------------------
 * Writes
 * ---------------------------------------------------------------------------
 */

const LabelSchema = z.string().trim().min(1).max(40);
const ExtentSchema = z.int().min(1).max(FLOOR_PLAN_MAX_EXTENT);
const CoordinateSchema = z.int().min(0).max(FLOOR_PLAN_MAX_EXTENT);

export const FloorPlanWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    width: ExtentSchema,
    height: ExtentSchema,
    sortOrder: z.int().min(0).max(1000).default(0),
  })
  .strict();
export type FloorPlanWrite = z.infer<typeof FloorPlanWriteSchema>;

export const TableSectionWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    colour: z.string().regex(/^#[0-9a-fA-F]{6}$/u),
    /** The server who works it: an account that runs this business's front of house. */
    staffUserId: IdSchema.nullable().default(null),
  })
  .strict();
export type TableSectionWrite = z.infer<typeof TableSectionWriteSchema>;

export const RestaurantTableWriteSchema = z
  .object({
    floorPlanId: IdSchema,
    label: LabelSchema,
    minCovers: z.int().min(1).max(TABLE_COVERS_CEILING).default(1),
    maxCovers: z.int().min(1).max(TABLE_COVERS_CEILING),
    shape: TableShapeSchema,
    x: CoordinateSchema,
    y: CoordinateSchema,
    width: ExtentSchema,
    height: ExtentSchema,
    rotation: z.int().min(0).max(359).default(0),
    /** The reservation seating area its covers count in; `null` counts toward the room only. */
    areaId: IdSchema.nullable().default(null),
    sectionId: IdSchema.nullable().default(null),
  })
  .strict()
  .refine((table) => table.maxCovers >= table.minCovers, {
    path: ['maxCovers'],
    message: 'The most guests must not be fewer than the fewest.',
  });
export type RestaurantTableWrite = z.infer<typeof RestaurantTableWriteSchema>;

/** Does a table lie within its floor plan? */
export function tableFitsPlan(
  table: Pick<RestaurantTableWrite, 'x' | 'y' | 'width' | 'height'>,
  plan: Pick<FloorPlanWrite, 'width' | 'height'>,
): boolean {
  return table.x + table.width <= plan.width && table.y + table.height <= plan.height;
}

const TableIdsSchema = z
  .array(IdSchema)
  .min(1)
  .max(SEATING_TABLES_MAX)
  .refine((ids) => new Set(ids).size === ids.length, { message: 'A table is listed twice.' });

export const SeatingPartySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reservation'), reservationId: IdSchema }).strict(),
  z.object({ kind: z.literal('waitlist'), partyId: IdSchema }).strict(),
  z
    .object({
      kind: z.literal('walk_in'),
      partySize: z.int().min(1).max(RESERVATION_PARTY_CEILING),
    })
    .strict(),
]);
export type SeatingParty = z.infer<typeof SeatingPartySchema>;

export const SeatRequestSchema = z
  .object({ tableIds: TableIdsSchema, party: SeatingPartySchema })
  .strict();
export type SeatRequest = z.infer<typeof SeatRequestSchema>;

export const ClearSeatingSchema = z
  .object({ nextStatus: TableClearTargetSchema.default('cleaning') })
  .strict();
export type ClearSeating = z.infer<typeof ClearSeatingSchema>;

export const CourseUpdateSchema = z
  .object({ courseStatus: CourseStatusKeySchema.nullable() })
  .strict();
export type CourseUpdate = z.infer<typeof CourseUpdateSchema>;

export const TableHostActionSchema = z.object({ action: TableHostActionNameSchema }).strict();

/** Set tables aside for a booking: named tables, or every active table of one floor plan (a room). */
export const TableAssignmentWriteSchema = z
  .object({
    subjectType: TableAssignmentSubjectSchema,
    subjectId: IdSchema,
    tableIds: TableIdsSchema.optional(),
    floorPlanId: IdSchema.optional(),
  })
  .strict()
  .refine((body) => (body.tableIds === undefined) !== (body.floorPlanId === undefined), {
    path: ['tableIds'],
    message: 'Name the tables or the floor plan, not both.',
  });
export type TableAssignmentWrite = z.infer<typeof TableAssignmentWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Reads
 * ---------------------------------------------------------------------------
 */

export const FloorPlanSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    width: z.int(),
    height: z.int(),
    sortOrder: z.int(),
    archived: z.boolean(),
  })
  .strict();
export type FloorPlan = z.infer<typeof FloorPlanSchema>;

export const TableSectionSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    colour: z.string(),
    staffUserId: IdSchema.nullable(),
    archived: z.boolean(),
  })
  .strict();
export type TableSection = z.infer<typeof TableSectionSchema>;

export const RestaurantTableSchema = z
  .object({
    id: IdSchema,
    floorPlanId: IdSchema,
    label: z.string(),
    minCovers: z.int(),
    maxCovers: z.int(),
    shape: TableShapeSchema,
    x: z.int(),
    y: z.int(),
    width: z.int(),
    height: z.int(),
    rotation: z.int(),
    areaId: IdSchema.nullable(),
    sectionId: IdSchema.nullable(),
    status: TableStatusSchema,
    statusChangedAt: IsoDateTimeSchema,
    /** The open seating at this table, when it is `seated`. */
    seatingId: IdSchema.nullable(),
    archived: z.boolean(),
  })
  .strict();
export type RestaurantTable = z.infer<typeof RestaurantTableSchema>;

export const TableSeatingSchema = z
  .object({
    id: IdSchema,
    partyKind: SeatingPartyKindSchema,
    reservationId: IdSchema.nullable(),
    waitlistPartyId: IdSchema.nullable(),
    partySize: z.int(),
    tableIds: z.array(IdSchema),
    courseStatus: CourseStatusKeySchema.nullable(),
    /** P97b: the host's note on this visit — what the guestbook shows beside it. */
    visitNote: z.string().nullable(),
    seatedAt: IsoDateTimeSchema,
    /** When the party is expected to leave, by the business's durations; `null` when no rule covers it. */
    expectedEndAt: IsoDateTimeSchema.nullable(),
    clearedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type TableSeating = z.infer<typeof TableSeatingSchema>;

export const TableAssignmentSchema = z
  .object({
    id: IdSchema,
    tableId: IdSchema,
    subjectType: TableAssignmentSubjectSchema,
    subjectId: IdSchema,
    /** The booking's own slot, read from its owner — never a copy that could go stale. */
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    partySize: z.int(),
  })
  .strict();
export type TableAssignment = z.infer<typeof TableAssignmentSchema>;

/** The whole floor at one instant: what the console draws. */
export const FloorStateSchema = z
  .object({
    plans: z.array(FloorPlanSchema),
    sections: z.array(TableSectionSchema),
    tables: z.array(RestaurantTableSchema),
    seatings: z.array(TableSeatingSchema),
    courseStatuses: z.array(CourseStatusKeySchema),
    now: IsoDateTimeSchema,
  })
  .strict();
export type FloorState = z.infer<typeof FloorStateSchema>;

/*
 * ---------------------------------------------------------------------------
 * The rules
 * ---------------------------------------------------------------------------
 */

/** A table as a fit question sees it. */
export interface TableFacts {
  readonly id: string;
  readonly minCovers: number;
  readonly maxCovers: number;
  readonly status: TableStatus;
  readonly archived: boolean;
}

/** A slot a table is already set aside for. */
export interface TableCommitment {
  readonly tableId: string;
  readonly start: Date;
  readonly end: Date;
}

export const TABLE_FIT_REFUSALS = [
  'table_unavailable',
  'too_small',
  'too_large',
  'overlap',
] as const;
export type TableFitRefusal = (typeof TABLE_FIT_REFUSALS)[number];

export type TableFit =
  | { readonly ok: true }
  | { readonly ok: false; readonly refusal: TableFitRefusal; readonly tableIds: readonly string[] };

/**
 * Do these tables hold this party? Combined tables seat the sum of their
 * largest parties; a single table also has a smallest party (a four-top is not
 * given to one guest), which a combination does not — nobody combines tables
 * for a party one of them could seat.
 */
function coversFit(tables: readonly TableFacts[], partySize: number): TableFit {
  const most = tables.reduce((sum, table) => sum + table.maxCovers, 0);
  if (partySize > most) return { ok: false, refusal: 'too_large', tableIds: [] };
  const [only] = tables;
  if (tables.length === 1 && only !== undefined && partySize < only.minCovers) {
    return { ok: false, refusal: 'too_small', tableIds: [only.id] };
  }
  return { ok: true };
}

function unknownOrArchived(requested: readonly string[], tables: readonly TableFacts[]): string[] {
  const byId = new Map(tables.map((table) => [table.id, table]));
  return requested.filter((id) => {
    const table = byId.get(id);
    return table === undefined || table.archived;
  });
}

/**
 * May a party sit at these tables now? Every table must exist, be in service
 * and be `available`, and together they must hold the party.
 */
export function seatingFit(
  requested: readonly string[],
  tables: readonly TableFacts[],
  partySize: number,
): TableFit {
  const missing = unknownOrArchived(requested, tables);
  if (missing.length > 0) return { ok: false, refusal: 'table_unavailable', tableIds: missing };
  const chosen = tables.filter((table) => requested.includes(table.id));
  const busy = chosen.filter((table) => !canTransitionTable(table.status, 'seated'));
  if (busy.length > 0) {
    return { ok: false, refusal: 'table_unavailable', tableIds: busy.map((table) => table.id) };
  }
  return coversFit(chosen, partySize);
}

/**
 * May these tables be set aside for a booking over `[start, end)`? Every
 * table must exist and not be archived (a blocked table may still be assigned
 * ahead — it may be back in service by then), together they must hold the
 * party, and no table may already be set aside for an overlapping slot.
 * Slots are half-open: a table freed at 20:00 may be set aside from 20:00.
 *
 * `partySize: null` sets aside a **room** — every table of a floor plan for a
 * venue booking, which P44 accepted against the room's capacity rather than
 * against its tables — so only availability is asked, never covers.
 */
export function tableAssignmentFit(
  requested: readonly string[],
  tables: readonly TableFacts[],
  partySize: number | null,
  window: { readonly start: Date; readonly end: Date },
  taken: readonly TableCommitment[],
): TableFit {
  const missing = unknownOrArchived(requested, tables);
  if (missing.length > 0) return { ok: false, refusal: 'table_unavailable', tableIds: missing };
  const chosen = tables.filter((table) => requested.includes(table.id));
  if (partySize !== null) {
    const fit = coversFit(chosen, partySize);
    if (!fit.ok) return fit;
  }
  const from = window.start.getTime();
  const to = window.end.getTime();
  const clashing = new Set(
    taken
      .filter(
        (commitment) =>
          requested.includes(commitment.tableId) &&
          commitment.start.getTime() < to &&
          commitment.end.getTime() > from,
      )
      .map((commitment) => commitment.tableId),
  );
  if (clashing.size > 0) return { ok: false, refusal: 'overlap', tableIds: [...clashing] };
  return { ok: true };
}

/**
 * When a seated party is expected to leave: the business's duration for its
 * size, else its longest duration (a party beyond every rule stays at least
 * that long), else `null` when the business keeps no durations at all.
 */
export function seatingExpectedEnd(
  durations: readonly PartyDurationRule[],
  partySize: number,
  seatedAt: Date,
): Date | null {
  const minutes =
    durationFor(durations, partySize) ??
    durations.reduce<number | null>(
      (longest, rule) => (longest === null || rule.minutes > longest ? rule.minutes : longest),
      null,
    );
  return minutes === null ? null : new Date(seatedAt.getTime() + minutes * MS_PER_MINUTE);
}

/** The area a seating's party counts in: the one its tables share, else the room only. */
export function seatingAreaOf(tableAreaIds: readonly (string | null)[]): string | null {
  const [first] = tableAreaIds;
  if (first === undefined || first === null) return null;
  return tableAreaIds.every((areaId) => areaId === first) ? first : null;
}

/** The slot of a table set aside for a booking, as a screen reads it off the wire. */
export interface TableSlot {
  readonly tableId: string;
  readonly startsAt: string;
  readonly endsAt: string;
}

/** What a table is set aside for around one instant. */
export interface TableBookingsAt<T extends TableSlot> {
  /** A booking whose slot holds `now`: the table is reserved at this instant. */
  readonly current: T | null;
  /** The earliest booking that starts after `now`. */
  readonly next: T | null;
}

/**
 * "Reserved" at an instant, derived rather than stored (ADR-130 §1): a table
 * is reserved while a booking it is set aside for holds `now`, and otherwise
 * shows its next one. Slots are half-open like {@link tableAssignmentFit}'s —
 * a slot ending at 20:00 does not hold 20:00, and one starting then does.
 *
 * The floor console draws this for the instant the server rendered, from the
 * `GET …/floor/assignments` rows it already read; nothing here is a per-table
 * question to the API.
 */
export function tableBookingsAt<T extends TableSlot>(
  tableId: string,
  slots: readonly T[],
  now: Date,
): TableBookingsAt<T> {
  const at = now.getTime();
  let current: T | null = null;
  let next: T | null = null;
  for (const slot of slots) {
    if (slot.tableId !== tableId) continue;
    const start = Date.parse(slot.startsAt);
    const end = Date.parse(slot.endsAt);
    if (start <= at && at < end) {
      if (current === null || start < Date.parse(current.startsAt)) current = slot;
    } else if (start > at && (next === null || start < Date.parse(next.startsAt))) {
      next = slot;
    }
  }
  return { current, next };
}

/** An open seating, as the occupancy engine needs it. */
export interface OpenSeating {
  readonly partyKind: SeatingPartyKind;
  readonly partySize: number;
  readonly areaId: string | null;
  readonly seatedAt: Date;
  readonly expectedEndAt: Date | null;
}

/**
 * The covers open seatings hold (q535). A reservation's seating is skipped —
 * its reservation row already holds its covers. Any other party holds from
 * when it sat down until it is expected to leave, and never less than one
 * minute past `now`: a party still at the table after its expected end is
 * still in the room.
 */
export function openSeatingHoldings(
  seatings: readonly OpenSeating[],
  now: Date,
): ReservationHolding[] {
  const stillHere = now.getTime() + MS_PER_MINUTE;
  return seatings
    .filter((seating) => seating.partyKind !== 'reservation')
    .map((seating) => ({
      start: seating.seatedAt,
      end: new Date(Math.max(seating.expectedEndAt?.getTime() ?? 0, stillHere)),
      partySize: seating.partySize,
      areaId: seating.areaId,
    }));
}
