/**
 * Dynamic venue pricing, the booking half — TASK-243p (`RST-6`, `RST-7`,
 * `MON-3`; PRD §12 q1465–q1469).
 *
 * Every price a booking of an hourly offer is quoted, held at, accepted at or
 * charged comes from one contracts rule (`venueSlotPrice`), handed the offer's
 * terms (`VenuePricingService.termsFor`) and, for demand, the slot's occupancy:
 * the share of the offer's active units that are already held for the slot —
 * cells held under the exclusion constraint, the booking itself excluded,
 * read under the venue lock by the hold and the acceptance (never from a
 * client).
 *
 * The answer is **copied onto the booking** (`venue_booking_prices`) inside the
 * transaction that takes its units, and the facility payment reads the copy —
 * so the price is never computed again for that booking, whatever the venue
 * edits afterwards. A booking whose copy is missing (taken before the flag was
 * on, or a capacity-only venue with no units) is copied when its payment opens,
 * by the same rule with no demand.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  freeVenueUnits,
  venueOccupancyBp,
  venuePricedUnits,
  venueSlotPrice,
  VenuePriceSegmentSchema,
  type VenueCellHold,
  type VenuePriceSegment,
  type VenueSlotQuote,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { z } from 'zod';

import {
  VenuePricingService,
  type VenuePricingTerms,
} from '../business/venue/venue-pricing.service.js';
import type { VenueUnitFacts } from '../business/venue/venue-units.service.js';

const MS_PER_MINUTE = 60_000;
const SegmentsSchema = z.array(VenuePriceSegmentSchema);

interface PriceRow {
  booking_id: string;
  units: number;
  duration_min: number;
  base_price_minor: string | number;
  amount_minor: string | number;
  multiplier_bp: number;
  demand: boolean;
  segments: unknown;
  currency: string;
}

/** A booking's copied price, as the payment and the views read it. */
export interface VenueBookingPrice {
  readonly quote: VenueSlotQuote;
  readonly baseMinor: number;
  readonly cancelCutoffHours: number | null;
}

/** Was this price anything but units × hours × the single price? */
export function venuePriceIsDynamic(price: {
  readonly baseMinor: number;
  readonly quote: Pick<VenueSlotQuote, 'segments' | 'multiplierBp'>;
}): boolean {
  return (
    price.quote.multiplierBp !== 10_000 ||
    price.quote.segments.some((segment) => segment.priceMinor !== price.baseMinor)
  );
}

/** A slot's length in whole minutes, as the facility payment counts it. */
export function venueSlotMinutes(slot: { readonly start: Date; readonly end: Date }): number {
  return Math.max(1, Math.round((slot.end.getTime() - slot.start.getTime()) / MS_PER_MINUTE));
}

@Injectable()
export class VenueBookingPriceService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly pricing: VenuePricingService,
  ) {}

  /** The offer's terms, or `undefined` when the flag is off or the offer is unpriced. */
  async termsFor(businessId: string, venueTypeId: string): Promise<VenuePricingTerms | undefined> {
    return this.pricing.termsFor(businessId, venueTypeId);
  }

  /**
   * The price of `chosen` units over `slot`, with the occupancy of the offer's
   * `units` read from `holds` (the live cell holds over the held slot, this
   * booking's own excluded by the caller). `locked` says whether it is a copy.
   */
  price(
    terms: VenuePricingTerms,
    input: {
      readonly slot: { readonly start: Date; readonly end: Date };
      readonly cellSlot: { readonly start: Date; readonly end: Date };
      readonly units: readonly VenueUnitFacts[];
      readonly chosenIds: readonly string[];
      readonly holds: readonly VenueCellHold[];
    },
    locked: boolean,
  ): { readonly quote: VenueSlotQuote; readonly occupancyBp: number | null } {
    const priced = Math.max(
      1,
      input.units.length === 0
        ? input.chosenIds.length
        : venuePricedUnits(input.chosenIds, input.units),
    );
    const occupancyBp =
      terms.demandTiers === null || input.units.length === 0
        ? null
        : venueOccupancyBp(
            input.units.length - freeVenueUnits(input.units, input.holds, input.cellSlot).length,
            input.units.length,
          );
    return { quote: this.quote(terms, input.slot, priced, occupancyBp, locked), occupancyBp };
  }

  /** The rule itself, for a number of priced units and an occupancy (`null`: no demand). */
  quote(
    terms: VenuePricingTerms,
    slot: { readonly start: Date; readonly end: Date },
    units: number,
    occupancyBp: number | null,
    locked: boolean,
  ): VenueSlotQuote {
    const durationMin = venueSlotMinutes(slot);
    const answer = venueSlotPrice({
      baseMinor: terms.baseMinor,
      rates: terms.rates,
      timeZone: terms.timeZone,
      start: slot.start,
      durationMin,
      units,
      demand:
        terms.demandTiers === null || occupancyBp === null
          ? null
          : {
              tiers: terms.demandTiers,
              occupancyBp,
              floorBp: terms.floorBp,
              maxBp: terms.maxBp,
            },
    });
    return {
      amountMinor: answer.amountMinor,
      currency: terms.currency,
      units: Math.max(1, units),
      durationMin,
      segments: [...answer.segments],
      multiplierBp: answer.multiplierBp,
      demand: terms.demandTiers !== null,
      locked,
    };
  }

  /** Copy the price onto the booking — once (a second copy for it is ignored). */
  async copy(
    booking: { readonly id: string; readonly businessId: string },
    terms: VenuePricingTerms,
    quote: VenueSlotQuote,
    occupancyBp: number | null,
    manager?: EntityManager,
  ): Promise<void> {
    await (manager ?? this.dataSource.manager).query(
      `INSERT INTO venue_booking_prices
         (booking_id, business_id, units, duration_min, base_price_minor, amount_minor,
          multiplier_bp, occupancy_bp, demand, segments, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
       ON CONFLICT (booking_id) DO NOTHING`,
      [
        booking.id,
        booking.businessId,
        quote.units,
        quote.durationMin,
        terms.baseMinor,
        quote.amountMinor,
        quote.multiplierBp,
        occupancyBp,
        quote.demand,
        JSON.stringify(quote.segments),
        quote.currency,
      ],
    );
  }

  /** The price copied onto a booking, or `null`. */
  async copyOf(bookingId: string): Promise<VenueBookingPrice | null> {
    return (await this.copiesOf([bookingId])).get(bookingId) ?? null;
  }

  /** The copies of several bookings (the calendar), one query. */
  async copiesOf(bookingIds: readonly string[]): Promise<Map<string, VenueBookingPrice>> {
    const out = new Map<string, VenueBookingPrice>();
    if (bookingIds.length === 0) return out;
    const rows = await this.dataSource.query<PriceRow[]>(
      `SELECT booking_id, units, duration_min, base_price_minor, amount_minor, multiplier_bp,
              demand, segments, currency
         FROM venue_booking_prices WHERE booking_id = ANY($1::uuid[])`,
      [[...bookingIds]],
    );
    for (const row of rows) {
      const segments = SegmentsSchema.safeParse(row.segments);
      const list: VenuePriceSegment[] = segments.success ? segments.data : [];
      out.set(row.booking_id, {
        baseMinor: Number(row.base_price_minor),
        cancelCutoffHours: null,
        quote: {
          amountMinor: Number(row.amount_minor),
          currency: row.currency.trim(),
          units: Number(row.units),
          durationMin: Number(row.duration_min),
          segments: list,
          multiplierBp: Number(row.multiplier_bp),
          demand: row.demand,
          locked: true,
        },
      });
    }
    return out;
  }
}
