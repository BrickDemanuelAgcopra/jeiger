/**
 * A venue's own hours on its courts — TASK-284 (`EVT-25`, `BIZ-11`; PRD §12
 * q1498 (3)).
 *
 * A block takes its units' cells for a span as a booking does, so the
 * calendar, the hold, the acceptance, the waitlist and the tournament holds
 * all see it through `VenueBookingStore.cellHolds`. It is written under the
 * venue lock after reading every live hold and block over the span (the same
 * `freeVenueUnits` rule), and the tables' own exclusion and triggers refuse
 * whatever slipped past (23P01 → `unit_taken`). It never touches a booking:
 * hours already booked are refused, never taken back.
 *
 * Off with `venue_availability_calendar` (the feature that shows them): every
 * route answers 404 then.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  freeVenueUnits,
  VENUE_BLOCKS_MAX,
  VENUE_CELL_KEY_STRIDE,
  type VenueBlock,
  type VenueBlockKind,
  type VenueBlockList,
  type VenueBlockRefusal,
  type VenueBlockWrite,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { VenueUnitsService } from '../business/venue/venue-units.service.js';
import { FlagsService } from '../flags/flags.service.js';
import { VenueBookingStore } from './venue-booking.store.js';

const EXCLUSION_VIOLATION = '23P01';

/** A block refused for a reason the dashboard words. */
export class VenueBlockRefusedError extends Error {
  constructor(readonly reason: VenueBlockRefusal) {
    super(`The block cannot be made: ${reason}.`);
    this.name = 'VenueBlockRefusedError';
  }
}

/** The calendar flag is off: the routes are a 404. */
export class VenueBlocksOffError extends Error {
  constructor() {
    super('Venue blocks are not available.');
    this.name = 'VenueBlocksOffError';
  }
}

interface BlockRow {
  id: string;
  venue_type_id: string;
  unit_ids: string[];
  kind: VenueBlockKind;
  note: string | null;
  slot_start: Date;
  slot_end: Date;
  created_at: Date;
}

function viewOf(row: BlockRow): VenueBlock {
  return {
    id: row.id,
    venueTypeId: row.venue_type_id,
    unitIds: [...row.unit_ids],
    start: new Date(row.slot_start).toISOString(),
    end: new Date(row.slot_end).toISOString(),
    kind: row.kind,
    note: row.note,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const SELECT = `SELECT id, venue_type_id, unit_ids, kind, note,
                       lower(slot) AS slot_start, upper(slot) AS slot_end, created_at
                  FROM venue_blocks`;

@Injectable()
export class VenueBlocksService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly units: VenueUnitsService,
    private readonly bookings: VenueBookingStore,
    private readonly flags: FlagsService,
  ) {}

  /** The blocks not over yet, soonest first. */
  async list(businessId: string, now: Date = new Date()): Promise<VenueBlockList> {
    await this.assertOn();
    const rows = await this.dataSource.query<BlockRow[]>(
      `${SELECT} WHERE business_id = $1 AND upper(slot) > $2 ORDER BY lower(slot), id LIMIT $3`,
      [businessId, now, VENUE_BLOCKS_MAX],
    );
    return { blocks: rows.map(viewOf) };
  }

  /** Keep the hours on these units for the venue. */
  async create(
    businessId: string,
    input: VenueBlockWrite,
    actorId: string | null,
    now: Date = new Date(),
  ): Promise<VenueBlock> {
    await this.assertOn();
    const offered = (await this.units.unitsOf(businessId, input.venueTypeId)).filter(
      (unit) => unit.status === 'active',
    );
    const chosen = input.unitIds.map((id) => offered.find((unit) => unit.id === id));
    if (chosen.some((unit) => unit === undefined)) {
      throw new VenueBlockRefusedError('unknown_unit');
    }
    const units = chosen.filter((unit) => unit !== undefined);
    const slot = { start: new Date(input.start), end: new Date(input.end) };

    try {
      return await this.dataSource.transaction(async (manager) => {
        await this.bookings.lockVenue(businessId, manager);
        await this.bookings.deleteLapsedHolds(businessId, now, manager);
        const upcoming = await manager.query<{ n: string }[]>(
          `SELECT count(*) AS n FROM venue_blocks WHERE business_id = $1 AND upper(slot) > $2`,
          [businessId, now],
        );
        if (Number(upcoming[0]?.n ?? 0) >= VENUE_BLOCKS_MAX) {
          throw new VenueBlockRefusedError('too_many');
        }
        const holds = await this.bookings.cellHolds(businessId, slot.start, slot.end, now, manager);
        if (freeVenueUnits(units, holds, slot).length !== units.length) {
          throw new VenueBlockRefusedError('unit_taken');
        }
        // Two units sharing a cell (a full court over its halves) block it once.
        const cells = new Map<string, { spaceId: string; cell: number; key: string }>();
        for (const unit of units) {
          for (const cell of unit.cells) {
            cells.set(`${unit.spaceId}:${String(cell)}`, {
              spaceId: unit.spaceId,
              cell,
              key: String(unit.cellBase * VENUE_CELL_KEY_STRIDE + cell),
            });
          }
        }
        const created = await manager.query<BlockRow[]>(
          `INSERT INTO venue_blocks (business_id, venue_type_id, unit_ids, kind, note, slot, created_by)
           VALUES ($1, $2, $3::uuid[], $4, $5, tstzrange($6, $7, '[)'), $8)
           RETURNING id, venue_type_id, unit_ids, kind, note,
                     lower(slot) AS slot_start, upper(slot) AS slot_end, created_at`,
          [
            businessId,
            input.venueTypeId,
            units.map((unit) => unit.id),
            input.kind,
            input.note === undefined || input.note === null || input.note === ''
              ? null
              : input.note,
            slot.start,
            slot.end,
            actorId,
          ],
        );
        const row = created[0];
        if (row === undefined) throw new Error('The block was not written.');
        const list = [...cells.values()];
        await manager.query(
          `INSERT INTO venue_block_cells (block_id, business_id, space_id, cell, cell_key, slot)
           SELECT $1, $2, s.space_id, s.cell, int8range(s.key, s.key + 1), tstzrange($6, $7, '[)')
             FROM unnest($3::uuid[], $4::smallint[], $5::bigint[]) AS s(space_id, cell, key)`,
          [
            row.id,
            businessId,
            list.map((item) => item.spaceId),
            list.map((item) => item.cell),
            list.map((item) => item.key),
            slot.start,
            slot.end,
          ],
        );
        return viewOf(row);
      });
    } catch (error) {
      if ((error as { code?: string }).code === EXCLUSION_VIOLATION) {
        throw new VenueBlockRefusedError('unit_taken');
      }
      throw error;
    }
  }

  /** Give the hours back. A block already gone is not an error. */
  async remove(businessId: string, blockId: string): Promise<void> {
    await this.assertOn();
    await this.dataSource.transaction(async (manager) => {
      await this.bookings.lockVenue(businessId, manager);
      await manager.query(`DELETE FROM venue_blocks WHERE id = $1 AND business_id = $2`, [
        blockId,
        businessId,
      ]);
    });
  }

  private async assertOn(): Promise<void> {
    if (!(await this.flags.isOn('venue_availability_calendar'))) throw new VenueBlocksOffError();
  }
}
