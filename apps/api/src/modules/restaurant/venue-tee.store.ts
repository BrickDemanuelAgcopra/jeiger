/**
 * `venue_tee_places` — the player places a golf booking holds at a tee time
 * (TASK-243c, `RST-7`; ADR-181 §3). The only code that reads the table, beside
 * `VenueBookingStore`'s lifecycle (which frees, keeps and expires these rows with
 * a booking's cells).
 *
 * A row counts while its booking still stands (`ACTIVE_VENUE_BOOKING_STATUSES`)
 * and, for a hold, until its deadline — the same "expires by being read" rule as
 * a cell hold, so a lapsed hold frees its places with no job.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ACTIVE_VENUE_BOOKING_STATUSES,
  VenueTeeNineSchema,
  type VenueTeeHoles,
  type VenueTeeNine,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

/** One booking's places. */
export interface VenueTeePlacesRow {
  readonly bookingId: string;
  readonly teeTime: Date;
  readonly places: number;
  readonly exclusive: boolean;
  readonly holes: VenueTeeHoles;
  /** TASK-243j: the nine it starts on, and the back-nine tee time an 18-hole round turns at. */
  readonly nine: VenueTeeNine;
  readonly turnTime: Date | null;
}

interface RawPlaces {
  booking_id: string;
  tee_time: Date;
  places: number;
  exclusive: boolean;
  holes: number;
  start_nine: string;
  turn_time: Date | null;
}

function placesOf(row: RawPlaces): VenueTeePlacesRow {
  return {
    bookingId: row.booking_id,
    teeTime: new Date(row.tee_time),
    places: Number(row.places),
    exclusive: row.exclusive,
    holes: Number(row.holes) === 9 ? 9 : 18,
    nine: VenueTeeNineSchema.catch('front').parse(row.start_nine),
    turnTime: row.turn_time === null ? null : new Date(row.turn_time),
  };
}

const ACTIVE = [...ACTIVE_VENUE_BOOKING_STATUSES];

@Injectable()
export class VenueTeeStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /**
   * The live holdings at this golf offer that start, or turn (TASK-243j), in
   * `[from, to)`, other than `exclude`'s.
   */
  async heldBetween(
    businessId: string,
    venueTypeId: string,
    from: Date,
    to: Date,
    now: Date,
    exclude: string | null,
    manager?: EntityManager,
  ): Promise<VenueTeePlacesRow[]> {
    const rows = await this.manager(manager).query<RawPlaces[]>(
      `SELECT p.booking_id, p.tee_time, p.places, p.exclusive, p.holes, p.start_nine, p.turn_time
         FROM venue_tee_places p
         JOIN venue_bookings b ON b.id = p.booking_id
        WHERE p.business_id = $1 AND p.venue_type_id = $2
          AND ((p.tee_time >= $3 AND p.tee_time < $4) OR (p.turn_time >= $3 AND p.turn_time < $4))
          AND (p.expires_at IS NULL OR p.expires_at > $5)
          AND b.status = ANY($6::text[])
          AND ($7::uuid IS NULL OR p.booking_id <> $7::uuid)`,
      [businessId, venueTypeId, from, to, now, ACTIVE, exclude],
    );
    return rows.map(placesOf);
  }

  /** Take places for a booking (one row per booking; a retake replaces it). */
  async insert(
    row: {
      readonly bookingId: string;
      readonly businessId: string;
      readonly venueTypeId: string;
      readonly teeTime: Date;
      readonly places: number;
      readonly exclusive: boolean;
      readonly holes: VenueTeeHoles;
      readonly nine: VenueTeeNine;
      readonly turnTime: Date | null;
      readonly expiresAt: Date | null;
    },
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO venue_tee_places
         (booking_id, business_id, venue_type_id, tee_time, places, exclusive, holes, expires_at,
          start_nine, turn_time)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (booking_id) DO UPDATE SET
         tee_time = EXCLUDED.tee_time, places = EXCLUDED.places, exclusive = EXCLUDED.exclusive,
         holes = EXCLUDED.holes, expires_at = EXCLUDED.expires_at,
         start_nine = EXCLUDED.start_nine, turn_time = EXCLUDED.turn_time`,
      [
        row.bookingId,
        row.businessId,
        row.venueTypeId,
        row.teeTime,
        row.places,
        row.exclusive,
        row.holes,
        row.expiresAt,
        row.nine,
        row.turnTime,
      ],
    );
  }

  /** What one booking holds, if anything. */
  async forBooking(bookingId: string, manager?: EntityManager): Promise<VenueTeePlacesRow | null> {
    const rows = await this.manager(manager).query<RawPlaces[]>(
      `SELECT booking_id, tee_time, places, exclusive, holes, start_nine, turn_time
         FROM venue_tee_places WHERE booking_id = $1`,
      [bookingId],
    );
    const row = rows[0];
    return row === undefined ? null : placesOf(row);
  }
}
