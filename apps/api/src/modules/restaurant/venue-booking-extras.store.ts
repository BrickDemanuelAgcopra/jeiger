/**
 * `venue_booking_extras` — TASK-243d (`RST-6`, `RST-7`; ADR-181 §5). The rows
 * `VenueBookingExtrasService` reads and writes; every rule is the service's.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { VenueExtraCharge, VenueExtraUse } from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

/** One extra a booking took, its terms as copied then. */
export interface VenueBookingExtraRow {
  readonly bookingId: string;
  readonly extraId: string;
  readonly businessId: string;
  readonly position: number;
  readonly name: string;
  readonly charge: VenueExtraCharge;
  readonly unitPriceMinor: number;
  readonly quantity: number;
  readonly items: number;
}

@Injectable()
export class VenueBookingExtrasStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Each extra's uses by other standing bookings whose slots overlap `slot`: a
   * booking stands while `accepted`, or `held` before its deadline.
   */
  async usesOf(
    businessId: string,
    extraIds: readonly string[],
    slot: { readonly start: Date; readonly end: Date },
    now: Date,
    exclude: string | null,
    manager?: EntityManager,
  ): Promise<Map<string, VenueExtraUse[]>> {
    const out = new Map<string, VenueExtraUse[]>();
    if (extraIds.length === 0) return out;
    const rows = await (manager ?? this.dataSource.manager).query<
      { extra_id: string; slot_start: Date; slot_end: Date; items: number }[]
    >(
      `SELECT e.extra_id, b.slot_start, b.slot_end, e.items
         FROM venue_booking_extras e
         JOIN venue_bookings b ON b.id = e.booking_id
        WHERE e.business_id = $1
          AND e.extra_id = ANY($2::uuid[])
          AND b.slot_start < $4 AND b.slot_end > $3
          AND (b.status = 'accepted' OR (b.status = 'held' AND b.hold_expires_at > $5))
          AND ($6::uuid IS NULL OR b.id <> $6::uuid)`,
      [businessId, extraIds, slot.start, slot.end, now, exclude],
    );
    for (const row of rows) {
      const list = out.get(row.extra_id) ?? [];
      list.push({
        start: new Date(row.slot_start),
        end: new Date(row.slot_end),
        items: Number(row.items),
      });
      out.set(row.extra_id, list);
    }
    return out;
  }

  /** Write a booking's lines (a redelivery finds the rows it wrote). */
  async insert(rows: readonly VenueBookingExtraRow[], manager: EntityManager): Promise<void> {
    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- one line per extra, in the hold's transaction
      await manager.query(
        `INSERT INTO venue_booking_extras
           (booking_id, extra_id, business_id, position, name, charge, unit_price_minor, quantity, items)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (booking_id, extra_id) DO NOTHING`,
        [
          row.bookingId,
          row.extraId,
          row.businessId,
          row.position,
          row.name,
          row.charge,
          row.unitPriceMinor,
          row.quantity,
          row.items,
        ],
      );
    }
  }

  /** A booking's lines, in the order they were asked. */
  async forBooking(bookingId: string): Promise<VenueBookingExtraRow[]> {
    const rows = await this.dataSource.query<
      {
        booking_id: string;
        extra_id: string;
        business_id: string;
        position: number;
        name: string;
        charge: VenueExtraCharge;
        unit_price_minor: string | number;
        quantity: number;
        items: number;
      }[]
    >(
      `SELECT booking_id, extra_id, business_id, position, name, charge, unit_price_minor,
              quantity, items
         FROM venue_booking_extras WHERE booking_id = $1
        ORDER BY position, extra_id`,
      [bookingId],
    );
    return rows.map((row) => ({
      bookingId: row.booking_id,
      extraId: row.extra_id,
      businessId: row.business_id,
      position: Number(row.position),
      name: row.name,
      charge: row.charge,
      unitPriceMinor: Number(row.unit_price_minor),
      quantity: Number(row.quantity),
      items: Number(row.items),
    }));
  }
}
