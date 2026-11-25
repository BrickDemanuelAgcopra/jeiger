/**
 * Golf tee sheets — TASK-243c (`RST-7`; PRD §12 q1350, ADR-181 §3).
 *
 * A round of golf is never an exclusive rental of the course: a tee time is a
 * start with a number of player places (four, usually), and two groups who do
 * not know each other may share it unless the course sells a whole tee time to
 * one group. So a golf offer has a **tee sheet** — the first and last tee time of
 * a day, the interval, the days it runs, the places per tee time, the smallest
 * booking, the pairing policy and the price per player for each round it sells —
 * and the tee times are **derived** from it in the listing's zone, never stored.
 * Closures, tournaments and maintenance are dated **blocks** over it.
 *
 * A booking takes `places` at one tee time; the sum of live places is checked
 * under the venue lock by `teeBookingFit`, the one rule the hold, the acceptance
 * and the tee-time list all apply.
 *
 * TASK-243j: a course with two nines states its **turn** — the minutes a group
 * takes from the first tee to the tenth. Each tee time then has two starts, hole
 * 1 (the front nine) and hole 10 (the back nine), each with its own places. A
 * 9-hole round may start on either; an 18-hole round starts on hole 1 and also
 * takes its places at the back-nine tee time it reaches at the turn
 * (`teeTurnTime`). Without a turn there is one start, exactly as before.
 *
 * TASK-243k: a course with a turn may also run **two-tee (crossover) starts** —
 * 18-hole rounds starting on hole 10 too. Such a round crosses to hole 1 at the
 * turn and holds its places at that front-nine tee time, so every round that
 * turns is held on the nine it did not start on.
 *
 * TASK-243l: a **shotgun** outing starts every group at once, each on its own
 * hole. It is a quote (TASK-243e) naming the groups per starting hole, and its
 * acceptance blocks the sheet (`shotgun`) for the round's length — one turn per
 * nine played (`teeShotgunWindow`), so a course with no turn cannot quote one.
 */

import { z } from 'zod';

import {
  CalendarDateSchema,
  instantOfZoned,
  localDateOf,
  zonedPartsOf,
  type CalendarDate,
} from './business-hours.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/** Who may share a tee time: anyone, a whole tee time on request, or always whole. */
export const VENUE_TEE_PAIRINGS = ['open', 'exclusive_option', 'exclusive_only'] as const;
export const VenueTeePairingSchema = z.enum(VENUE_TEE_PAIRINGS);
export type VenueTeePairing = z.infer<typeof VenueTeePairingSchema>;

/** What a dated block is for; every one closes its tee times alike. */
export const VENUE_TEE_BLOCK_REASONS = [
  'closure',
  'tournament',
  'maintenance',
  'other',
  'shotgun',
] as const;
export const VenueTeeBlockReasonSchema = z.enum(VENUE_TEE_BLOCK_REASONS);
export type VenueTeeBlockReason = z.infer<typeof VenueTeeBlockReasonSchema>;

/** The rounds a course sells. */
export const VENUE_TEE_HOLES = [9, 18] as const;
export type VenueTeeHoles = (typeof VENUE_TEE_HOLES)[number];
export const VenueTeeHolesSchema = z.union([z.literal(9), z.literal(18)]);

export const VENUE_TEE_PLAYERS_MAX = 8;
export const VENUE_TEE_INTERVAL_MIN = 4;
export const VENUE_TEE_INTERVAL_MAX = 60;
export const VENUE_TEE_PRICE_MAX = 10_000_000;
/** TASK-243j: the shortest and longest turn a course may state, in minutes. */
export const VENUE_TEE_TURN_MIN = 60;
export const VENUE_TEE_TURN_MAX = 300;

/** TASK-243j: which nine a round starts on — hole 1 or hole 10. */
export const VENUE_TEE_NINES = ['front', 'back'] as const;
export const VenueTeeNineSchema = z.enum(VENUE_TEE_NINES);
export type VenueTeeNine = z.infer<typeof VenueTeeNineSchema>;

/** A local wall-clock time, `HH:MM` (24-hour). */
export const VenueTeeClockSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time like 07:30');
export type VenueTeeClock = z.infer<typeof VenueTeeClockSchema>;

/** Minutes after midnight for an `HH:MM`. */
export function teeClockMinutes(clock: string): number {
  const [hour, minute] = clock.split(':').map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

/** `HH:MM` for minutes after midnight. */
export function teeClockOf(minutes: number): VenueTeeClock {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export const VenueTeeProductSchema = z
  .object({
    holes: VenueTeeHolesSchema,
    /** Per player, in the venue's currency's minor units; null: not sold through JEIGER. */
    pricePerPlayerMinor: z.int().min(0).max(VENUE_TEE_PRICE_MAX).nullable(),
  })
  .strict();
export type VenueTeeProduct = z.infer<typeof VenueTeeProductSchema>;

/** `PUT /businesses/:id/tee-sheets/:venueTypeId`, and what the read answers. */
export const VenueTeeSheetSchema = z
  .object({
    firstTee: VenueTeeClockSchema,
    lastTee: VenueTeeClockSchema,
    intervalMin: z.int().min(VENUE_TEE_INTERVAL_MIN).max(VENUE_TEE_INTERVAL_MAX),
    /** Weekdays it runs, 0 = Sunday … 6 = Saturday. */
    days: z
      .array(z.int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, 'Each day once'),
    playersPerTeeTime: z.int().min(1).max(VENUE_TEE_PLAYERS_MAX),
    /** The smallest group one booking may be. */
    minPlayers: z.int().min(1).max(VENUE_TEE_PLAYERS_MAX),
    pairing: VenueTeePairingSchema,
    products: z
      .array(VenueTeeProductSchema)
      .min(1)
      .max(VENUE_TEE_HOLES.length)
      .refine(
        (products) => new Set(products.map((product) => product.holes)).size === products.length,
        'Each round once',
      ),
    /**
     * TASK-243j: minutes from the first tee to the tenth — the course has two
     * nines and a back-nine start. Null or absent: one start, no turn.
     */
    turnMin: z.int().min(VENUE_TEE_TURN_MIN).max(VENUE_TEE_TURN_MAX).nullable().optional(),
    /**
     * TASK-243k: two-tee (crossover) starts — 18-hole rounds start on hole 10 as
     * well as hole 1 and cross at the turn. Needs a turn. Absent: false.
     */
    crossover: z.boolean().optional(),
  })
  .strict()
  .refine((sheet) => teeClockMinutes(sheet.lastTee) >= teeClockMinutes(sheet.firstTee), {
    message: 'The last tee time is before the first',
    path: ['lastTee'],
  })
  .refine((sheet) => sheet.minPlayers <= sheet.playersPerTeeTime, {
    message: 'The smallest booking is more than a tee time holds',
    path: ['minPlayers'],
  })
  .refine((sheet) => sheet.crossover !== true || (sheet.turnMin ?? null) !== null, {
    message: 'A two-tee start needs the turn',
    path: ['crossover'],
  });
export type VenueTeeSheet = z.infer<typeof VenueTeeSheetSchema>;

/** `POST /businesses/:id/tee-sheets/:venueTypeId/blocks`. */
export const VenueTeeBlockWriteSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    reason: VenueTeeBlockReasonSchema,
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
  .refine((block) => Date.parse(block.endsAt) > Date.parse(block.startsAt), {
    message: 'The block must end after it starts',
    path: ['endsAt'],
  });
export type VenueTeeBlockWrite = z.infer<typeof VenueTeeBlockWriteSchema>;

export const VenueTeeBlockSchema = z
  .object({
    id: IdSchema,
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    reason: VenueTeeBlockReasonSchema,
    note: z.string().nullable(),
  })
  .strict();
export type VenueTeeBlock = z.infer<typeof VenueTeeBlockSchema>;

/** `GET /businesses/:id/tee-sheets/:venueTypeId`: the sheet (null before one is saved) and its blocks ahead. */
export const VenueTeeSheetViewSchema = z
  .object({
    venueTypeId: IdSchema,
    timezone: z.string().nullable(),
    sheet: VenueTeeSheetSchema.nullable(),
    blocks: z.array(VenueTeeBlockSchema),
  })
  .strict();
export type VenueTeeSheetView = z.infer<typeof VenueTeeSheetViewSchema>;

/* ------------------------------------------------------- derived tee times */

type BlockSpan = { readonly startsAt: Date | string; readonly endsAt: Date | string };

const at = (value: Date | string): number =>
  typeof value === 'string' ? Date.parse(value) : value.getTime();

function blocked(instant: number, blocks: readonly BlockSpan[]): boolean {
  return blocks.some((block) => at(block.startsAt) <= instant && instant < at(block.endsAt));
}

/**
 * The tee times of one local date, in the listing's zone, as instants: every
 * `intervalMin` from the first tee to the last on a day the sheet runs, less
 * those inside a block. A wall time a spring-forward skips does not exist that
 * day and is left out rather than moved.
 */
export function teeTimesOn(
  sheet: Pick<VenueTeeSheet, 'firstTee' | 'lastTee' | 'intervalMin' | 'days'>,
  date: CalendarDate,
  timezone: string,
  blocks: readonly BlockSpan[] = [],
): Date[] {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (!sheet.days.includes(weekday)) return [];
  const out: Date[] = [];
  const seen = new Set<number>();
  const last = teeClockMinutes(sheet.lastTee);
  for (
    let minutes = teeClockMinutes(sheet.firstTee);
    minutes <= last;
    minutes += sheet.intervalMin
  ) {
    const hour = Math.floor(minutes / 60);
    const minute = minutes % 60;
    const instant = instantOfZoned(timezone, { year, month, day, hour, minute });
    const read = zonedPartsOf(timezone, instant);
    if (read.hour !== hour || read.minute !== minute || read.day !== day) continue;
    const ms = instant.getTime();
    if (seen.has(ms) || blocked(ms, blocks)) continue;
    seen.add(ms);
    out.push(instant);
  }
  return out;
}

/** Is `instant` one of the sheet's tee times (and not blocked)? */
export function isTeeTime(
  sheet: Pick<VenueTeeSheet, 'firstTee' | 'lastTee' | 'intervalMin' | 'days'>,
  instant: Date,
  timezone: string,
  blocks: readonly BlockSpan[] = [],
): boolean {
  const date = localDateOf(timezone, instant);
  return teeTimesOn(sheet, date, timezone, blocks).some(
    (time) => time.getTime() === instant.getTime(),
  );
}

/* ------------------------------------------------------------- capacity */

/** What one live booking holds at a tee time. */
export interface VenueTeeHolding {
  readonly places: number;
  readonly exclusive: boolean;
}

/** One booking's places as the store reads them: where it starts and, for an 18-hole round, where it turns. */
export interface VenueTeeRouteHolding extends VenueTeeHolding {
  readonly teeTime: Date;
  readonly nine: VenueTeeNine;
  /**
   * The tee time an 18-hole round reaches at the turn, on the nine it did not
   * start on (TASK-243k); null for any other round.
   */
  readonly turnTime: Date | null;
}

/** TASK-243k: the nine a round crosses to at the turn. */
export function teeOtherNine(nine: VenueTeeNine): VenueTeeNine {
  return nine === 'front' ? 'back' : 'front';
}

/**
 * TASK-243j/k: the tee time an 18-hole round reaches on the other nine — the
 * turn rounded up to the sheet's interval, so it is one of that nine's tee
 * times — or null when the round does not cross (a 9-hole round, a course with
 * no turn, a hole-10 start where the course runs no crossover).
 */
export function teeTurnTime(
  sheet: Pick<VenueTeeSheet, 'intervalMin' | 'turnMin' | 'crossover'>,
  teeTime: Date,
  holes: VenueTeeHoles,
  nine: VenueTeeNine,
): Date | null {
  const turn = sheet.turnMin ?? null;
  if (turn === null || holes !== 18) return null;
  if (nine === 'back' && sheet.crossover !== true) return null;
  const steps = Math.ceil(turn / sheet.intervalMin);
  return new Date(teeTime.getTime() + steps * sheet.intervalMin * 60_000);
}

/**
 * TASK-243l: the window a shotgun round of `holes` starting at `startsAt`
 * occupies the course — the turn once per nine played — or null when the sheet
 * states no turn (nothing says how long a nine takes).
 */
export function teeShotgunWindow(
  sheet: Pick<VenueTeeSheet, 'turnMin'>,
  startsAt: Date,
  holes: VenueTeeHoles,
): { readonly startsAt: Date; readonly endsAt: Date } | null {
  const turn = sheet.turnMin ?? null;
  if (turn === null) return null;
  const nines = holes / 9;
  return { startsAt, endsAt: new Date(startsAt.getTime() + nines * turn * 60_000) };
}

/**
 * TASK-243j/k: what is held at one start (`nine`) of the tee time `instant` —
 * the rounds that start there, and the 18-hole rounds from the other nine that
 * reach it at the turn.
 */
export function teeHoldingsAt(
  rows: readonly VenueTeeRouteHolding[],
  instant: Date,
  nine: VenueTeeNine,
): VenueTeeHolding[] {
  const ms = instant.getTime();
  return rows.filter(
    (row) =>
      (row.nine === nine && row.teeTime.getTime() === ms) ||
      (row.nine !== nine && row.turnTime !== null && row.turnTime.getTime() === ms),
  );
}

/** Places still free at a tee time: none once a group holds it whole. */
export function teePlacesFree(playersPerTeeTime: number, held: readonly VenueTeeHolding[]): number {
  if (held.some((holding) => holding.exclusive)) return 0;
  const taken = held.reduce((sum, holding) => sum + holding.places, 0);
  return Math.max(0, playersPerTeeTime - taken);
}

/** May a booking be a whole tee time for one group? */
export function teeExclusiveOffered(pairing: VenueTeePairing): boolean {
  return pairing !== 'open';
}

/** Why a tee-time booking does not fit. */
export const VENUE_TEE_REFUSALS = [
  'tee_full',
  'group_size',
  'exclusive_not_offered',
  // TASK-243j/k: a hole-10 start on a course with one nine, or 18 holes from hole 10 without crossover.
  'route_not_offered',
] as const;
export type VenueTeeRefusal = (typeof VENUE_TEE_REFUSALS)[number];

/**
 * Does a booking of `places` (whole, when `exclusive`) fit a tee time already
 * holding `held`? Under `exclusive_only` every booking is whole; under `open`
 * none may be. A whole booking needs the tee time empty; a shared one needs no
 * whole booking there and enough places left. The answer says whether it is
 * whole, so the row records what the rule decided.
 */
export function teeBookingFit(input: {
  readonly sheet: Pick<VenueTeeSheet, 'playersPerTeeTime' | 'minPlayers' | 'pairing'>;
  readonly held: readonly VenueTeeHolding[];
  readonly places: number;
  readonly exclusive: boolean;
}):
  | { readonly ok: true; readonly exclusive: boolean }
  | { readonly ok: false; readonly refusal: VenueTeeRefusal } {
  const { sheet, held, places } = input;
  if (input.exclusive && !teeExclusiveOffered(sheet.pairing)) {
    return { ok: false, refusal: 'exclusive_not_offered' };
  }
  const exclusive = sheet.pairing === 'exclusive_only' || input.exclusive;
  if (!Number.isInteger(places) || places < sheet.minPlayers || places > sheet.playersPerTeeTime) {
    return { ok: false, refusal: 'group_size' };
  }
  if (exclusive) {
    return held.length === 0 ? { ok: true, exclusive } : { ok: false, refusal: 'tee_full' };
  }
  return teePlacesFree(sheet.playersPerTeeTime, held) >= places
    ? { ok: true, exclusive }
    : { ok: false, refusal: 'tee_full' };
}

/**
 * TASK-243j/k: does a round fit both tee times it occupies? A booking starting
 * on `nine` at `teeTime` is checked there; an 18-hole round that crosses at the
 * turn is checked again at the other nine's tee time it reaches, with the same
 * places and the same whole-or-shared answer. `held` is every live holding
 * around both instants; the answer carries the turn time to record. A hole-10
 * start needs a turn, and for 18 holes a crossover course.
 */
export function teeRouteFit(input: {
  readonly sheet: Pick<
    VenueTeeSheet,
    'playersPerTeeTime' | 'minPlayers' | 'pairing' | 'intervalMin' | 'turnMin' | 'crossover'
  >;
  readonly held: readonly VenueTeeRouteHolding[];
  readonly teeTime: Date;
  readonly nine: VenueTeeNine;
  readonly holes: VenueTeeHoles;
  readonly places: number;
  readonly exclusive: boolean;
}):
  | { readonly ok: true; readonly exclusive: boolean; readonly turnTime: Date | null }
  | { readonly ok: false; readonly refusal: VenueTeeRefusal } {
  const { sheet, held, teeTime, nine, holes } = input;
  if (
    nine === 'back' &&
    ((sheet.turnMin ?? null) === null || (holes !== 9 && sheet.crossover !== true))
  ) {
    return { ok: false, refusal: 'route_not_offered' };
  }
  const start = teeBookingFit({
    sheet,
    held: teeHoldingsAt(held, teeTime, nine),
    places: input.places,
    exclusive: input.exclusive,
  });
  if (!start.ok) return start;
  const turnTime = teeTurnTime(sheet, teeTime, holes, nine);
  if (turnTime === null) return { ok: true, exclusive: start.exclusive, turnTime };
  const turn = teeBookingFit({
    sheet,
    held: teeHoldingsAt(held, turnTime, teeOtherNine(nine)),
    places: input.places,
    exclusive: start.exclusive,
  });
  return turn.ok ? { ok: true, exclusive: start.exclusive, turnTime } : turn;
}

/** The round a booking pays for: the one asked for when sold, else the first listed. */
export function teeProductFor(
  products: readonly VenueTeeProduct[],
  holes: VenueTeeHoles | null | undefined,
): VenueTeeProduct | undefined {
  return products.find((product) => product.holes === holes) ?? products[0];
}

/* --------------------------------------------------------- the public list */

export const VenueTeeTimeSchema = z
  .object({
    at: IsoDateTimeSchema,
    /** Places a new booking could still take (0 when held whole). */
    free: z.int().min(0),
    /** TASK-243j: the same at the back-nine start (hole 10); present only on a course with a turn. */
    freeBack: z.int().min(0).optional(),
  })
  .strict();
export type VenueTeeTime = z.infer<typeof VenueTeeTimeSchema>;

/** `GET /businesses/:id/tee-times?venueTypeId&date&players`. */
export const VenueTeeTimesSchema = z
  .object({
    venueTypeId: IdSchema,
    date: CalendarDateSchema,
    timezone: z.string(),
    playersPerTeeTime: z.int().min(1),
    minPlayers: z.int().min(1),
    pairing: VenueTeePairingSchema,
    products: z.array(VenueTeeProductSchema),
    /** TASK-243j: the course's turn in minutes, when it has two nines. */
    turnMin: z.int().min(1).nullable().optional(),
    /** TASK-243k: 18-hole rounds start on hole 10 too. */
    crossover: z.boolean().optional(),
    /** With `players`, only the tee times with that many places free. */
    teeTimes: z.array(VenueTeeTimeSchema),
  })
  .strict();
export type VenueTeeTimes = z.infer<typeof VenueTeeTimesSchema>;

/** What a golf event's hold panel draws (`VenueHoldOptions.tee`). */
export const VenueTeeHoldOptionsSchema = z
  .object({
    pairing: VenueTeePairingSchema,
    playersPerTeeTime: z.int().min(1),
    minPlayers: z.int().min(1),
    products: z.array(VenueTeeProductSchema),
    /** TASK-243j: the course's turn in minutes, when it has two nines (a back-nine start is offered). */
    turnMin: z.int().min(1).nullable().optional(),
    /** TASK-243k: 18-hole rounds may start on hole 10 too (two-tee starts). */
    crossover: z.boolean().optional(),
    currency: z.string().length(3).nullable(),
    /** The event's start when it is one of the sheet's tee times, else null. */
    teeTime: IsoDateTimeSchema.nullable(),
    /** The other tee times of the event's day, for moving the start to one. */
    teeTimes: z.array(VenueTeeTimeSchema),
    /** What the event's live hold took, if any. */
    held: z
      .object({
        places: z.int().min(1),
        exclusive: z.boolean(),
        holes: VenueTeeHolesSchema,
        /** TASK-243j: the nine the round starts on, and the tee time it turns at. */
        nine: VenueTeeNineSchema.optional(),
        turnTime: IsoDateTimeSchema.nullable().optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type VenueTeeHoldOptions = z.infer<typeof VenueTeeHoldOptionsSchema>;
