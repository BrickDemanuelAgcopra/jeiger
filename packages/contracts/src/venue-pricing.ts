/**
 * Dynamic venue pricing — TASK-243p (`RST-6`, `RST-7`, `MON-3`; PRD §12 q1465–q1469).
 *
 * The owner (2026-11-27, q1465): "dynamic" means **both** time-of-day and
 * day-of-week rates (peak and off-peak, an evening rate) **and** demand-based
 * prices. Separate from the plan price books (ADR-123): this is what a venue
 * charges for its own courts and lanes, not what JEIGER sells.
 *
 * An offer (`business_venue_types`) keeps its single `unit_price_minor` — one
 * unit for one hour — and may add:
 *
 * - **rates**: days of the week (ISO, 1 = Monday … 7 = Sunday), a local window
 *   `[from, to)` in the venue's IANA zone, and a price for one unit for one hour
 *   inside it. Rates of one offer never overlap (`venueOfferPricingProblems`);
 *   a minute no rate covers is priced at `unit_price_minor`.
 * - **demand tiers** (opt-in per offer): from an occupancy share of the
 *   offer's units already held for the slot, a multiplier in basis points
 *   (10 000 = ×1). The platform clamps it between
 *   `venue.demand_multiplier_floor_bp` and `venue.demand_multiplier_max_bp`
 *   (config, never code).
 *
 * ## The rule (`venueSlotPrice`) — one function, every caller
 *
 * The hold, the venue's acceptance of a request, the facility payment, the
 * hold panel's quote and the venue's calendar all call this function, so the
 * price shown is the price charged; the answer is copied onto the booking when
 * it is held (or accepted) and never computed again for it.
 *
 * 1. **Per minute.** Each whole minute of `[start, start + durationMin)` is
 *    priced at the rate whose days and window contain the venue's local
 *    wall-clock time at that minute's start, else at the base price. A slot
 *    that spans two windows is therefore priced per minute-segment.
 * 2. **Real minutes across DST.** The local time is read from the zone's offset
 *    at each instant, so on the night clocks go forward the skipped local hour
 *    is never priced (it does not exist) and on the night they go back the
 *    repeated hour is priced twice (it is played twice). The slot's length is
 *    always its real length. The offset is re-read at every UTC quarter-hour,
 *    which is exact for every zone in use (offsets and transitions fall on
 *    quarter-hours).
 * 3. **Integer money.** `amount = round½↑( Σ minutePrice × units × multiplierBp
 *    ÷ (60 × 10 000) )`, rounded once, half up, in BigInt so nothing overflows.
 *    With no rates and no demand this is exactly `venueFacilityAmount` (the
 *    TASK-241d price), which a property test holds.
 */

import { z } from 'zod';

import type { FieldError } from './errors.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { zoneOffsetMs } from './zoned-time.js';

/** ×1 in basis points. */
export const VENUE_MULTIPLIER_ONE_BP = 10_000;
export const VENUE_RATES_MAX = 40;
export const VENUE_DEMAND_TIERS_MAX = 10;
/** A rate's price, as `unit_price_minor` is bounded (TASK-241d). */
export const VENUE_RATE_PRICE_MAX = 100_000_000;
/** A tier's multiplier may say at most ×10 (the platform clamp is usually far below). */
export const VENUE_DEMAND_MULTIPLIER_MAX_BP = 100_000;

const MINUTE_MS = 60_000;
const QUARTER_MINUTES = 15;

const FROM_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const TO_PATTERN = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/u;

/** One rate: the ISO weekdays it runs, its local `[from, to)` window and its price per unit-hour. */
export const VenueRateSchema = z
  .object({
    days: z
      .array(z.int().min(1).max(7))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, { message: 'A day is listed twice.' }),
    /** `HH:mm`, local to the venue. */
    from: z.string().regex(FROM_PATTERN),
    /** `HH:mm`, local to the venue; `24:00` for the end of the day. */
    to: z.string().regex(TO_PATTERN),
    priceMinor: z.int().min(0).max(VENUE_RATE_PRICE_MAX),
  })
  .strict();
export type VenueRate = z.infer<typeof VenueRateSchema>;

/** One demand tier: from this share of the offer's units held for the slot, this multiplier. */
export const VenueDemandTierSchema = z
  .object({
    fromOccupancyPct: z.int().min(0).max(100),
    multiplierBp: z.int().min(1).max(VENUE_DEMAND_MULTIPLIER_MAX_BP),
  })
  .strict();
export type VenueDemandTier = z.infer<typeof VenueDemandTierSchema>;

/** `PUT /businesses/:id/venue-pricing/:venueTypeId`. `demand: null` turns demand pricing off. */
export const VenueOfferPricingWriteSchema = z
  .object({
    rates: z.array(VenueRateSchema).max(VENUE_RATES_MAX),
    demand: z
      .object({ tiers: z.array(VenueDemandTierSchema).min(1).max(VENUE_DEMAND_TIERS_MAX) })
      .strict()
      .nullable(),
  })
  .strict();
export type VenueOfferPricingWrite = z.infer<typeof VenueOfferPricingWriteSchema>;

/** `GET|PUT /businesses/:id/venue-pricing/:venueTypeId`: the offer's pricing as saved. */
export const VenueOfferPricingSchema = VenueOfferPricingWriteSchema.extend({
  venueTypeId: IdSchema,
  /** The offer's single price, which every minute no rate covers is charged. */
  unitPriceMinor: z.int().min(0).nullable(),
  /** The venue's pricing currency; `null` until it states one. */
  currency: z.string().length(3).nullable(),
  /** The zone the windows are read in (the listing's); `null` until it states one. */
  timezone: z.string().nullable(),
  /** The platform clamp on a demand multiplier, from config. */
  demandFloorBp: z.int().min(1),
  demandMaxBp: z.int().min(1),
}).strict();
export type VenueOfferPricing = z.infer<typeof VenueOfferPricingSchema>;

/** One run of minutes at one price, as the quote and the booking's copy list them. */
export const VenuePriceSegmentSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    minutes: z.int().min(1),
    /** One unit for one hour, before any demand multiplier. */
    priceMinor: z.int().min(0),
  })
  .strict();
export type VenuePriceSegment = z.infer<typeof VenuePriceSegmentSchema>;

/**
 * What a slot costs (the hold panel's quote, the booking's copy): the amount for
 * `units` over `durationMin`, its segments and the demand multiplier applied.
 * `locked`: copied onto a held or accepted booking — this is what is charged.
 * `demand`: the offer prices by demand, so an unheld quote may change until held.
 */
export const VenueSlotQuoteSchema = z
  .object({
    amountMinor: z.int().min(0),
    currency: z.string().length(3),
    units: z.int().min(1),
    durationMin: z.int().min(1),
    segments: z.array(VenuePriceSegmentSchema),
    multiplierBp: z.int().min(1),
    demand: z.boolean(),
    locked: z.boolean(),
  })
  .strict();
export type VenueSlotQuote = z.infer<typeof VenueSlotQuoteSchema>;

/* ----------------------------------------------------------------- the rule */

/** `HH:mm` (or `24:00`) as minutes after local midnight. */
export function venueRateMinute(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

/**
 * The share of `total` units already held, in basis points, rounded down — the
 * occupancy a demand tier is chosen by. `0` when the offer has no units.
 */
export function venueOccupancyBp(taken: number, total: number): number {
  if (total <= 0) return 0;
  const clamped = Math.min(Math.max(taken, 0), total);
  return Math.floor((clamped * VENUE_MULTIPLIER_ONE_BP) / total);
}

/**
 * The demand multiplier for an occupancy: the tier with the highest threshold
 * at or below it (×1 below every tier), clamped to `[floorBp, maxBp]` — where a
 * floor above the max yields the max.
 */
export function venueDemandMultiplierBp(
  tiers: readonly VenueDemandTier[],
  occupancyBp: number,
  floorBp: number,
  maxBp: number,
): number {
  let chosen: VenueDemandTier | undefined;
  for (const tier of tiers) {
    if (tier.fromOccupancyPct * 100 > occupancyBp) continue;
    if (chosen === undefined || tier.fromOccupancyPct >= chosen.fromOccupancyPct) chosen = tier;
  }
  const raw = chosen?.multiplierBp ?? VENUE_MULTIPLIER_ONE_BP;
  return Math.min(maxBp, Math.max(floorBp, raw));
}

/** The price per unit-hour of the minute whose local wall-clock reading is `localMs`. */
function minutePrice(rates: readonly VenueRate[], baseMinor: number, localMs: number): number {
  const local = new Date(localMs);
  const weekday = local.getUTCDay();
  const isoDay = weekday === 0 ? 7 : weekday;
  const minuteOfDay = local.getUTCHours() * 60 + local.getUTCMinutes();
  for (const rate of rates) {
    if (!rate.days.includes(isoDay)) continue;
    if (minuteOfDay >= venueRateMinute(rate.from) && minuteOfDay < venueRateMinute(rate.to)) {
      return rate.priceMinor;
    }
  }
  return baseMinor;
}

export interface VenueSlotPriceInput {
  /** The offer's `unit_price_minor`: one unit for one hour where no rate applies. */
  readonly baseMinor: number;
  readonly rates: readonly VenueRate[];
  /** The venue's IANA zone; the windows are read in it. */
  readonly timeZone: string;
  readonly start: Date;
  readonly durationMin: number;
  readonly units: number;
  /** `null`: the offer does not price by demand (×1). */
  readonly demand: {
    readonly tiers: readonly VenueDemandTier[];
    readonly occupancyBp: number;
    readonly floorBp: number;
    readonly maxBp: number;
  } | null;
}

export interface VenueSlotPrice {
  readonly amountMinor: number;
  readonly segments: readonly VenuePriceSegment[];
  readonly multiplierBp: number;
}

/** What a slot costs — see the header for the rule. */
export function venueSlotPrice(input: VenueSlotPriceInput): VenueSlotPrice {
  const minutes = Math.max(0, Math.floor(input.durationMin));
  const units = Math.max(0, Math.floor(input.units));
  const multiplierBp =
    input.demand === null
      ? VENUE_MULTIPLIER_ONE_BP
      : venueDemandMultiplierBp(
          input.demand.tiers,
          input.demand.occupancyBp,
          input.demand.floorBp,
          input.demand.maxBp,
        );
  const startMs = Math.floor(input.start.getTime() / MINUTE_MS) * MINUTE_MS;
  const segments: VenuePriceSegment[] = [];
  let sum = 0n;
  let offset = 0;
  for (let index = 0; index < minutes; index += 1) {
    const instant = startMs + index * MINUTE_MS;
    if (index === 0 || (instant / MINUTE_MS) % QUARTER_MINUTES === 0) {
      offset = input.rates.length === 0 ? 0 : zoneOffsetMs(instant, input.timeZone);
    }
    const price =
      input.rates.length === 0
        ? input.baseMinor
        : minutePrice(input.rates, input.baseMinor, instant + offset);
    sum += BigInt(price);
    const last = segments.at(-1);
    if (last?.priceMinor === price) {
      segments[segments.length - 1] = { ...last, minutes: last.minutes + 1 };
    } else {
      segments.push({ startsAt: new Date(instant).toISOString(), minutes: 1, priceMinor: price });
    }
  }
  const numerator = sum * BigInt(units) * BigInt(multiplierBp);
  const denominator = BigInt(60 * VENUE_MULTIPLIER_ONE_BP);
  const amount = (numerator + denominator / 2n) / denominator;
  return { amountMinor: Number(amount), segments, multiplierBp };
}

/* ------------------------------------------------------------- validation */

/**
 * What is wrong with an offer's pricing beyond its shape: a window that ends
 * before it starts, two rates covering one minute of one day, two tiers at one
 * threshold. Each problem names its field.
 */
export function venueOfferPricingProblems(write: VenueOfferPricingWrite): FieldError[] {
  const problems: FieldError[] = [];
  write.rates.forEach((rate, index) => {
    if (venueRateMinute(rate.to) <= venueRateMinute(rate.from)) {
      problems.push({
        path: `rates.${index}.to`,
        code: 'window',
        message: 'A rate must end after it starts, on the same day.',
      });
    }
  });
  for (let index = 0; index < write.rates.length; index += 1) {
    const rate = write.rates[index];
    if (rate === undefined) continue;
    for (let other = 0; other < index; other += 1) {
      const earlier = write.rates[other];
      if (earlier === undefined) continue;
      const sharesDay = rate.days.some((day) => earlier.days.includes(day));
      const overlaps =
        venueRateMinute(rate.from) < venueRateMinute(earlier.to) &&
        venueRateMinute(earlier.from) < venueRateMinute(rate.to);
      if (sharesDay && overlaps) {
        problems.push({
          path: `rates.${index}.from`,
          code: 'overlap',
          message: `This rate overlaps rate ${other + 1} on a day they share.`,
        });
        break;
      }
    }
  }
  const thresholds = (write.demand?.tiers ?? []).map((tier) => tier.fromOccupancyPct);
  thresholds.forEach((threshold, index) => {
    if (thresholds.indexOf(threshold) !== index) {
      problems.push({
        path: `demand.tiers.${index}.fromOccupancyPct`,
        code: 'duplicate',
        message: 'Two tiers start at the same occupancy.',
      });
    }
  });
  return problems;
}
