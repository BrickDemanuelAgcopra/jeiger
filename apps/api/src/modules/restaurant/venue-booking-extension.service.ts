/**
 * Session extensions — TASK-243o (`RST-6`; PRD §12 q1430, q1431, ADR-181 §5).
 *
 * The organizer, or somebody running the venue's book, extends an accepted
 * lane or court booking that has not ended by a number of minutes — only when
 * the **same** units are free for the extra time, the offer's turnaround
 * included.
 *
 * ## The exclusion constraint judges
 *
 * One transaction: the venue's advisory lock (the lock every hold and
 * acceptance takes), the booking's row lock, the venue's lapsed holds deleted
 * (the constraint cannot see the clock), and then the booking's own
 * `venue_cell_holds` rows are lengthened **in place**. The held end already
 * carries the turnaround, so lengthening it by N minutes holds the cells to the
 * new end plus the turnaround. A cell another booking holds inside that time is
 * refused by `venue_cell_holds_no_overlap` with 23P01 → `unit_taken`, and the
 * whole transaction rolls back. Nothing is read first and decided on: no
 * pre-check, so no race. No other booking is ever touched.
 *
 * ## What it costs
 *
 * A priced court owes the extra time at the terms fixed on its payment
 * (TASK-241d): added to a payment still due, otherwise recorded as owed on the
 * extension (`VenueBookingPaymentService.extendIn`). Extras taken with the
 * booking must also be free for the extra time (`extra_unavailable`).
 *
 * ## Who may
 *
 * The event's organizer (anybody else: the 404 a missing event gets), and the
 * venue through its bookings console (`permission.reservation.manage`, asked on
 * the route). The flag `venue_session_extensions` is asked here.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  VenueBookingExtension,
  VenueExtensionParty,
  VenueExtensionRefusal,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { EVENT_BOOKINGS, type EventBookingsPort } from '../event/bookings/event-bookings.port.js';
import { FlagsService } from '../flags/flags.service.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import {
  VenueBookingExtrasService,
  VenueExtraUnavailableError,
} from './venue-booking-extras.service.js';
import { VenueBookingExtensionStore } from './venue-booking-extension.store.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueBookingStore } from './venue-booking.store.js';

const MS_PER_MINUTE = 60_000;
const EXCLUSION_VIOLATION = '23P01';

/** An extension refused for a reason both consoles word. */
export class VenueExtensionRefusedError extends Error {
  constructor(readonly refusal: VenueExtensionRefusal) {
    super(`The booking cannot be extended: ${refusal}.`);
    this.name = 'VenueExtensionRefusedError';
  }
}

@Injectable()
export class VenueBookingExtensionService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueBookingStore,
    private readonly extensions: VenueBookingExtensionStore,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly flags: FlagsService,
    private readonly bookingEvents: VenueBookingEvents,
    /** TASK-241d: a priced court owes the extra time. Absent in hand-built services: nothing is priced. */
    @Optional() private readonly payments?: VenueBookingPaymentService,
    /** TASK-243d: the booking's extras must be free for the extra time. Absent: none are counted. */
    @Optional() private readonly extras?: VenueBookingExtrasService,
  ) {}

  /** The organizer extends their event's standing booking. */
  async extendForOrganizer(
    userId: string,
    eventId: string,
    minutes: number,
    now: Date = new Date(),
  ): Promise<VenueBookingExtension> {
    await this.organizerFacts(userId, eventId);
    const active = await this.store.findActiveForEvent(eventId);
    if (active === null) {
      throw new VenueBookingRejectedError('not_found', 'This event has no venue booking.');
    }
    return this.extend(active.id, 'organizer', minutes, userId, now);
  }

  /** The venue extends one of its bookings. */
  async extendForVenue(
    businessId: string,
    bookingId: string,
    minutes: number,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueBookingExtension> {
    await this.venueBooking(businessId, bookingId);
    return this.extend(bookingId, 'venue', minutes, actorId, now);
  }

  /** The organizer's view of their event's booking's extensions (none without a booking). */
  async listForOrganizer(userId: string, eventId: string): Promise<VenueBookingExtension[]> {
    await this.organizerFacts(userId, eventId);
    const booking = await this.store.latestForEvent(eventId);
    return booking === null ? [] : this.extensions.forBooking(booking.id);
  }

  /** The venue's view of one booking's extensions. */
  async listForVenue(businessId: string, bookingId: string): Promise<VenueBookingExtension[]> {
    await this.venueBooking(businessId, bookingId);
    return this.extensions.forBooking(bookingId);
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private async extend(
    bookingId: string,
    by: VenueExtensionParty,
    minutes: number,
    actorId: string,
    now: Date,
  ): Promise<VenueBookingExtension> {
    if (!(await this.flags.isOn('venue_session_extensions'))) {
      throw new VenueExtensionRefusedError('off');
    }
    const first = await this.store.findById(bookingId);
    if (first === null) throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    // The venue type decides which extras' stock applies; read before any lock.
    const facts = first.eventId === null ? undefined : await this.events.factsFor(first.eventId);
    const typeId = facts?.venueSetupTypeId ?? null;

    let done: { readonly row: VenueBookingRow; readonly extension: VenueBookingExtension };
    try {
      done = await this.dataSource.transaction(async (manager) => {
        await this.store.lockVenue(first.businessId, manager);
        const row = await this.store.findForUpdate(bookingId, manager);
        if (row === null)
          throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
        if (row.status !== 'accepted' || row.eventId === null) {
          throw new VenueExtensionRefusedError('not_extendable');
        }
        if (row.slotEnd.getTime() <= now.getTime()) throw new VenueExtensionRefusedError('ended');
        if (await this.store.holdsTeePlaces(row.id, manager)) {
          throw new VenueExtensionRefusedError('not_extendable');
        }

        // The constraint cannot see the clock: a lapsed hold must not refuse this.
        await this.store.deleteLapsedHolds(row.businessId, now, manager);
        // The judge: 23P01 here is another booking inside the extra time plus turnaround.
        const lengthened = await this.store.extendCells(row.id, minutes, manager);
        if (lengthened === 0) throw new VenueExtensionRefusedError('no_units');

        const newEnd = new Date(row.slotEnd.getTime() + minutes * MS_PER_MINUTE);
        await this.extras?.fitsLonger(row, typeId, newEnd, now, manager);
        const fromMinutes = minutesOf(row);
        await this.store.extendSlot(row.id, newEnd, manager);
        const money = (await this.payments?.extendIn(
          row,
          fromMinutes,
          fromMinutes + minutes,
          newEnd,
          manager,
        )) ?? { payment: 'none' as const, amountMinor: null, currency: null };
        const extension = await this.extensions.insert(
          {
            bookingId: row.id,
            businessId: row.businessId,
            minutes,
            previousEnd: row.slotEnd,
            newEnd,
            by,
            payment: money.payment,
            amountMinor: money.amountMinor,
            currency: money.currency,
          },
          manager,
        );
        return { row: Object.assign(row, { slotEnd: newEnd }), extension };
      });
    } catch (error) {
      if (error instanceof VenueExtraUnavailableError) {
        throw new VenueExtensionRefusedError('extra_unavailable');
      }
      if ((error as { code?: string }).code === EXCLUSION_VIOLATION) {
        throw new VenueExtensionRefusedError('unit_taken');
      }
      throw error;
    }

    await this.bookingEvents.updated(done.row, actorId);
    return done.extension;
  }

  private async organizerFacts(userId: string, eventId: string): Promise<void> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
  }

  /** A booking of another venue is the same 404 as one that does not exist. */
  private async venueBooking(businessId: string, bookingId: string): Promise<VenueBookingRow> {
    const row = await this.store.findById(bookingId);
    if (row?.businessId !== businessId || row.eventId === null) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    return row;
  }
}

/** A booking's slot in whole minutes, at least one (the payment's own reading). */
function minutesOf(booking: VenueBookingRow): number {
  return Math.max(
    1,
    Math.round((booking.slotEnd.getTime() - booking.slotStart.getTime()) / MS_PER_MINUTE),
  );
}
