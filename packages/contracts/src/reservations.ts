/**
 * Restaurant reservations — `RST-1` (feature map §22 row 1; P81, ADR-089).
 *
 * Feature map §22 asks for "availability, date/time, party size, seating
 * preference, guaranteed area, … confirm/modify/cancel, reminders, booking
 * links, … credit-card hold, no-show tracking", with shifts, inventory,
 * capacity, seating areas and policies on the business's side. Every one of
 * those is a rule the consumer's form, the dashboard and the API must apply
 * the same way — a slot the page offers must be one the API accepts — so the
 * rules live here as pure functions and `modules/restaurant` locks, reads,
 * asks one of these, writes and announces.
 *
 * ## Availability is peak occupancy, per area and for the venue
 *
 * A party of `n` fits at `start` when, over `[start, start + duration(n))`,
 * the **peak** number of guests already seated in its area plus `n` stays
 * within the area's covers, and the peak across the whole venue — every area
 * plus P44's accepted venue bookings, which hold the room rather than an area
 * — stays within the venue's ceiling. Peak rather than a sum of overlapping
 * bookings, because a 18:00 and a 20:00 dinner both overlap a 19:00 request
 * without ever being in the room together.
 *
 * ## What is deliberately not decided here
 *
 * - **Whether the business may take bookings at all.** That is
 *   `can('reservations')` on the owner's plan (flag, `TAX-4` category, plan).
 * - **Any number no document states.** Hold length, booking window, reminder
 *   offsets and the no-show grace are config rows with working defaults
 *   (PRD §12 q532–q535); a business's own party sizes, durations and policy
 *   are its settings.
 * - **Charging a fee.** The policy's fee is computed and recorded on the
 *   reservation; no `MON-2` stream prices it and no document says who is paid,
 *   so nothing is charged (q537).
 */

import { z } from 'zod';

import {
  CalendarDateSchema,
  EMPTY_SCHEDULE,
  WeeklyHoursSchema,
  addCalendarDays,
  localDateOf,
  openingWindows,
  type CalendarDate,
  type WeeklyHours,
} from './business-hours.js';
import { PhoneNumberSchema } from './identity.js';
import { isoToZonedLocal } from './zoned-time.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE;

/** The largest party any schema here accepts; the platform's own limit is `reservation.max_party_size`. */
export const RESERVATION_PARTY_CEILING = 100;
/** The largest fee per person, in minor units. */
export const RESERVATION_FEE_MAX_MINOR = 1_000_000;

/*
 * ---------------------------------------------------------------------------
 * Platform rules (config rows)
 * ---------------------------------------------------------------------------
 */

export const ReservationBookingRulesSchema = z
  .object({
    /** The soonest a table may be booked, from now. A business may ask for more, never less. */
    minNoticeMinutes: z
      .int()
      .min(0)
      .max(60 * 24 * 7),
    /** The furthest ahead a table may be booked. A business may ask for less, never more. */
    maxDaysAhead: z.int().min(1).max(365),
    /** Unconfirmed holds one account may have at once. */
    maxLiveHoldsPerUser: z.int().min(1).max(20),
    /** Upcoming reservations one account may hold across the platform. */
    maxUpcomingPerUser: z.int().min(1).max(100),
  })
  .strict();
export type ReservationBookingRules = z.infer<typeof ReservationBookingRulesSchema>;

/** PRD §12 q532 — working defaults. */
export const DEFAULT_RESERVATION_BOOKING_RULES: ReservationBookingRules = {
  minNoticeMinutes: 30,
  maxDaysAhead: 60,
  maxLiveHoldsPerUser: 3,
  maxUpcomingPerUser: 10,
};

/*
 * ---------------------------------------------------------------------------
 * A business's settings, shifts and seating areas
 * ---------------------------------------------------------------------------
 */

/** When a card must be held before a table is confirmed. */
export const RESERVATION_CARD_RULES = ['never', 'always', 'from_party'] as const;
export const ReservationCardRuleSchema = z.enum(RESERVATION_CARD_RULES);
export type ReservationCardRule = z.infer<typeof ReservationCardRuleSchema>;

/**
 * A business's cancellation policy (feature map §22 "cancellation policy",
 * "credit-card hold", "no-show tracking").
 *
 * Fees are per person, in the business's currency. They are the business's
 * own terms, fixed on a reservation when it is confirmed, and recorded rather
 * than charged (see the header).
 */
export const CancellationPolicySchema = z
  .object({
    /** Cancelling at least this long before the start is free. */
    freeCancelMinutes: z
      .int()
      .min(0)
      .max(60 * 24 * 14),
    lateCancelFeeMinorPerPerson: z.int().min(0).max(RESERVATION_FEE_MAX_MINOR),
    noShowFeeMinorPerPerson: z.int().min(0).max(RESERVATION_FEE_MAX_MINOR),
    currency: CurrencyCodeSchema.nullable().default(null),
    cardRequired: ReservationCardRuleSchema,
    /** For `from_party`: the smallest party that must hold a card. */
    cardRequiredFromParty: z.int().min(1).max(RESERVATION_PARTY_CEILING).nullable().default(null),
  })
  .strict()
  .superRefine((policy, context) => {
    const charges = policy.lateCancelFeeMinorPerPerson > 0 || policy.noShowFeeMinorPerPerson > 0;
    if (charges && policy.currency === null) {
      context.addIssue({
        code: 'custom',
        path: ['currency'],
        message: 'A policy with a fee needs its currency.',
      });
    }
    if (policy.cardRequired === 'from_party' && policy.cardRequiredFromParty === null) {
      context.addIssue({
        code: 'custom',
        path: ['cardRequiredFromParty'],
        message: 'Say from which party size a card is required.',
      });
    }
    if (policy.cardRequired !== 'from_party' && policy.cardRequiredFromParty !== null) {
      context.addIssue({
        code: 'custom',
        path: ['cardRequiredFromParty'],
        message: 'A party size is only asked for when a card is required from one.',
      });
    }
  });
export type CancellationPolicy = z.infer<typeof CancellationPolicySchema>;

export const NO_FEE_POLICY: CancellationPolicy = {
  freeCancelMinutes: 0,
  lateCancelFeeMinorPerPerson: 0,
  noShowFeeMinorPerPerson: 0,
  currency: null,
  cardRequired: 'never',
  cardRequiredFromParty: null,
};

/** How long a table is kept for a party of up to `maxParty` (feature map §38 "party rules"). */
export const PartyDurationRuleSchema = z
  .object({
    maxParty: z.int().min(1).max(RESERVATION_PARTY_CEILING),
    minutes: z.int().min(15).max(600).multipleOf(5),
  })
  .strict();
export type PartyDurationRule = z.infer<typeof PartyDurationRuleSchema>;

export const ReservationSettingsWriteSchema = z
  .object({
    /** Take reservations at all. */
    accepting: z.boolean(),
    /** Take remote and kiosk waitlist parties at all. */
    waitlistOpen: z.boolean(),
    /** The default step between slot starts; null follows `reservation.interval_minutes`. */
    intervalMinutes: z.int().min(5).max(120).multipleOf(5).nullable().default(null),
    minParty: z.int().min(1).max(RESERVATION_PARTY_CEILING),
    maxParty: z.int().min(1).max(RESERVATION_PARTY_CEILING),
    /** Ascending by `maxParty`; the last must reach `maxParty`. */
    durations: z.array(PartyDurationRuleSchema).min(1).max(10),
    /** A longer notice than the platform's; null follows the platform. */
    minNoticeMinutes: z
      .int()
      .min(0)
      .max(60 * 24 * 7)
      .nullable()
      .default(null),
    /** A shorter window than the platform's; null follows the platform. */
    maxDaysAhead: z.int().min(1).max(365).nullable().default(null),
    policy: CancellationPolicySchema,
  })
  .strict()
  .superRefine((settings, context) => {
    if (settings.minParty > settings.maxParty) {
      context.addIssue({
        code: 'custom',
        path: ['maxParty'],
        message: 'The largest party must not be smaller than the smallest.',
      });
    }
    for (let index = 1; index < settings.durations.length; index += 1) {
      const previous = settings.durations[index - 1] as PartyDurationRule;
      const current = settings.durations[index] as PartyDurationRule;
      if (current.maxParty <= previous.maxParty) {
        context.addIssue({
          code: 'custom',
          path: ['durations', index, 'maxParty'],
          message: 'Party durations go from the smallest party to the largest.',
        });
      }
    }
    const last = settings.durations.at(-1);
    if (last !== undefined && last.maxParty < settings.maxParty) {
      context.addIssue({
        code: 'custom',
        path: ['durations'],
        message: 'Every party size you take needs a duration.',
      });
    }
  });
export type ReservationSettingsWrite = z.infer<typeof ReservationSettingsWriteSchema>;

/** A business that never saved settings takes nothing. */
export const DEFAULT_RESERVATION_SETTINGS: ReservationSettingsWrite = {
  accepting: false,
  waitlistOpen: false,
  intervalMinutes: null,
  minParty: 1,
  maxParty: 8,
  durations: [
    { maxParty: 2, minutes: 90 },
    { maxParty: 8, minutes: 120 },
  ],
  minNoticeMinutes: null,
  maxDaysAhead: null,
  policy: NO_FEE_POLICY,
};

export const ReservationSettingsSchema = z
  .object({
    businessId: IdSchema,
    accepting: z.boolean(),
    waitlistOpen: z.boolean(),
    intervalMinutes: z.int().nullable(),
    minParty: z.int(),
    maxParty: z.int(),
    durations: z.array(PartyDurationRuleSchema),
    minNoticeMinutes: z.int().nullable(),
    maxDaysAhead: z.int().nullable(),
    policy: CancellationPolicySchema,
    updatedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ReservationSettings = z.infer<typeof ReservationSettingsSchema>;

/** A shift: the weekly windows seatings may *start* in (feature map §22 "Shifts"). */
export const ReservationShiftWriteSchema = z
  .object({
    id: IdSchema.optional(),
    name: z.string().trim().min(1).max(60),
    windows: WeeklyHoursSchema,
    intervalMinutes: z.int().min(5).max(120).multipleOf(5).nullable().default(null),
    maxParty: z.int().min(1).max(RESERVATION_PARTY_CEILING).nullable().default(null),
    active: z.boolean().default(true),
  })
  .strict();
export type ReservationShiftWrite = z.infer<typeof ReservationShiftWriteSchema>;

export const ReservationShiftListWriteSchema = z
  .object({ shifts: z.array(ReservationShiftWriteSchema).max(12) })
  .strict();

export const ReservationShiftSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    windows: WeeklyHoursSchema,
    intervalMinutes: z.int().nullable(),
    maxParty: z.int().nullable(),
    active: z.boolean(),
  })
  .strict();
export type ReservationShift = z.infer<typeof ReservationShiftSchema>;

/** A seating area: its covers and the parties it seats (feature map §22 "seating areas"). */
export const ReservationAreaWriteSchema = z
  .object({
    id: IdSchema.optional(),
    name: z.string().trim().min(1).max(60),
    covers: z.int().min(1).max(2000),
    minParty: z.int().min(1).max(RESERVATION_PARTY_CEILING).default(1),
    maxParty: z.int().min(1).max(RESERVATION_PARTY_CEILING).nullable().default(null),
    sortOrder: z.int().min(0).max(1000).default(0),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((area) => area.maxParty === null || area.maxParty >= area.minParty, {
    path: ['maxParty'],
    message: 'The largest party must not be smaller than the smallest.',
  });
export type ReservationAreaWrite = z.infer<typeof ReservationAreaWriteSchema>;

export const ReservationAreaListWriteSchema = z
  .object({ areas: z.array(ReservationAreaWriteSchema).max(30) })
  .strict();

export const ReservationAreaSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    covers: z.int(),
    minParty: z.int(),
    maxParty: z.int().nullable(),
    sortOrder: z.int(),
    active: z.boolean(),
  })
  .strict();
export type ReservationArea = z.infer<typeof ReservationAreaSchema>;

/*
 * ---------------------------------------------------------------------------
 * The engine
 * ---------------------------------------------------------------------------
 */

/** An interval somebody already holds. `areaId: null` holds the venue, not an area (a venue booking). */
export interface ReservationHolding {
  readonly start: Date;
  readonly end: Date;
  readonly partySize: number;
  readonly areaId: string | null;
}

export interface ReservationShiftRule {
  readonly id: string;
  readonly windows: WeeklyHours;
  readonly intervalMinutes: number;
  readonly maxParty: number | null;
}

export interface ReservationAreaRule {
  readonly id: string;
  readonly covers: number;
  readonly minParty: number;
  readonly maxParty: number | null;
  readonly sortOrder: number;
}

/** Everything one availability question needs. Active shifts and areas only. */
export interface ReservationEngineContext {
  readonly timezone: string;
  readonly shifts: readonly ReservationShiftRule[];
  readonly areas: readonly ReservationAreaRule[];
  readonly minParty: number;
  readonly maxParty: number;
  readonly durations: readonly PartyDurationRule[];
  readonly minNoticeMinutes: number;
  readonly maxDaysAhead: number;
  /** `venue_capacity`, when the listing declares one: the room's own ceiling. */
  readonly venueCeiling: number | null;
  readonly holdings: readonly ReservationHolding[];
  readonly now: Date;
}

export interface AreaPreference {
  readonly areaId: string | null;
  /** Only this area will do (feature map §22 "guaranteed area"). */
  readonly guaranteed: boolean;
}

export const NO_AREA_PREFERENCE: AreaPreference = { areaId: null, guaranteed: false };

export const RESERVATION_REFUSALS = [
  'party_too_small',
  'party_too_large',
  'too_soon',
  'too_far',
  'not_in_shift',
  'misaligned',
  'area_unavailable',
  'full',
] as const;
export type ReservationRefusal = (typeof RESERVATION_REFUSALS)[number];

/** The minutes a table is kept for this party, or null when no rule covers it. */
export function durationFor(
  durations: readonly PartyDurationRule[],
  partySize: number,
): number | null {
  for (const rule of durations) if (partySize <= rule.maxParty) return rule.minutes;
  return null;
}

/**
 * The most guests in the room at any instant of `[start, end)`.
 *
 * A sweep over the holdings' boundaries: an arrival adds, a departure
 * subtracts, and at one instant departures go first — slots are half-open, so
 * a table freed at 20:00 is free for a 20:00 booking.
 */
export function peakOccupancy(
  holdings: readonly ReservationHolding[],
  start: Date,
  end: Date,
): number {
  const from = start.getTime();
  const to = end.getTime();
  const events: [number, number][] = [];
  for (const holding of holdings) {
    const holdingStart = holding.start.getTime();
    const holdingEnd = holding.end.getTime();
    if (holdingStart >= to || holdingEnd <= from) continue;
    events.push([Math.max(holdingStart, from), holding.partySize]);
    if (holdingEnd < to) events.push([holdingEnd, -holding.partySize]);
  }
  events.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  let current = 0;
  let peak = 0;
  for (const [, delta] of events) {
    current += delta;
    if (current > peak) peak = current;
  }
  return peak;
}

/** Σ active covers, capped by the venue's own capacity when it declares one. */
export function venueCeilingOf(
  context: Pick<ReservationEngineContext, 'areas' | 'venueCeiling'>,
): number {
  const covers = context.areas.reduce((sum, area) => sum + area.covers, 0);
  return context.venueCeiling === null ? covers : Math.min(covers, context.venueCeiling);
}

function areaSeats(area: ReservationAreaRule, partySize: number): boolean {
  return partySize >= area.minParty && (area.maxParty === null || partySize <= area.maxParty);
}

function sortedAreas(areas: readonly ReservationAreaRule[]): ReservationAreaRule[] {
  return areas.toSorted(
    (left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id),
  );
}

/**
 * Every area that could seat this party over `[start, end)`, in sort order —
 * ignoring preference. Empty when the venue itself is full.
 */
export function areasThatFit(
  context: ReservationEngineContext,
  start: Date,
  end: Date,
  partySize: number,
): string[] {
  const venuePeak = peakOccupancy(context.holdings, start, end);
  if (venuePeak + partySize > venueCeilingOf(context)) return [];
  return sortedAreas(context.areas)
    .filter((area) => {
      if (!areaSeats(area, partySize)) return false;
      const inArea = context.holdings.filter((holding) => holding.areaId === area.id);
      return peakOccupancy(inArea, start, end) + partySize <= area.covers;
    })
    .map((area) => area.id);
}

/** The area a party is given: the guaranteed one, else the preferred one first, else sort order. */
export function allocateArea(
  fitting: readonly string[],
  preference: AreaPreference,
): string | null {
  if (preference.areaId !== null && fitting.includes(preference.areaId)) return preference.areaId;
  if (preference.guaranteed) return null;
  return fitting[0] ?? null;
}

interface ShiftMatch {
  readonly aligned: boolean;
  readonly partyAllowed: boolean;
}

/** How `start` sits in the shifts: inside a window, on its step, with the party allowed. */
function shiftMatches(
  context: ReservationEngineContext,
  start: Date,
  partySize: number,
): ShiftMatch[] {
  const from = localDateOf(context.timezone, new Date(start.getTime() - MS_PER_DAY));
  const matches: ShiftMatch[] = [];
  for (const shift of context.shifts) {
    const schedule = { ...EMPTY_SCHEDULE, weekly: shift.windows };
    for (const window of openingWindows(schedule, context.timezone, from, 3)) {
      if (window.opensAt.getTime() > start.getTime()) continue;
      if (start.getTime() >= window.closesAt.getTime()) continue;
      matches.push({
        aligned:
          (start.getTime() - window.opensAt.getTime()) % (shift.intervalMinutes * MS_PER_MINUTE) ===
          0,
        partyAllowed: shift.maxParty === null || partySize <= shift.maxParty,
      });
    }
  }
  return matches;
}

/** The outcome of asking for one start: the area given, or the first reason it cannot be. */
export type ReservationFit =
  | { readonly ok: true; readonly areaId: string; readonly end: Date }
  | { readonly ok: false; readonly refusal: ReservationRefusal };

/**
 * Can this party have this start? The first refusal that applies, in the
 * order a person would fix them: the party, the time, the shift, the room.
 */
export function reservationFit(
  context: ReservationEngineContext,
  start: Date,
  partySize: number,
  preference: AreaPreference = NO_AREA_PREFERENCE,
): ReservationFit {
  if (partySize < context.minParty) return { ok: false, refusal: 'party_too_small' };
  const minutes = durationFor(context.durations, partySize);
  if (partySize > context.maxParty || minutes === null) {
    return { ok: false, refusal: 'party_too_large' };
  }
  const now = context.now.getTime();
  if (start.getTime() < now + context.minNoticeMinutes * MS_PER_MINUTE) {
    return { ok: false, refusal: 'too_soon' };
  }
  if (start.getTime() > now + context.maxDaysAhead * MS_PER_DAY) {
    return { ok: false, refusal: 'too_far' };
  }

  const matches = shiftMatches(context, start, partySize);
  if (matches.length === 0) return { ok: false, refusal: 'not_in_shift' };
  const aligned = matches.filter((match) => match.aligned);
  if (aligned.length === 0) return { ok: false, refusal: 'misaligned' };
  if (!aligned.some((match) => match.partyAllowed))
    return { ok: false, refusal: 'party_too_large' };

  const end = new Date(start.getTime() + minutes * MS_PER_MINUTE);
  const fitting = areasThatFit(context, start, end, partySize);
  const areaId = allocateArea(fitting, preference);
  if (areaId === null) {
    return { ok: false, refusal: preference.guaranteed ? 'area_unavailable' : 'full' };
  }
  return { ok: true, areaId, end };
}

export interface ReservationSlot {
  readonly startsAt: Date;
  /** Every area that could seat the party at this start, in sort order. */
  readonly areaIds: readonly string[];
}

/**
 * Every start on one local date a party of this size could book, earliest
 * first, with the areas that could seat it.
 *
 * Laid from each shift window that **opens on `date`** in steps of the
 * shift's interval — an overnight shift's small hours belong to the evening it
 * opened — through the hours engine's own `openingWindows`, so a DST week keeps
 * its wall-clock times. A start is offered exactly when {@link reservationFit}
 * with no preference accepts it.
 */
export function reservationSlots(
  context: ReservationEngineContext,
  date: CalendarDate,
  partySize: number,
): ReservationSlot[] {
  const starts = new Map<number, Date>();
  for (const shift of context.shifts) {
    const schedule = { ...EMPTY_SCHEDULE, weekly: shift.windows };
    const step = shift.intervalMinutes * MS_PER_MINUTE;
    for (const window of openingWindows(schedule, context.timezone, date, 1)) {
      for (let at = window.opensAt.getTime(); at < window.closesAt.getTime(); at += step) {
        starts.set(at, new Date(at));
      }
    }
  }
  const slots: ReservationSlot[] = [];
  for (const start of [...starts.values()].toSorted((a, b) => a.getTime() - b.getTime())) {
    const fit = reservationFit(context, start, partySize);
    if (!fit.ok) continue;
    slots.push({ startsAt: start, areaIds: areasThatFit(context, start, fit.end, partySize) });
  }
  return slots;
}

/**
 * The dates a consumer may pick, from today in the venue's zone.
 *
 * Today is read through `isoToZonedLocal` rather than `localDateOf`, because
 * `apps/mobile` draws this same picker (P94e) and `localDateOf` goes through
 * `formatToParts`, which Hermes does not dependably have (the P56 rule). The
 * two agree wherever both run — `reservations.test.ts` asserts it across zones
 * — and a zone the runtime does not know is today in UTC rather than a throw.
 */
export function reservationDates(
  timezone: string,
  now: Date,
  maxDaysAhead: number,
): CalendarDate[] {
  const iso = now.toISOString();
  const today: CalendarDate = isoToZonedLocal(iso, timezone)?.date ?? iso.slice(0, 10);
  return Array.from({ length: maxDaysAhead + 1 }, (_, offset) => addCalendarDays(today, offset));
}

/*
 * ---------------------------------------------------------------------------
 * Lifecycle
 * ---------------------------------------------------------------------------
 */

export const RESERVATION_STATUSES = [
  'held',
  'confirmed',
  'arrived',
  'seated',
  'completed',
  'cancelled',
  'no_show',
  'expired',
] as const;
export const ReservationStatusSchema = z.enum(RESERVATION_STATUSES);
export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;

/** The statuses that hold covers — `held` only while its hold has not run out. */
export const HOLDING_RESERVATION_STATUSES = [
  'held',
  'confirmed',
  'arrived',
  'seated',
] as const satisfies readonly ReservationStatus[];

/** A reservation still ahead of the guest: what counts toward `maxUpcomingPerUser`. */
export const UPCOMING_RESERVATION_STATUSES = [
  'confirmed',
  'arrived',
] as const satisfies readonly ReservationStatus[];

const RESERVATION_TRANSITIONS: Readonly<Record<ReservationStatus, readonly ReservationStatus[]>> = {
  held: ['confirmed', 'expired', 'cancelled'],
  confirmed: ['arrived', 'seated', 'cancelled', 'no_show'],
  arrived: ['seated', 'cancelled', 'no_show'],
  seated: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
  expired: [],
};

export function canTransitionReservation(from: ReservationStatus, to: ReservationStatus): boolean {
  return RESERVATION_TRANSITIONS[from].includes(to);
}

/** A reservation that may still be changed by its guest. */
export function isModifiableReservation(status: ReservationStatus): boolean {
  return status === 'confirmed';
}

/** What the front of house does to a booking (feature map §22 "no-show tracking"). */
export const RESERVATION_HOST_ACTIONS = [
  'arrive',
  'seat',
  'complete',
  'no_show',
  'cancel',
] as const;
export const ReservationHostActionNameSchema = z.enum(RESERVATION_HOST_ACTIONS);
export type ReservationHostActionName = z.infer<typeof ReservationHostActionNameSchema>;

export const RESERVATION_HOST_ACTION_STATUS: Readonly<
  Record<ReservationHostActionName, ReservationStatus>
> = {
  arrive: 'arrived',
  seat: 'seated',
  complete: 'completed',
  no_show: 'no_show',
  cancel: 'cancelled',
};

export const RESERVATION_CANCELLERS = ['guest', 'business', 'system'] as const;
export type ReservationCanceller = (typeof RESERVATION_CANCELLERS)[number];

/**
 * Where a reservation came from (feature map §22 "booking links", "social
 * booking", partner APIs). `phone` is P99b's Host mode: the AI receptionist
 * booked it on a call, on the caller's number (feature map §23).
 */
export const RESERVATION_SOURCES = ['app', 'link', 'host', 'kiosk', 'partner', 'phone'] as const;
export const ReservationSourceSchema = z.enum(RESERVATION_SOURCES);
export type ReservationSource = z.infer<typeof ReservationSourceSchema>;

/*
 * ---------------------------------------------------------------------------
 * Policy
 * ---------------------------------------------------------------------------
 */

/** Must this party hold a card before its table is confirmed? */
export function cardRequiredFor(policy: CancellationPolicy, partySize: number): boolean {
  switch (policy.cardRequired) {
    case 'always':
      return true;
    case 'from_party':
      return partySize >= (policy.cardRequiredFromParty ?? Number.POSITIVE_INFINITY);
    default:
      return false;
  }
}

export interface PolicyCharge {
  /** Inside the free-cancellation window (or a no-show). */
  readonly late: boolean;
  /** Minor units owed under the policy; recorded, never charged (q537). */
  readonly feeMinor: number;
  readonly currency: string | null;
}

/** What a guest's cancellation costs under the policy fixed on the booking. */
export function cancellationCharge(
  policy: CancellationPolicy,
  partySize: number,
  startsAt: Date,
  now: Date,
): PolicyCharge {
  const late = now.getTime() > startsAt.getTime() - policy.freeCancelMinutes * MS_PER_MINUTE;
  const feeMinor = late ? policy.lateCancelFeeMinorPerPerson * partySize : 0;
  return { late, feeMinor, currency: feeMinor > 0 ? policy.currency : null };
}

/** What a no-show costs under the policy fixed on the booking. */
export function noShowCharge(policy: CancellationPolicy, partySize: number): PolicyCharge {
  const feeMinor = policy.noShowFeeMinorPerPerson * partySize;
  return { late: true, feeMinor, currency: feeMinor > 0 ? policy.currency : null };
}

/** May the front of house mark this booking a no-show yet? Only once the grace after the start has passed. */
export function noShowAllowed(startsAt: Date, now: Date, graceMinutes: number): boolean {
  return now.getTime() >= startsAt.getTime() + graceMinutes * MS_PER_MINUTE;
}

/*
 * ---------------------------------------------------------------------------
 * Confirmation codes and booking links
 * ---------------------------------------------------------------------------
 */

/** No 0/O, 1/I/L: a code read off a phone at a kiosk. */
export const RESERVATION_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const RESERVATION_CODE_LENGTH = 6;

/** Forgives case, spaces and dashes; answers null for anything that cannot be a code. */
export function normaliseReservationCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/gu, '');
  if (code.length !== RESERVATION_CODE_LENGTH) return null;
  for (const character of code) if (!RESERVATION_CODE_ALPHABET.includes(character)) return null;
  return code;
}

/** Where a booking link is posted (feature map §22 "booking links, Google/Apple Maps/social booking"). */
export const BOOKING_LINK_SOURCES = [
  'website',
  'google',
  'apple_maps',
  'instagram',
  'facebook',
  'tiktok',
  'email',
  'other',
] as const;
export const BookingLinkSourceSchema = z.enum(BOOKING_LINK_SOURCES);
export type BookingLinkSource = z.infer<typeof BookingLinkSourceSchema>;

/** A link code: URL-safe, ten characters. */
export const BookingLinkCodeSchema = z.string().regex(/^[A-Za-z0-9]{10}$/u);

export const BookingLinkWriteSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    source: BookingLinkSourceSchema,
  })
  .strict();
export type BookingLinkWrite = z.infer<typeof BookingLinkWriteSchema>;

export const BookingLinkSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    code: BookingLinkCodeSchema,
    label: z.string(),
    source: BookingLinkSourceSchema,
    active: z.boolean(),
    reservations: z.int().min(0),
    /**
     * The absolute URL a restaurant posts — on its website, its map listing or
     * its social profile.
     *
     * Answered by the API rather than built by the dashboard, because the
     * consumer origin is already a config row (`notification.web_base_url`)
     * and it is the origin every reservation SMS links to. A
     * `NEXT_PUBLIC_*` twin in `apps/business` would be a second source of
     * truth for one origin, and the first deployment to move would have the
     * texted link and the copied link pointing at different places.
     */
    url: z.url(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type BookingLink = z.infer<typeof BookingLinkSchema>;

/** What a public link resolves to — enough to open the business's Reserve page. */
export const BookingLinkTargetSchema = z
  .object({
    businessId: IdSchema,
    businessName: z.string(),
    label: z.string(),
    code: BookingLinkCodeSchema,
  })
  .strict();
export type BookingLinkTarget = z.infer<typeof BookingLinkTargetSchema>;

/*
 * ---------------------------------------------------------------------------
 * Requests
 * ---------------------------------------------------------------------------
 */

export const ReservationHoldRequestSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    partySize: z.int().min(1).max(RESERVATION_PARTY_CEILING),
    areaId: IdSchema.nullable().default(null),
    guaranteeArea: z.boolean().default(false),
    linkCode: BookingLinkCodeSchema.nullable().default(null),
  })
  .strict()
  .refine((request) => !request.guaranteeArea || request.areaId !== null, {
    path: ['areaId'],
    message: 'Choose the area you want guaranteed.',
  });
export type ReservationHoldRequest = z.infer<typeof ReservationHoldRequestSchema>;

const GuestDetailsShape = {
  guestName: z.string().trim().min(1).max(80),
  phone: PhoneNumberSchema,
  email: z.email().max(254).nullable().default(null),
  specialRequests: z.string().trim().min(1).max(500).nullable().default(null),
};

export const ReservationConfirmSchema = z
  .object({
    ...GuestDetailsShape,
    /** One of the guest's own saved methods, when the policy asks for a card hold. */
    paymentMethodId: IdSchema.nullable().default(null),
  })
  .strict();
export type ReservationConfirm = z.infer<typeof ReservationConfirmSchema>;

export const ReservationModifySchema = z
  .object({
    startsAt: IsoDateTimeSchema.optional(),
    partySize: z.int().min(1).max(RESERVATION_PARTY_CEILING).optional(),
    areaId: IdSchema.nullable().optional(),
    guaranteeArea: z.boolean().optional(),
    specialRequests: z.string().trim().min(1).max(500).nullable().optional(),
  })
  .strict()
  .refine((request) => Object.values(request).some((value) => value !== undefined), {
    message: 'Say what should change.',
  });
export type ReservationModify = z.infer<typeof ReservationModifySchema>;

/** A booking the front of house takes by phone or at the door. */
export const HostReservationCreateSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    partySize: z.int().min(1).max(RESERVATION_PARTY_CEILING),
    areaId: IdSchema.nullable().default(null),
    guaranteeArea: z.boolean().default(false),
    guestName: GuestDetailsShape.guestName,
    phone: PhoneNumberSchema.nullable().default(null),
    email: GuestDetailsShape.email,
    specialRequests: GuestDetailsShape.specialRequests,
  })
  .strict();
export type HostReservationCreate = z.infer<typeof HostReservationCreateSchema>;

export const ReservationHostActionSchema = z
  .object({
    action: ReservationHostActionNameSchema,
    note: z.string().trim().min(1).max(300).nullable().default(null),
  })
  .strict();
export type ReservationHostAction = z.infer<typeof ReservationHostActionSchema>;

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

/** What the consumer's Reserve page is drawn from. */
export const ReservationOptionsSchema = z
  .object({
    businessId: IdSchema,
    businessName: z.string(),
    accepting: z.boolean(),
    waitlistOpen: z.boolean(),
    timezone: z.string().nullable(),
    minParty: z.int(),
    maxParty: z.int(),
    maxDaysAhead: z.int(),
    holdMinutes: z.int(),
    areas: z.array(z.object({ id: IdSchema, name: z.string() }).strict()),
    policy: CancellationPolicySchema,
  })
  .strict();
export type ReservationOptions = z.infer<typeof ReservationOptionsSchema>;

/**
 * The platform figures a restaurant's own console must **explain** (P81b).
 *
 * A business narrows these; it does not set them. `reservation.booking_rules`
 * is region-scoped, so the values here are resolved for *this* listing's
 * country — which is why the console reads them per business rather than
 * holding a copy. The Super Admin's `/admin/restaurant/rules` is the wider
 * view, including the ones nobody outside JEIGER has a reason to see.
 *
 * `noShowGraceMinutes` is the one a screen acts on rather than prints: it is
 * what decides whether the book may offer "No-show" yet.
 */
export const BusinessReservationRulesSchema = z
  .object({
    bookingRules: ReservationBookingRulesSchema,
    holdMinutes: z.int().min(1),
    intervalMinutes: z.int().min(1),
    maxPartySize: z.int().min(1),
    reminderOffsetsMinutes: z.array(z.int().min(0)),
    noShowGraceMinutes: z.int().min(0),
    waitlist: z
      .object({
        maxParties: z.int().min(0),
        claimWindowMinutes: z.int().min(1),
        statusLinkHours: z.int().min(1),
      })
      .strict(),
  })
  .strict();
export type BusinessReservationRules = z.infer<typeof BusinessReservationRulesSchema>;

export const ReservationAvailabilitySchema = z
  .object({
    businessId: IdSchema,
    date: CalendarDateSchema,
    partySize: z.int(),
    timezone: z.string(),
    slots: z.array(z.object({ startsAt: IsoDateTimeSchema, areaIds: z.array(IdSchema) }).strict()),
  })
  .strict();
export type ReservationAvailability = z.infer<typeof ReservationAvailabilitySchema>;

const ReservationCoreSchema = z.object({
  id: IdSchema,
  businessId: IdSchema,
  businessName: z.string().nullable(),
  code: z.string(),
  status: ReservationStatusSchema,
  source: ReservationSourceSchema,
  startsAt: IsoDateTimeSchema,
  endsAt: IsoDateTimeSchema,
  partySize: z.int(),
  areaId: IdSchema.nullable(),
  areaName: z.string().nullable(),
  requestedAreaId: IdSchema.nullable(),
  areaGuaranteed: z.boolean(),
  guestName: z.string().nullable(),
  specialRequests: z.string().nullable(),
  holdExpiresAt: IsoDateTimeSchema.nullable(),
  cardHeld: z.boolean(),
  /** The policy fixed when the table was confirmed, or the business's current one on a hold. */
  policy: CancellationPolicySchema,
  feeDueMinor: z.int().min(0),
  feeCurrency: z.string().nullable(),
  lateCancel: z.boolean(),
  cancelledBy: z.enum(RESERVATION_CANCELLERS).nullable(),
  confirmedAt: IsoDateTimeSchema.nullable(),
  arrivedAt: IsoDateTimeSchema.nullable(),
  seatedAt: IsoDateTimeSchema.nullable(),
  closedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

/** A reservation as its guest sees it. */
export const ReservationSchema = ReservationCoreSchema.strict();
export type Reservation = z.infer<typeof ReservationSchema>;

/** The guest's record at one business — what "no-show tracking" shows the host. */
export const GuestHistorySchema = z
  .object({
    visits: z.int().min(0),
    noShows: z.int().min(0),
    lateCancels: z.int().min(0),
  })
  .strict();
export type GuestHistory = z.infer<typeof GuestHistorySchema>;

/** A reservation as the business's book shows it: the guest's contact and record added. */
export const BusinessReservationSchema = ReservationCoreSchema.extend({
  guestPhone: z.string().nullable(),
  guestEmail: z.string().nullable(),
  hasAccount: z.boolean(),
  linkId: IdSchema.nullable(),
  partnerKey: z.string().nullable(),
  hostNote: z.string().nullable(),
  /** P97b: structured requests the guest made at a kiosk check-in (`kiosk.request_options`). */
  guestRequests: z.array(z.string()),
  guestHistory: GuestHistorySchema,
}).strict();
export type BusinessReservation = z.infer<typeof BusinessReservationSchema>;
