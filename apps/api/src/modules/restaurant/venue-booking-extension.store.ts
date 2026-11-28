/**
 * `venue_booking_extensions` — TASK-243o (`RST-6`; PRD §12 q1430). The record
 * of each extension; `VenueBookingExtensionService` decides every rule, and the
 * cell holds and the booking's end move through `VenueBookingStore`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  VenueBookingExtension,
  VenueExtensionParty,
  VenueExtensionPayment,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface NewVenueBookingExtension {
  readonly bookingId: string;
  readonly businessId: string;
  readonly minutes: number;
  readonly previousEnd: Date;
  readonly newEnd: Date;
  readonly by: VenueExtensionParty;
  readonly payment: VenueExtensionPayment;
  readonly amountMinor: number | null;
  readonly currency: string | null;
}

interface ExtensionRecord {
  id: string;
  booking_id: string;
  minutes: number;
  previous_end: Date;
  new_end: Date;
  by_party: VenueExtensionParty;
  payment: VenueExtensionPayment;
  amount_minor: string | number | null;
  currency: string | null;
  created_at: Date;
}

const COLUMNS = `id, booking_id, minutes, previous_end, new_end, by_party, payment, amount_minor,
                 currency, created_at`;

@Injectable()
export class VenueBookingExtensionStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async insert(
    extension: NewVenueBookingExtension,
    manager: EntityManager,
  ): Promise<VenueBookingExtension> {
    const rows = await manager.query<ExtensionRecord[]>(
      `INSERT INTO venue_booking_extensions
         (booking_id, business_id, minutes, previous_end, new_end, by_party, payment,
          amount_minor, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${COLUMNS}`,
      [
        extension.bookingId,
        extension.businessId,
        extension.minutes,
        extension.previousEnd,
        extension.newEnd,
        extension.by,
        extension.payment,
        extension.amountMinor,
        extension.currency,
      ],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('venue_booking_extensions: insert returned no row');
    return viewOf(row);
  }

  /** A booking's extensions, oldest first. */
  async forBooking(bookingId: string): Promise<VenueBookingExtension[]> {
    const rows = await this.dataSource.query<ExtensionRecord[]>(
      `SELECT ${COLUMNS} FROM venue_booking_extensions
        WHERE booking_id = $1 ORDER BY created_at, id`,
      [bookingId],
    );
    return rows.map(viewOf);
  }
}

function viewOf(row: ExtensionRecord): VenueBookingExtension {
  return {
    id: row.id,
    bookingId: row.booking_id,
    minutes: Number(row.minutes),
    previousEnd: new Date(row.previous_end).toISOString(),
    newEnd: new Date(row.new_end).toISOString(),
    by: row.by_party,
    payment: row.payment,
    amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
    currency: row.currency,
    createdAt: new Date(row.created_at).toISOString(),
  };
}
