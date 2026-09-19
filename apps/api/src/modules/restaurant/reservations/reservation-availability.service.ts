/**
 * What a guest may book — the Reserve page's two reads (P81 · `RST-1`;
 * feature map §22 "availability, date/time, party size, seating preference").
 *
 * Public and plan-free on the guest's side, like P80's appointment options:
 * with the flag off, the listing unpublished, reservations switched off or the
 * business's own `can('reservations')` refused, the answer is "not accepting"
 * with no slots rather than an error — a page is not the place for a 403.
 *
 * The slots are `reservationSlots` over holdings read **without** a lock: they
 * are an offer, and the hold that takes one asks `reservationFit` again under
 * the venue lock.
 */

import { Injectable } from '@nestjs/common';
import {
  CalendarDateSchema,
  NO_FEE_POLICY,
  reservationSlots,
  type FlagContext,
  type ReservationAvailability,
  type ReservationOptions,
} from '@jeiger/contracts';

import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError } from '../restaurant.errors.js';
import {
  ReservationInventoryService,
  type ReservationInventory,
} from './reservation-inventory.service.js';

@Injectable()
export class ReservationAvailabilityService {
  constructor(
    private readonly inventory: ReservationInventoryService,
    private readonly capabilities: RestaurantCapabilities,
  ) {}

  async options(businessId: string, flags: FlagContext): Promise<ReservationOptions> {
    return (await this.snapshot(businessId, flags)).options;
  }

  async availability(
    businessId: string,
    date: string,
    partySize: number,
    flags: FlagContext,
    now = new Date(),
  ): Promise<ReservationAvailability> {
    if (!CalendarDateSchema.safeParse(date).success) {
      throw new RestaurantRejectedError('invalid', 'Expected a date as YYYY-MM-DD.', {
        field: 'date',
      });
    }
    const { options, inventory } = await this.snapshot(businessId, flags);
    const timezone = options.timezone ?? 'UTC';
    if (!options.accepting || options.timezone === null) {
      return { businessId, date, partySize, timezone, slots: [] };
    }
    const window = this.inventory.dayWindow(timezone, date);
    const holdings = await this.inventory.holdings(businessId, window.from, window.to, now, null);
    const context = this.inventory.contextFor(inventory, holdings, now);
    return {
      businessId,
      date,
      partySize,
      timezone,
      slots: reservationSlots(context, date, partySize).map((slot) => ({
        startsAt: slot.startsAt.toISOString(),
        areaIds: [...slot.areaIds],
      })),
    };
  }

  private async snapshot(
    businessId: string,
    flags: FlagContext,
  ): Promise<{ options: ReservationOptions; inventory: ReservationInventory }> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) {
      throw new RestaurantRejectedError('not_found', 'No such business.');
    }
    const inventory = await this.inventory.load(facts);
    const open =
      facts.timezone !== null &&
      (await this.capabilities.flagOn(flags)) &&
      (await this.capabilities.allows(facts, 'reservations'));
    const range = this.inventory.partyRange(inventory);
    // No active seating area is no inventory: the page says "not taking
    // bookings" rather than offering a date that answers with nothing.
    const seats = inventory.areas.some((area) => area.active);
    return {
      inventory,
      options: {
        businessId,
        businessName: facts.name,
        accepting: open && seats && inventory.settings?.accepting === true,
        waitlistOpen: open && inventory.settings?.waitlistOpen === true,
        timezone: facts.timezone,
        minParty: range.minParty,
        maxParty: range.maxParty,
        maxDaysAhead: this.inventory.maxDaysAhead(inventory),
        holdMinutes: inventory.holdMinutes,
        areas: inventory.areas
          .filter((area) => area.active)
          .map((area) => ({ id: area.id, name: area.name })),
        policy: { ...(inventory.settings?.policy ?? NO_FEE_POLICY) },
      },
    };
  }
}
