/**
 * A venue offer's availability calendar — TASK-280 (`EVT-25`; PRD §12 q1493,
 * PDD §8.5d).
 *
 * Reads what the venue declared (its zone, availability or opening hours,
 * notice and booking window), the offer's active units and lane rules, and
 * every live cell hold over the window — once — and hands them to the pure
 * `venueCalendarDays`, whose free test is the hold's own `pickVenueUnits`.
 *
 * `undefined` (a 404 at the route) while `venue_availability_calendar` is off,
 * for a type the venue does not offer, one booked on the venue's own site, a
 * `places` type (a golf course keeps its tee times, `RST-7`) and a listing with
 * no zone.
 *
 * TASK-284/285 (PRD §12 q1498): each slot carries one unit's price — by the
 * one price rule (`venueSlotPrice`) where `venue_dynamic_pricing` prices the
 * offer, else the offer's single price × the slot's hours — each unit its
 * described sports, indoor and tier, and the response the venue's booking
 * window, so a month view stops where the venue does. A price shown here is a
 * quote: the hold copies the one it charges.
 */

import { Injectable } from '@nestjs/common';
import {
  venueCalendarDays,
  venueFacilityAmount,
  venueHoldSlot,
  venueUnitsNeeded,
  VENUE_CALENDAR_SLOT_DAYS_MAX,
  type CalendarDate,
  type VenueCalendarAvailability,
  type VenueCalendarDay,
  type VenueCellHold,
} from '@jeiger/contracts';

import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import { VenueUnitsService } from '../business/venue/venue-units.service.js';
import { VenueService } from '../business/venue/venue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { FlagsService } from '../flags/flags.service.js';
import { VenueBookingPriceService } from './venue-booking-price.service.js';
import { VenueBookingStore } from './venue-booking.store.js';
import type { VenueUnitFacts } from '../business/venue/venue-units.service.js';
import type { VenuePricingTerms } from '../business/venue/venue-pricing.service.js';

const MS_PER_DAY = 86_400_000;

export interface VenueCalendarRequest {
  /** The offer by id, or (TASK-281) by its type's key — exactly one. */
  readonly venueTypeId?: string;
  readonly venueTypeKey?: string;
  readonly from: CalendarDate;
  readonly days: number;
  readonly durationMin: number;
  readonly units: number;
  readonly partySize?: number;
}

@Injectable()
export class VenueAvailabilityService {
  constructor(
    private readonly venues: VenueService,
    private readonly offers: VenueOffersService,
    private readonly units: VenueUnitsService,
    private readonly store: VenueBookingStore,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly prices: VenueBookingPriceService,
  ) {}

  async calendar(
    businessId: string,
    request: VenueCalendarRequest,
    now: Date = new Date(),
  ): Promise<VenueCalendarAvailability | undefined> {
    if (!(await this.flags.isOn('venue_availability_calendar'))) return undefined;
    const summaries = (await this.offers.summariesFor([businessId])).get(businessId) ?? [];
    const summary = summaries.find((candidate) =>
      request.venueTypeId === undefined
        ? candidate.key === request.venueTypeKey
        : candidate.id === request.venueTypeId,
    );
    if (summary === undefined) return undefined;
    const typeId = summary.id;
    if ((await this.offers.externalBookingUrl(businessId, typeId)) !== null) return undefined;
    const rules = await this.units.laneRules(businessId, typeId);
    if (rules.bookingModel !== 'exclusive') return undefined;
    const terms = await this.venues.calendarTerms(businessId);
    if (terms === undefined) return undefined;

    const [maxDays, slotMinutes] = await Promise.all([
      this.config.get('venue.calendar_max_days'),
      this.config.get('venue.calendar_slot_minutes'),
    ]);
    const days = Math.max(1, Math.min(request.days, maxDays));
    const units = (await this.units.unitsOf(businessId, typeId)).filter(
      (unit) => unit.status === 'active',
    );
    const unitsNeeded = venueUnitsNeeded({
      requested: request.units,
      partySize: request.partySize ?? 0,
      maxPerUnit: rules.maxPerUnit,
    });
    // Every hold that could touch a start of these local dates, whatever the zone.
    const midnight = Date.parse(`${request.from}T00:00:00Z`);
    const holds = await this.store.cellHolds(
      businessId,
      new Date(midnight - 2 * MS_PER_DAY),
      new Date(midnight + (days + 2) * MS_PER_DAY),
      now,
    );
    const withSlots = days <= VENUE_CALENDAR_SLOT_DAYS_MAX;
    const [details, dynamic, single] = await Promise.all([
      this.units.detailsOf(businessId),
      withSlots ? this.prices.termsFor(businessId, typeId) : Promise.resolve(undefined),
      withSlots ? this.offers.courtPrice(businessId, typeId) : Promise.resolve(undefined),
    ]);
    const priced: Pricing | null =
      dynamic !== undefined
        ? { kind: 'dynamic', terms: dynamic, currency: dynamic.currency }
        : single !== undefined
          ? { kind: 'single', unitPriceMinor: single.unitPriceMinor, currency: single.currency }
          : null;
    const calendarDays = venueCalendarDays({
      schedule: terms.schedule,
      timezone: terms.timezone,
      from: request.from,
      days,
      slotMinutes,
      durationMin: request.durationMin,
      turnaroundMinutes: rules.turnaroundMinutes,
      adjacency: rules.adjacency,
      unitsNeeded,
      units,
      holds,
      minNoticeHours: terms.minNoticeHours,
      maxAdvanceDays: terms.maxAdvanceDays,
      now,
      withSlots,
    });
    return {
      venueTypeId: typeId,
      unitNoun: summary.unitNoun,
      timezone: terms.timezone,
      slotMinutes,
      durationMin: request.durationMin,
      unitsNeeded,
      hoursStated: terms.hoursStated,
      units: units.map((unit) => {
        const described = details.get(unit.id);
        return described === undefined
          ? { id: unit.id, label: unit.label }
          : { id: unit.id, label: unit.label, details: described };
      }),
      days:
        priced === null
          ? calendarDays
          : calendarDays.map((day) =>
              this.withPrices(day, priced, units, holds, rules.turnaroundMinutes),
            ),
      ...(priced === null ? {} : { currency: priced.currency }),
      maxAdvanceDays: terms.maxAdvanceDays,
    };
  }

  /** Each free unit's price for each slot of the day (a taken one has none to show). */
  private withPrices(
    day: VenueCalendarDay,
    priced: Pricing,
    units: readonly VenueUnitFacts[],
    holds: readonly VenueCellHold[],
    turnaroundMinutes: number,
  ): VenueCalendarDay {
    if (day.slots === undefined) return day;
    return {
      ...day,
      slots: day.slots.map((slot) => {
        if (slot.freeUnitIds.length === 0) return slot;
        const span = { start: new Date(slot.start), end: new Date(slot.end) };
        const cellSlot = venueHoldSlot(span, turnaroundMinutes);
        const unitPrices: Record<string, number> = {};
        for (const unitId of slot.freeUnitIds) {
          unitPrices[unitId] =
            priced.kind === 'dynamic'
              ? this.prices.price(
                  priced.terms,
                  { slot: span, cellSlot, units, chosenIds: [unitId], holds },
                  false,
                ).quote.amountMinor
              : venueFacilityAmount({
                  unitPriceMinor: priced.unitPriceMinor,
                  units: 1,
                  durationMin: Math.round((span.end.getTime() - span.start.getTime()) / 60_000),
                });
        }
        return { ...slot, unitPrices };
      }),
    };
  }
}

type Pricing =
  | { readonly kind: 'dynamic'; readonly terms: VenuePricingTerms; readonly currency: string }
  | { readonly kind: 'single'; readonly unitPriceMinor: number; readonly currency: string };
