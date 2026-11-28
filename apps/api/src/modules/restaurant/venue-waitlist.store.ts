/**
 * `venue_waitlist_entries` — TASK-243n (`RST-6`; PRD §12 q1460). The line of
 * events waiting for a full slot at a venue. `VenueWaitlistService` decides
 * every rule; the offered lanes are an ordinary hold written through
 * `VenueBookingStore`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { VenueWaitlistStatus } from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface VenueWaitlistRow {
  readonly id: string;
  readonly eventId: string;
  readonly businessId: string;
  readonly venueTypeId: string;
  readonly slotStart: Date;
  readonly slotEnd: Date;
  readonly unitsRequested: number;
  readonly status: VenueWaitlistStatus;
  readonly joinedAt: Date;
  readonly offeredBookingId: string | null;
  readonly offeredAt: Date | null;
  readonly offerExpiresAt: Date | null;
  readonly endedAt: Date | null;
}

export interface NewVenueWaitlistEntry {
  readonly eventId: string;
  readonly businessId: string;
  readonly venueTypeId: string;
  readonly slotStart: Date;
  readonly slotEnd: Date;
  readonly unitsRequested: number;
}

/** The statuses an entry leaves the line with. */
export type VenueWaitlistEnd = Exclude<VenueWaitlistStatus, 'waiting' | 'offered'>;

interface EntryRecord {
  id: string;
  event_id: string;
  business_id: string;
  venue_type_id: string;
  slot_start: Date;
  slot_end: Date;
  units_requested: number | string;
  status: VenueWaitlistStatus;
  joined_at: Date;
  offered_booking_id: string | null;
  offered_at: Date | null;
  offer_expires_at: Date | null;
  ended_at: Date | null;
}

const COLUMNS = `id, event_id, business_id, venue_type_id, slot_start, slot_end, units_requested,
                 status, joined_at, offered_booking_id, offered_at, offer_expires_at, ended_at`;

const date = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));
const dateOrNull = (value: Date | string | null): Date | null =>
  value === null ? null : date(value);

function rowOf(record: EntryRecord): VenueWaitlistRow {
  return {
    id: record.id,
    eventId: record.event_id,
    businessId: record.business_id,
    venueTypeId: record.venue_type_id,
    slotStart: date(record.slot_start),
    slotEnd: date(record.slot_end),
    unitsRequested: Number(record.units_requested),
    status: record.status,
    joinedAt: date(record.joined_at),
    offeredBookingId: record.offered_booking_id,
    offeredAt: dateOrNull(record.offered_at),
    offerExpiresAt: dateOrNull(record.offer_expires_at),
    endedAt: dateOrNull(record.ended_at),
  };
}

@Injectable()
export class VenueWaitlistStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** Join the line. The live index makes a second live entry for the event a 23505. */
  async insert(
    entry: NewVenueWaitlistEntry,
    joinedAt: Date,
    manager: EntityManager,
  ): Promise<VenueWaitlistRow> {
    const rows = await manager.query<EntryRecord[]>(
      `INSERT INTO venue_waitlist_entries
         (event_id, business_id, venue_type_id, slot_start, slot_end, units_requested, joined_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${COLUMNS}`,
      [
        entry.eventId,
        entry.businessId,
        entry.venueTypeId,
        entry.slotStart,
        entry.slotEnd,
        entry.unitsRequested,
        joinedAt,
      ],
    );
    return rowOf(rows[0]!);
  }

  /** The event's entry still in a line (waiting or offered), if any. */
  async liveForEvent(eventId: string, manager?: EntityManager): Promise<VenueWaitlistRow | null> {
    const rows = await this.manager(manager).query<EntryRecord[]>(
      `SELECT ${COLUMNS} FROM venue_waitlist_entries
        WHERE event_id = $1 AND status IN ('waiting', 'offered')`,
      [eventId],
    );
    return rows[0] === undefined ? null : rowOf(rows[0]);
  }

  /** The event's newest entry, whatever its status — what the organizer reads. */
  async latestForEvent(eventId: string): Promise<VenueWaitlistRow | null> {
    const rows = await this.manager().query<EntryRecord[]>(
      `SELECT ${COLUMNS} FROM venue_waitlist_entries
        WHERE event_id = $1 ORDER BY joined_at DESC, id DESC LIMIT 1`,
      [eventId],
    );
    return rows[0] === undefined ? null : rowOf(rows[0]);
  }

  /** Every live entry at a venue (the caller orders the line with `venueWaitlistLine`). */
  async liveAt(businessId: string, manager?: EntityManager): Promise<VenueWaitlistRow[]> {
    const rows = await this.manager(manager).query<EntryRecord[]>(
      `SELECT ${COLUMNS} FROM venue_waitlist_entries
        WHERE business_id = $1 AND status IN ('waiting', 'offered')
        ORDER BY joined_at, id`,
      [businessId],
    );
    return rows.map(rowOf);
  }

  /** Venues with anybody in line — what the sweep passes over. */
  async venuesWithLine(limit: number): Promise<string[]> {
    const rows = await this.manager().query<{ business_id: string }[]>(
      `SELECT DISTINCT business_id FROM venue_waitlist_entries
        WHERE status IN ('waiting', 'offered')
        ORDER BY business_id LIMIT $1`,
      [limit],
    );
    return rows.map((row) => row.business_id);
  }

  /** A waiting entry is offered the hold `bookingId` until `expiresAt`. */
  async markOffered(
    id: string,
    bookingId: string,
    offeredAt: Date,
    expiresAt: Date,
    manager: EntityManager,
  ): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE venue_waitlist_entries
            SET status = 'offered', offered_booking_id = $2, offered_at = $3,
                offer_expires_at = $4, updated_at = now()
          WHERE id = $1 AND status = 'waiting'
         RETURNING id
       ) SELECT id FROM moved`,
      [id, bookingId, offeredAt, expiresAt],
    );
    return rows.length;
  }

  /** The entry leaves the line, if it is still in it. Answers how many rows moved (0 or 1). */
  async end(
    id: string,
    status: VenueWaitlistEnd,
    endedAt: Date,
    manager: EntityManager,
  ): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE venue_waitlist_entries
            SET status = $2, ended_at = $3, offer_expires_at = NULL, updated_at = now()
          WHERE id = $1 AND status IN ('waiting', 'offered')
         RETURNING id
       ) SELECT id FROM moved`,
      [id, status, endedAt],
    );
    return rows.length;
  }

  /**
   * A claimed offer's lanes are held for the ordinary hold window: the booking's
   * deadline and its cells' move together, so the hold lapses as one.
   */
  async extendOfferedHold(
    bookingId: string,
    expiresAt: Date,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE venue_bookings SET hold_expires_at = $2, updated_at = now()
        WHERE id = $1 AND status = 'held'`,
      [bookingId, expiresAt],
    );
    await manager.query(`UPDATE venue_cell_holds SET expires_at = $2 WHERE booking_id = $1`, [
      bookingId,
      expiresAt,
    ]);
  }
}
