/**
 * Dynamic venue pricing, the owner's half — TASK-243p (`RST-6`, `RST-7`,
 * `MON-3`; PRD §12 q1465–q1469).
 *
 * An offer's day-and-time rates and, opted in, its demand tiers
 * (`venue_offer_pricing`), edited from the dashboard's venue page
 * (`permission.business.edit`). The booking half — pricing a hold, an
 * acceptance and a payment by the one contracts rule, and copying the price onto
 * the booking — lives in `modules/restaurant` and reads the terms through
 * `termsFor`.
 *
 * Behind `venue_dynamic_pricing`, asked here: the routes carry no `@Requires()`
 * (the offer itself was the `venue.book` write, and a rate sells nothing a plan
 * sells). The clamp on a demand multiplier is config
 * (`venue.demand_multiplier_floor_bp`, `venue.demand_multiplier_max_bp`).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  eventZone,
  isTimeZone,
  venueBookingModelOf,
  venueOfferPricingProblems,
  VenueDemandTierSchema,
  VenueRateSchema,
  type VenueDemandTier,
  type VenueOfferPricing,
  type VenueOfferPricingWrite,
  type VenueRate,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { VenueTypeService } from '../../taxonomy/venue-types/venue-type.service.js';
import { BusinessStore } from '../business.store.js';
import { VenueOfferProblemsError } from './venue-offers.service.js';
import { VenueRejectedError } from './venue-rejected.error.js';

interface PricingRow {
  rates: unknown;
  demand_tiers: unknown;
}

const RatesSchema = z.array(VenueRateSchema);
const TiersSchema = z.array(VenueDemandTierSchema);

/** What the booking half prices a slot with: every input `venueSlotPrice` takes but the slot. */
export interface VenuePricingTerms {
  /** The offer's `unit_price_minor`. */
  readonly baseMinor: number;
  readonly currency: string;
  readonly cancelCutoffHours: number | null;
  /** The listing's zone, or UTC when it states none. */
  readonly timeZone: string;
  readonly rates: readonly VenueRate[];
  /** `null`: the offer does not price by demand. */
  readonly demandTiers: readonly VenueDemandTier[] | null;
  readonly floorBp: number;
  readonly maxBp: number;
}

@Injectable()
export class VenuePricingService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly types: VenueTypeService,
  ) {}

  /** The dashboard's read. */
  async view(businessId: string, venueTypeId: string): Promise<VenueOfferPricing> {
    await this.assertOpen();
    const offer = await this.offerOf(businessId, venueTypeId);
    const [saved, business, floorBp, maxBp] = await Promise.all([
      this.read(businessId, venueTypeId),
      this.store.findById(businessId),
      this.config.get('venue.demand_multiplier_floor_bp'),
      this.config.get('venue.demand_multiplier_max_bp'),
    ]);
    return {
      venueTypeId,
      rates: [...saved.rates],
      demand: saved.demandTiers === null ? null : { tiers: [...saved.demandTiers] },
      unitPriceMinor: offer.unitPriceMinor,
      currency: currencyOf(business?.venuePricing),
      timezone: business?.timezone ?? null,
      demandFloorBp: floorBp,
      demandMaxBp: maxBp,
    };
  }

  /** Replace the offer's rates and demand tiers. Bookings keep the price they copied. */
  async put(
    businessId: string,
    venueTypeId: string,
    write: VenueOfferPricingWrite,
    actorId: string,
  ): Promise<VenueOfferPricing> {
    await this.assertOpen();
    const offer = await this.offerOf(businessId, venueTypeId);
    const problems = venueOfferPricingProblems(write);
    const priced = write.rates.length > 0 || write.demand !== null;
    if (priced && offer.unitPriceMinor === null) {
      problems.push({
        path: 'rates',
        code: 'no_price',
        message:
          'Give the offer its price per unit-hour first: every minute no rate covers costs it.',
      });
    }
    if (priced && offer.bookingModel !== 'exclusive') {
      problems.push({
        path: 'rates',
        code: 'not_hourly',
        message: 'Tee times are priced per player on the tee sheet, not by the hour.',
      });
    }
    if (write.rates.length > 0) {
      const business = await this.store.findById(businessId);
      const zone = business?.timezone ?? null;
      if (zone === null || !isTimeZone(zone)) {
        problems.push({
          path: 'rates',
          code: 'no_timezone',
          message: 'Set the listing’s time zone first: the rates’ hours are read in it.',
        });
      }
    }
    if (problems.length > 0) throw new VenueOfferProblemsError(problems);

    await this.dataSource.query(
      `INSERT INTO venue_offer_pricing (business_id, venue_type_id, rates, demand_tiers, updated_by)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
       ON CONFLICT (business_id, venue_type_id) DO UPDATE
         SET rates = EXCLUDED.rates, demand_tiers = EXCLUDED.demand_tiers,
             updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [
        businessId,
        venueTypeId,
        JSON.stringify(write.rates),
        write.demand === null ? null : JSON.stringify(write.demand.tiers),
        actorId,
      ],
    );
    return this.view(businessId, venueTypeId);
  }

  /**
   * What a slot of this offer is priced with, or `undefined` when the flag is
   * off, the offer is not offered or has no price, or the venue states no
   * currency — the booking is then priced as before TASK-243p.
   */
  async termsFor(businessId: string, venueTypeId: string): Promise<VenuePricingTerms | undefined> {
    if (!(await this.flags.isOn('venue_dynamic_pricing'))) return undefined;
    const rows = await this.dataSource.query<
      { unit_price_minor: string | number | null; cancel_cutoff_hours: number | null }[]
    >(
      `SELECT unit_price_minor, cancel_cutoff_hours
         FROM business_venue_types WHERE business_id = $1 AND venue_type_id = $2`,
      [businessId, venueTypeId],
    );
    const offer = rows[0];
    if (offer?.unit_price_minor == null) return undefined;
    const business = await this.store.findById(businessId);
    const currency = currencyOf(business?.venuePricing);
    if (currency === null) return undefined;
    const [saved, floorBp, maxBp] = await Promise.all([
      this.read(businessId, venueTypeId),
      this.config.get('venue.demand_multiplier_floor_bp'),
      this.config.get('venue.demand_multiplier_max_bp'),
    ]);
    return {
      baseMinor: Number(offer.unit_price_minor),
      currency,
      cancelCutoffHours: offer.cancel_cutoff_hours,
      timeZone: eventZone(business?.timezone ?? null),
      rates: saved.rates,
      demandTiers: saved.demandTiers,
      floorBp,
      maxBp,
    };
  }

  /*
   * ---------------------------------------------------------------- private
   */

  /** The saved rates and tiers; a row that no longer parses prices as none (never a guess). */
  private async read(
    businessId: string,
    venueTypeId: string,
  ): Promise<{
    readonly rates: readonly VenueRate[];
    readonly demandTiers: readonly VenueDemandTier[] | null;
  }> {
    const rows = await this.dataSource.query<PricingRow[]>(
      `SELECT rates, demand_tiers FROM venue_offer_pricing
        WHERE business_id = $1 AND venue_type_id = $2`,
      [businessId, venueTypeId],
    );
    const row = rows[0];
    if (row === undefined) return { rates: [], demandTiers: null };
    const rates = RatesSchema.safeParse(row.rates);
    const tiers = row.demand_tiers === null ? null : TiersSchema.safeParse(row.demand_tiers);
    return {
      rates: rates.success ? rates.data : [],
      demandTiers: tiers === null || !tiers.success ? null : tiers.data,
    };
  }

  private async assertOpen(): Promise<void> {
    if (!(await this.flags.isOn('venue_dynamic_pricing'))) {
      throw new VenueRejectedError('invalid', 'Pricing by day, time and demand is not open yet.');
    }
  }

  /** The offer's single price and booking model; 404 when the listing does not offer the type. */
  private async offerOf(
    businessId: string,
    venueTypeId: string,
  ): Promise<{ readonly unitPriceMinor: number | null; readonly bookingModel: string }> {
    const [rows, type] = await Promise.all([
      this.dataSource.query<{ unit_price_minor: string | number | null }[]>(
        `SELECT unit_price_minor FROM business_venue_types
          WHERE business_id = $1 AND venue_type_id = $2`,
        [businessId, venueTypeId],
      ),
      this.types.get(venueTypeId),
    ]);
    const row = rows[0];
    if (row === undefined) {
      throw new VenueRejectedError('not_found', 'This listing does not offer that venue type.');
    }
    return {
      unitPriceMinor: row.unit_price_minor === null ? null : Number(row.unit_price_minor),
      bookingModel: type === undefined ? 'exclusive' : venueBookingModelOf(type),
    };
  }
}

function currencyOf(venuePricing: unknown): string | null {
  const currency = (venuePricing as { currency?: unknown } | null | undefined)?.currency;
  return typeof currency === 'string' && currency.length === 3 ? currency : null;
}
