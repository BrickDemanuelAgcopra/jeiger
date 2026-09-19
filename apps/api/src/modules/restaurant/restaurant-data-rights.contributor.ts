/**
 * What `modules/restaurant` erases and exports for one person (`AUTH-6`).
 *
 * `venue_bookings` is about an event and a venue, not about a person: the
 * organizer is the event's (`modules/event` answers for them), and the
 * participants are only a count. The one personal datum is **who on the
 * venue's team decided** — `decided_by`. Erasure forgets it and keeps the
 * decision, because the booking is also the venue's and the organizer's record
 * of what was agreed; those rows are reported under `retained`. The venue's
 * note stays for the same reason: it is correspondence to the organizer, and
 * the thread it also appears in is `modules/social`'s to answer for.
 *
 * `venue_theme_notices` hold no person at all.
 *
 * ## Reservations and the waitlist (P81)
 *
 * A **reservation** is the guest's and also the restaurant's book — its counts
 * are what the host's no-show tracking and the pace of the line read. So
 * erasure cancels one still ahead (the table goes back to the room), then
 * **detaches** every one: account, name, number, address, requests, note and
 * card are nulled, and the time, party size and outcome stay (`retained`).
 * A **waitlist party** is a place in a line that lasts an evening; it is
 * deleted (`removed`). Staff attribution — who saved the settings, made a
 * link, set up a kiosk — is forgotten and the row kept.
 *
 * ## Why this module has to be in `api-worker.module.ts`
 *
 * CLAUDE.md: "a module absent from `api-worker.module.ts` is a module whose rows
 * survive an erasure, silently".
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { RestaurantStore } from './restaurant.store.js';
import { VenueBookingStore } from './venue-booking.store.js';

/** One decision the person took on a venue's behalf. */
export interface VenueDecisionExport {
  readonly bookingId: string;
  readonly eventId: string;
  readonly businessId: string;
  readonly status: string;
  readonly decidedAt: string | null;
}

export interface ReservationExport {
  readonly reservationId: string;
  readonly businessId: string;
  readonly status: string;
  readonly startsAt: string;
  readonly partySize: number;
  readonly guestName: string | null;
  readonly specialRequests: string | null;
  readonly cardHeld: boolean;
  readonly feeDueMinor: number;
  readonly feeCurrency: string | null;
  readonly createdAt: string;
}

export interface WaitlistPartyExport {
  readonly partyId: string;
  readonly businessId: string;
  readonly status: string;
  readonly partySize: number;
  readonly guestName: string;
  readonly note: string | null;
  readonly joinedAt: string;
}

export interface RestaurantExportSection {
  readonly venueBookingDecisions: VenueDecisionExport[];
  readonly reservations: ReservationExport[];
  readonly waitlistParties: WaitlistPartyExport[];
}

@Injectable()
export class RestaurantDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueBookingStore,
    private readonly restaurant: RestaurantStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'restaurant',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string, now = new Date()): Promise<ErasureOutcome> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const decisions = await this.store.forgetDecider(userId, manager);
      const reservations = await this.restaurant.detachUser(userId, now, manager);
      const staff = await this.restaurant.forgetStaff(userId, manager);
      const parties = await this.restaurant.deletePartiesOfUser(userId, manager);
      return { retained: decisions + reservations + staff, removed: parties };
    });
    return { removed: { postgres: outcome.removed }, retained: { postgres: outcome.retained } };
  }

  async exportFor(userId: string): Promise<RestaurantExportSection> {
    const [rows, reservations, parties] = await Promise.all([
      this.store.decidedBy(userId),
      this.restaurant.reservationRowsOfUser(userId),
      this.restaurant.waitlistRowsOfUser(userId),
    ]);
    return {
      venueBookingDecisions: rows.map((row) => ({
        bookingId: row.id,
        eventId: row.eventId,
        businessId: row.businessId,
        status: row.status,
        decidedAt: row.decidedAt?.toISOString() ?? null,
      })),
      reservations: reservations.map((row) => ({
        reservationId: row.id,
        businessId: row.businessId,
        status: row.status,
        startsAt: row.startsAt.toISOString(),
        partySize: row.partySize,
        guestName: row.guestName,
        specialRequests: row.specialRequests,
        cardHeld: row.cardMethodId !== null,
        feeDueMinor: row.feeDueMinor,
        feeCurrency: row.feeCurrency,
        createdAt: row.createdAt.toISOString(),
      })),
      waitlistParties: parties.map((row) => ({
        partyId: row.id,
        businessId: row.businessId,
        status: row.status,
        partySize: row.partySize,
        guestName: row.guestName,
        note: row.note,
        joinedAt: row.joinedAt.toISOString(),
      })),
    };
  }
}
