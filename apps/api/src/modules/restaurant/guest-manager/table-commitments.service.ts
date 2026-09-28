/**
 * What a table is set aside for, and when (P97a · `RST-2`; ADR-130 §4).
 *
 * `table_assignments` holds **links only** — a table and a booking. The slot,
 * the party and whether the booking still stands are the booking's owner's to
 * say: a reservation through `RestaurantStore.reservationWindows` (a hold only
 * while unexpired), a venue booking through `VenueBookingStore.acceptedWindows`
 * (only while accepted). A cancelled, expired, declined or completed booking
 * answers nothing, so its tables free themselves with no job and no hook in
 * every place a booking can end; a modified booking answers its new slot, and
 * the reservation service drops its links when the slot moves.
 */

import { Injectable } from '@nestjs/common';
import type { TableAssignmentSubject, TableCommitment } from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { RestaurantStore } from '../restaurant.store.js';
import { VenueBookingStore } from '../venue-booking.store.js';
import { GuestManagerStore, type TableAssignmentRow } from './guest-manager.store.js';

export interface SubjectWindow {
  readonly start: Date;
  readonly end: Date;
  readonly partySize: number;
}

export interface LiveCommitment extends TableCommitment {
  readonly assignmentId: string;
  readonly subjectType: TableAssignmentSubject;
  readonly subjectId: string;
  readonly partySize: number;
}

@Injectable()
export class TableCommitments {
  constructor(
    private readonly store: GuestManagerStore,
    private readonly restaurant: RestaurantStore,
    private readonly venues: VenueBookingStore,
  ) {}

  /** The live commitments of these tables. */
  async ofTables(
    businessId: string,
    tableIds: readonly string[],
    now: Date,
    manager?: EntityManager,
  ): Promise<LiveCommitment[]> {
    const links = await this.store.assignmentsOfTables(tableIds, manager);
    return this.resolve(
      businessId,
      links.filter((link) => link.businessId === businessId),
      now,
      manager,
    );
  }

  /** Every live commitment at this business. */
  async ofBusiness(
    businessId: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<LiveCommitment[]> {
    return this.resolve(
      businessId,
      await this.store.assignmentsOfBusiness(businessId, manager),
      now,
      manager,
    );
  }

  /** The slot of one booking while it still stands, else `null`. */
  async windowOf(
    businessId: string,
    subjectType: TableAssignmentSubject,
    subjectId: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<SubjectWindow | null> {
    const windows =
      subjectType === 'reservation'
        ? await this.restaurant.reservationWindows(businessId, [subjectId], now, manager)
        : await this.venues.acceptedWindows(businessId, [subjectId], manager);
    const [window] = windows;
    return window === undefined
      ? null
      : { start: window.start, end: window.end, partySize: window.partySize };
  }

  private async resolve(
    businessId: string,
    links: readonly TableAssignmentRow[],
    now: Date,
    manager?: EntityManager,
  ): Promise<LiveCommitment[]> {
    const ids = (type: TableAssignmentSubject) => [
      ...new Set(links.filter((link) => link.subjectType === type).map((link) => link.subjectId)),
    ];
    // Sequential, not `Promise.all`: inside a transaction both run on the one
    // connection the manager holds (the note in `ReservationInventoryService`).
    const reservations = await this.restaurant.reservationWindows(
      businessId,
      ids('reservation'),
      now,
      manager,
    );
    const bookings = await this.venues.acceptedWindows(businessId, ids('venue_booking'), manager);
    const windows = new Map<string, SubjectWindow>([
      ...reservations.map((w) => [`reservation:${w.id}`, w] as const),
      ...bookings.map((w) => [`venue_booking:${w.id}`, w] as const),
    ]);
    return links.flatMap((link) => {
      const window = windows.get(`${link.subjectType}:${link.subjectId}`);
      return window === undefined
        ? []
        : [
            {
              assignmentId: link.id,
              tableId: link.tableId,
              subjectType: link.subjectType,
              subjectId: link.subjectId,
              start: window.start,
              end: window.end,
              partySize: window.partySize,
            },
          ];
    });
  }
}
