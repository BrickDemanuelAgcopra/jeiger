/**
 * Extras taken with a booking — TASK-243d (`RST-6`, `RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * The booking half of priced extras: what is free over an event's slot, taking
 * extras with an instant hold, and the lines the facility payment adds. The
 * owner's list is read through `VenueExtrasService.extrasFor` (business).
 *
 * - **Occupancy follows the booking's slot.** A line counts while its booking
 *   stands — `accepted`, or `held` before its deadline (a hold expires by being
 *   read, as its cells do) — over `[slot_start, slot_end)`.
 * - **Stock is a peak, not a sum.** Whether `items` more fit is the stock less
 *   the peak concurrent use over the asked slot (`venueExtraPeakUse`), counted
 *   under the venue advisory lock every hold already takes (ADR-052).
 * - **Terms are copied.** The name, charge, price, quantity and items are
 *   written onto the line when taken, so neither an edit nor a deleted extra
 *   moves a payment or a count.
 */

import { Injectable, Optional } from '@nestjs/common';
import {
  venueExtraAmount,
  venueExtraFree,
  venueExtraItems,
  type VenueExtraAsk,
  type VenueExtraHoldOptions,
  type VenuePaymentLine,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { VenueExtrasService } from '../business/venue/venue-extras.service.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import {
  VenueBookingExtrasStore,
  type VenueBookingExtraRow,
} from './venue-booking-extras.store.js';

/** Too few of an extra are left over the slot. */
export class VenueExtraUnavailableError extends Error {
  constructor(readonly extraName: string) {
    super(`Not enough ${extraName} are free for this time.`);
    this.name = 'VenueExtraUnavailableError';
  }
}

@Injectable()
export class VenueBookingExtrasService {
  constructor(
    private readonly store: VenueBookingExtrasStore,
    /** Absent in hand-built services: no extras are then offered or taken. */
    @Optional() private readonly owner?: VenueExtrasService,
  ) {}

  /** The hold form's extras for a slot, or `undefined` when the offer sells none. */
  async offered(
    businessId: string,
    venueTypeId: string,
    slot: { readonly start: Date; readonly end: Date },
    now: Date,
    ownBookingId: string | null,
  ): Promise<VenueExtraHoldOptions | undefined> {
    const offer = await this.owner?.extrasFor(businessId, venueTypeId);
    if (offer === undefined) return undefined;
    const uses = await this.store.usesOf(
      businessId,
      offer.extras.map((extra) => extra.id),
      slot,
      now,
      ownBookingId,
    );
    const held =
      ownBookingId === null
        ? []
        : (await this.store.forBooking(ownBookingId)).map((line) => ({
            extraId: line.extraId,
            quantity: line.quantity,
          }));
    return {
      currency: offer.currency,
      offered: offer.extras.map((extra) => ({
        id: extra.id,
        name: extra.name,
        charge: extra.charge,
        priceMinor: extra.priceMinor,
        personsPerItem: extra.personsPerItem,
        free: venueExtraFree(extra.stock, uses.get(extra.id) ?? [], slot),
      })),
      held,
    };
  }

  /**
   * Take `asks` for `booking`, inside the hold's transaction and under the venue
   * lock it already holds. Throws `VenueExtraUnavailableError` when one has too
   * few free over the slot, and `invalid` for an extra the offer does not sell.
   */
  async take(
    booking: {
      readonly id: string;
      readonly businessId: string;
      readonly slotStart: Date;
      readonly slotEnd: Date;
    },
    venueTypeId: string,
    asks: readonly VenueExtraAsk[],
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    if (asks.length === 0) return;
    const offer = await this.owner?.extrasFor(booking.businessId, venueTypeId);
    const byId = new Map((offer?.extras ?? []).map((extra) => [extra.id, extra]));
    const slot = { start: booking.slotStart, end: booking.slotEnd };
    const lines: (VenueBookingExtraRow & { readonly stock: number | null })[] = [];
    for (const [position, ask] of asks.entries()) {
      const extra = byId.get(ask.extraId);
      if (extra === undefined) {
        throw new VenueBookingRejectedError('invalid', 'This venue does not offer that extra.');
      }
      lines.push({
        bookingId: booking.id,
        extraId: extra.id,
        businessId: booking.businessId,
        position,
        name: extra.name,
        charge: extra.charge,
        unitPriceMinor: extra.priceMinor,
        quantity: ask.quantity,
        items: venueExtraItems(extra, ask.quantity),
        stock: extra.stock,
      });
    }
    const uses = await this.store.usesOf(
      booking.businessId,
      lines.map((line) => line.extraId),
      slot,
      now,
      booking.id,
      manager,
    );
    for (const line of lines) {
      const free = venueExtraFree(line.stock, uses.get(line.extraId) ?? [], slot);
      if (free !== null && free < line.items) throw new VenueExtraUnavailableError(line.name);
    }
    await this.store.insert(lines, manager);
  }

  /**
   * TASK-243o: may `booking`'s extras be kept `[slotEnd, newEnd)` longer? Under
   * the venue lock the extension already holds. Throws
   * `VenueExtraUnavailableError` for the first one other bookings leave too few
   * of; an extra the offer no longer sells (or whose stock is unlimited) is not
   * counted.
   */
  async fitsLonger(
    booking: { readonly id: string; readonly businessId: string; readonly slotEnd: Date },
    venueTypeId: string | null,
    newEnd: Date,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    if (venueTypeId === null) return;
    const lines = await this.store.forBooking(booking.id);
    if (lines.length === 0) return;
    const offer = await this.owner?.extrasFor(booking.businessId, venueTypeId);
    const stockOf = new Map((offer?.extras ?? []).map((extra) => [extra.id, extra.stock]));
    const window = { start: booking.slotEnd, end: newEnd };
    const uses = await this.store.usesOf(
      booking.businessId,
      lines.map((line) => line.extraId),
      window,
      now,
      booking.id,
      manager,
    );
    for (const line of lines) {
      const free = venueExtraFree(
        stockOf.get(line.extraId) ?? null,
        uses.get(line.extraId) ?? [],
        window,
      );
      if (free !== null && line.items > free) throw new VenueExtraUnavailableError(line.name);
    }
  }

  /** The venue's pricing currency for an offer that sells extras, else `null`. */
  async currencyFor(businessId: string, venueTypeId: string): Promise<string | null> {
    return (await this.owner?.extrasFor(businessId, venueTypeId))?.currency ?? null;
  }

  /** The payment lines a booking's extras make, in the order they were asked. */
  async linesFor(bookingId: string): Promise<VenuePaymentLine[]> {
    return (await this.store.forBooking(bookingId)).map((line) => ({
      name: line.name,
      charge: line.charge,
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      amountMinor: venueExtraAmount({ priceMinor: line.unitPriceMinor }, line.quantity),
    }));
  }
}
