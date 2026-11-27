/**
 * A tournament's round held on a golf course's tee sheet — TASK-247b (`TRN-6`,
 * `RST-7`; PRD §12 q1407, q1412, q1413).
 *
 * The tournament module asks through `VENUE_TOURNAMENT_HOLDS` (this service);
 * the course answers on `/businesses/:id/tournament-holds`. The booking is an
 * ordinary `venue_bookings` row whose subject is the tournament, so it moves
 * through the same machine (`canTransitionVenueBooking`: requested → accepted |
 * declined, standing → cancelled) under the same venue lock every acceptance
 * takes. Accepting closes the window on the sheet with a `tournament` block
 * keyed by the booking (`TeeSheetsService.addShotgunBlock`, TASK-243l's write) —
 * refused `unit_taken` when another booking already holds places, or another
 * block already stands, inside it — and a withdrawal reopens it.
 *
 * Never instant (TASK-241c's hold): a whole stretch of the sheet is closed only
 * on the course's own answer (q1407).
 */

import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { canTransitionVenueBooking, type VenueBookingStatus } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { VenueTeeService } from './venue-tee.service.js';
import { VenueTournamentHoldStore } from './venue-tournament-hold.store.js';
import type {
  VenueTournamentHoldAnswer,
  VenueTournamentHoldAsk,
  VenueTournamentHoldFact,
  VenueTournamentHoldsPort,
} from './venue-tournament-holds.port.js';

/** The most requests one course's list draws (a season of rounds). */
const BUSINESS_LIMIT = 200;

@Injectable()
export class VenueTournamentHoldService implements VenueTournamentHoldsPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueTournamentHoldStore,
    private readonly bookings: VenueBookingStore,
    private readonly events: VenueBookingEvents,
    /** Golf tee sheets. Absent in hand-built services: then no course is ever asked. */
    @Optional() private readonly tee?: VenueTeeService,
  ) {}

  /* ------------------------------------------------------------ the port */

  async request(ask: VenueTournamentHoldAsk): Promise<VenueTournamentHoldAnswer> {
    if (this.tee === undefined) return { ok: false, refusal: 'no_tee_sheet' };
    const offer = await this.tee.offerFor(ask.businessId, ask.venueTypeId);
    if (offer === undefined) return { ok: false, refusal: 'no_tee_sheet' };
    const written = await this.dataSource.transaction(async (manager) => {
      await this.bookings.lockVenue(ask.businessId, manager);
      if ((await this.store.standing(ask.tournamentId, ask.holdKey, manager)) !== null) {
        return null;
      }
      const bookingId = await this.store.insert(ask, manager);
      return this.store.byId(bookingId, manager);
    });
    if (written === null) return { ok: false, refusal: 'already_held' };
    await this.announce(written, ask.actorUserId);
    return { ok: true, hold: written };
  }

  holdsFor(tournamentId: string): Promise<VenueTournamentHoldFact[]> {
    return this.store.forTournament(tournamentId);
  }

  async withdraw(
    tournamentId: string,
    bookingId: string,
    actorUserId: string,
  ): Promise<VenueTournamentHoldAnswer> {
    const hold = await this.store.byId(bookingId);
    if (hold?.tournamentId !== tournamentId) return { ok: false, refusal: 'not_found' };
    const moved = await this.move(hold, 'cancelled', null, actorUserId, new Date());
    if (moved === null) return { ok: false, refusal: 'illegal_transition' };
    return { ok: true, hold: moved };
  }

  /* ------------------------------------------------------- the course's side */

  /** The tournament requests made to this course, by window. */
  forBusiness(businessId: string): Promise<VenueTournamentHoldFact[]> {
    return this.store.forBusiness(businessId, BUSINESS_LIMIT);
  }

  /** The course accepts (closing the window on its sheet) or declines a tournament's request. */
  async decide(
    businessId: string,
    bookingId: string,
    decision: 'accept' | 'decline',
    notes: string | null,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueTournamentHoldFact> {
    const hold = await this.store.byId(bookingId);
    if (hold?.businessId !== businessId) {
      throw new VenueBookingRejectedError('not_found', 'No such tournament request.');
    }
    const target: VenueBookingStatus = decision === 'accept' ? 'accepted' : 'declined';
    if (!canTransitionVenueBooking(hold.status, target)) {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        `A ${hold.status} request cannot be ${target}.`,
        { status: hold.status },
      );
    }
    if (decision === 'accept' && this.tee === undefined) {
      throw new VenueBookingRejectedError('not_bookable', 'This course has no tee sheet here.');
    }
    const moved = await this.move(hold, target, notes, actorId, now);
    if (moved === null) {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        'This request was answered a moment ago.',
        { status: hold.status },
      );
    }
    return moved;
  }

  /* -------------------------------------------------------------- private */

  /**
   * Moves the booking under the venue lock, re-checking the machine on the
   * locked row; an acceptance first checks the window is empty on the sheet
   * and closes it, a move away from `accepted` reopens it. `null` when the
   * locked row may no longer move there.
   */
  private async move(
    hold: VenueTournamentHoldFact,
    target: VenueBookingStatus,
    notes: string | null,
    actorId: string,
    now: Date,
  ): Promise<VenueTournamentHoldFact | null> {
    const tee = this.tee;
    let blocked = false;
    try {
      const moved = await this.dataSource.transaction(async (manager) => {
        await this.bookings.lockVenue(hold.businessId, manager);
        const row = await this.bookings.findForUpdate(hold.bookingId, manager);
        if (row === null || !canTransitionVenueBooking(row.status, target)) return null;
        if (target === 'accepted' && tee !== undefined) {
          const taken = await tee.occupiedBetween(
            hold.businessId,
            hold.venueTypeId,
            hold.startsAt,
            hold.endsAt,
            now,
            hold.bookingId,
            manager,
          );
          if (taken.places > 0 || taken.blocks > 0) {
            throw new VenueBookingRejectedError(
              'unit_taken',
              'Tee times inside this window are already booked or closed.',
              { places: taken.places, blocks: taken.blocks },
            );
          }
          await tee.blockShotgun({
            businessId: hold.businessId,
            venueTypeId: hold.venueTypeId,
            bookingId: hold.bookingId,
            startsAt: hold.startsAt,
            endsAt: hold.endsAt,
            note: `Tournament: ${hold.label}`,
            actorId,
            reason: 'tournament',
          });
          blocked = true;
        }
        const decided = target === 'accepted' || target === 'declined';
        await this.bookings.update(
          row.id,
          {
            status: target,
            capacityBlocked: target === 'accepted',
            ...(decided ? { notes, decidedBy: actorId, decidedAt: now } : {}),
          },
          manager,
        );
        return this.store.byId(hold.bookingId, manager);
      });
      if (moved === null) return null;
      if (hold.status === 'accepted' && target !== 'accepted') {
        await tee?.releaseShotgun(hold.bookingId, 'tournament');
      }
      await this.announce(moved, actorId);
      return target === 'accepted' ? moved : { ...moved, held: false };
    } catch (error) {
      // The block is written outside the transaction (TASK-243l's write): a refused
      // acceptance takes it back.
      if (blocked) await tee?.releaseShotgun(hold.bookingId, 'tournament');
      throw error;
    }
  }

  /** `venue.booking.updated` (it logs a failed publish and never throws), with no event id. */
  private async announce(hold: VenueTournamentHoldFact, actorId: string): Promise<void> {
    await this.events.updated(
      {
        id: hold.bookingId,
        eventId: null,
        businessId: hold.businessId,
        slotStart: hold.startsAt,
        slotEnd: hold.endsAt,
        status: hold.status,
      },
      actorId,
    );
  }
}
