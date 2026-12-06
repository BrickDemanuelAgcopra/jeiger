/**
 * Golf tee sheets — TASK-243c (`RST-7`; PRD §12 q1350, ADR-181 §3).
 *
 * The owner's half: a golf offer (a `business_venue_types` row whose type is
 * sold by player place) states its tee sheet and its dated blocks here, from the
 * dashboard's venue page (`permission.business.edit`). The booking half — what is
 * free at a tee time, holding places — reads the sheet through `sheetFor` and
 * `blocksBetween` and lives in `modules/restaurant` (`VenueTeeService`).
 *
 * Behind `venue_tee_sheets`, asked here: the routes carry no `@Requires()`
 * (stating a tee sheet sells nothing a plan sells; the venue type itself was the
 * `venue.book` write).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  PUBLIC_BUSINESS_STATUSES,
  teeClockMinutes,
  teeClockOf,
  venueBookingModelOf,
  VenueTeePairingSchema,
  VenueTeeProductSchema,
  VenueTeeBlockReasonSchema,
  type VenueTeeBlock,
  type VenueTeeBlockWrite,
  type VenueTeeSheet,
  type VenueTeeSheetView,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { z } from 'zod';

import { FlagsService } from '../../flags/flags.service.js';
import { VenueTypeService } from '../../taxonomy/venue-types/venue-type.service.js';
import { BusinessStore } from '../business.store.js';
import { HoursService } from '../hours/hours.service.js';
import { VenueRejectedError } from './venue-rejected.error.js';

/** How far ahead the dashboard lists blocks (a season). */
const BLOCKS_AHEAD_MS = 400 * 86_400_000;

interface SheetRow {
  first_tee_min: number;
  last_tee_min: number;
  interval_min: number;
  days: number[] | string;
  players_per_tee_time: number;
  min_players: number;
  pairing: string;
  products: unknown;
  turn_min: number | null;
  crossover: boolean;
}

interface BlockRow {
  id: string;
  starts_at: Date;
  ends_at: Date;
  reason: string;
  note: string | null;
}

/** What the booking half needs about one golf offer. */
export interface VenueTeeOffer {
  readonly sheet: VenueTeeSheet;
  readonly timezone: string | null;
  /** The venue's pricing currency, when it states one. */
  readonly currency: string | null;
  readonly cancelCutoffHours: number | null;
}

@Injectable()
export class TeeSheetsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly types: VenueTypeService,
    private readonly hours: HoursService,
    private readonly flags: FlagsService,
  ) {}

  /** The dashboard's read: the sheet (null before one is saved) and the blocks ahead. */
  async view(
    businessId: string,
    venueTypeId: string,
    now = new Date(),
  ): Promise<VenueTeeSheetView> {
    await this.assertGolfOffer(businessId, venueTypeId);
    const [sheet, blocks, timezone] = await Promise.all([
      this.readSheet(businessId, venueTypeId),
      this.blocksBetween(businessId, venueTypeId, now, new Date(now.getTime() + BLOCKS_AHEAD_MS)),
      this.timezoneOf(businessId),
    ]);
    return { venueTypeId, timezone, sheet, blocks };
  }

  /** Replace the sheet. */
  async put(
    businessId: string,
    venueTypeId: string,
    sheet: VenueTeeSheet,
    actorId: string,
  ): Promise<VenueTeeSheetView> {
    await this.assertGolfOffer(businessId, venueTypeId);
    await this.dataSource.query(
      `INSERT INTO venue_tee_sheets
         (business_id, venue_type_id, first_tee_min, last_tee_min, interval_min, days,
          players_per_tee_time, min_players, pairing, products, updated_by, updated_at, turn_min, crossover)
       VALUES ($1, $2, $3, $4, $5, $6::smallint[], $7, $8, $9, $10::jsonb, $11, now(), $12, $13)
       ON CONFLICT (business_id, venue_type_id) DO UPDATE SET
         first_tee_min = EXCLUDED.first_tee_min,
         last_tee_min = EXCLUDED.last_tee_min,
         interval_min = EXCLUDED.interval_min,
         days = EXCLUDED.days,
         players_per_tee_time = EXCLUDED.players_per_tee_time,
         min_players = EXCLUDED.min_players,
         pairing = EXCLUDED.pairing,
         products = EXCLUDED.products,
         turn_min = EXCLUDED.turn_min,
         crossover = EXCLUDED.crossover,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [
        businessId,
        venueTypeId,
        teeClockMinutes(sheet.firstTee),
        teeClockMinutes(sheet.lastTee),
        sheet.intervalMin,
        [...sheet.days].toSorted((a, b) => a - b),
        sheet.playersPerTeeTime,
        sheet.minPlayers,
        sheet.pairing,
        JSON.stringify(sheet.products),
        actorId,
        sheet.turnMin ?? null,
        sheet.crossover === true,
      ],
    );
    return this.view(businessId, venueTypeId);
  }

  async addBlock(
    businessId: string,
    venueTypeId: string,
    block: VenueTeeBlockWrite,
    actorId: string,
  ): Promise<VenueTeeSheetView> {
    await this.assertGolfOffer(businessId, venueTypeId);
    await this.dataSource.query(
      `INSERT INTO venue_tee_blocks (business_id, venue_type_id, starts_at, ends_at, reason, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        businessId,
        venueTypeId,
        new Date(block.startsAt),
        new Date(block.endsAt),
        block.reason,
        block.note ?? null,
        actorId,
      ],
    );
    return this.view(businessId, venueTypeId);
  }

  /**
   * TASK-243l: close the sheet for an accepted shotgun outing. Keyed by the
   * booking (a partial unique index), so a retried acceptance writes one block.
   */
  async addShotgunBlock(input: {
    readonly businessId: string;
    readonly venueTypeId: string;
    readonly bookingId: string;
    readonly startsAt: Date;
    readonly endsAt: Date;
    readonly note: string;
    readonly actorId: string;
    /** TASK-247b (q1412): `tournament` for a tournament's accepted round; `shotgun` otherwise. */
    readonly reason?: 'shotgun' | 'tournament';
  }): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO venue_tee_blocks
         (business_id, venue_type_id, starts_at, ends_at, reason, note, created_by, booking_id)
       VALUES ($1, $2, $3, $4, $8, $5, $6, $7)
       ON CONFLICT (booking_id) WHERE booking_id IS NOT NULL DO NOTHING`,
      [
        input.businessId,
        input.venueTypeId,
        input.startsAt,
        input.endsAt,
        input.note,
        input.actorId,
        input.bookingId,
        input.reason ?? 'shotgun',
      ],
    );
  }

  /** TASK-243l: reopen the tee times a shotgun outing's acceptance closed. */
  async removeShotgunBlock(
    bookingId: string,
    reason: 'shotgun' | 'tournament' = 'shotgun',
  ): Promise<void> {
    await this.dataSource.query(
      `DELETE FROM venue_tee_blocks WHERE booking_id = $1 AND reason = $2`,
      [bookingId, reason],
    );
  }

  async removeBlock(
    businessId: string,
    venueTypeId: string,
    blockId: string,
  ): Promise<VenueTeeSheetView> {
    await this.assertGolfOffer(businessId, venueTypeId);
    const removed = await this.dataSource.query<{ id: string }[]>(
      `WITH gone AS (
         DELETE FROM venue_tee_blocks
          WHERE id = $1 AND business_id = $2 AND venue_type_id = $3
          RETURNING id
       ) SELECT id FROM gone`,
      [blockId, businessId, venueTypeId],
    );
    if (removed.length === 0) throw new VenueRejectedError('not_found', 'No such block.');
    return this.view(businessId, venueTypeId);
  }

  /*
   * ------------------------------------------------------ the booking half
   */

  /**
   * The sheet a golf offer books by, or `undefined` when the flag is off, the
   * type is not sold by place, or no sheet is saved — the booking then falls
   * back to a request, as before TASK-243c.
   */
  async sheetFor(businessId: string, venueTypeId: string): Promise<VenueTeeOffer | undefined> {
    if (!(await this.flags.isOn('venue_tee_sheets'))) return undefined;
    const type = await this.types.get(venueTypeId);
    if (type === undefined || venueBookingModelOf(type) !== 'places') return undefined;
    const sheet = await this.readSheet(businessId, venueTypeId);
    if (sheet === null) return undefined;
    const [business, offer] = await Promise.all([
      this.store.findById(businessId),
      this.dataSource.query<{ cancel_cutoff_hours: number | null }[]>(
        `SELECT cancel_cutoff_hours FROM business_venue_types
          WHERE business_id = $1 AND venue_type_id = $2`,
        [businessId, venueTypeId],
      ),
    ]);
    // TASK-266: a listing that is not live (an add's `pending` row) sells no
    // tee times, and its public tee-time read answers nothing.
    if (
      business === undefined ||
      offer.length === 0 ||
      !PUBLIC_BUSINESS_STATUSES.includes(business.status)
    ) {
      return undefined;
    }
    const currency = (business.venuePricing as { currency?: unknown } | null | undefined)?.currency;
    const cutoff = offer[0]?.cancel_cutoff_hours;
    return {
      sheet,
      timezone: await this.hours.timezoneOf(business),
      currency: typeof currency === 'string' && currency.length === 3 ? currency : null,
      cancelCutoffHours: cutoff == null ? null : Number(cutoff),
    };
  }

  /** The blocks overlapping `[from, to)`. */
  async blocksBetween(
    businessId: string,
    venueTypeId: string,
    from: Date,
    to: Date,
  ): Promise<VenueTeeBlock[]> {
    const rows = await this.dataSource.query<BlockRow[]>(
      `SELECT id, starts_at, ends_at, reason, note
         FROM venue_tee_blocks
        WHERE business_id = $1 AND venue_type_id = $2 AND starts_at < $4 AND ends_at > $3
        ORDER BY starts_at, id`,
      [businessId, venueTypeId, from, to],
    );
    return rows.map((row) => ({
      id: row.id,
      startsAt: new Date(row.starts_at).toISOString(),
      endsAt: new Date(row.ends_at).toISOString(),
      reason: VenueTeeBlockReasonSchema.catch('other').parse(row.reason),
      note: row.note,
    }));
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private async timezoneOf(businessId: string): Promise<string | null> {
    const business = await this.store.findById(businessId);
    return business === undefined ? null : this.hours.timezoneOf(business);
  }

  private async readSheet(businessId: string, venueTypeId: string): Promise<VenueTeeSheet | null> {
    const rows = await this.dataSource.query<SheetRow[]>(
      `SELECT first_tee_min, last_tee_min, interval_min, days, players_per_tee_time,
              min_players, pairing, products, turn_min, crossover
         FROM venue_tee_sheets WHERE business_id = $1 AND venue_type_id = $2`,
      [businessId, venueTypeId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const products = z.array(VenueTeeProductSchema).safeParse(row.products);
    return {
      firstTee: teeClockOf(Number(row.first_tee_min)),
      lastTee: teeClockOf(Number(row.last_tee_min)),
      intervalMin: Number(row.interval_min),
      days: daysOf(row.days),
      playersPerTeeTime: Number(row.players_per_tee_time),
      minPlayers: Number(row.min_players),
      pairing: VenueTeePairingSchema.catch('open').parse(row.pairing),
      products: products.success ? products.data : [],
      turnMin: row.turn_min === null ? null : Number(row.turn_min),
      crossover: row.crossover === true,
    };
  }

  /** Flag on, the listing offers this type, and the type is sold by player place. */
  private async assertGolfOffer(businessId: string, venueTypeId: string): Promise<void> {
    if (!(await this.flags.isOn('venue_tee_sheets'))) {
      throw new VenueRejectedError('invalid', 'Tee sheets are not open yet.');
    }
    const [offer, type] = await Promise.all([
      this.dataSource.query<{ venue_type_id: string }[]>(
        `SELECT venue_type_id FROM business_venue_types WHERE business_id = $1 AND venue_type_id = $2`,
        [businessId, venueTypeId],
      ),
      this.types.get(venueTypeId),
    ]);
    if (offer.length === 0 || type === undefined) {
      throw new VenueRejectedError('not_found', 'This listing does not offer that venue type.');
    }
    if (venueBookingModelOf(type) !== 'places') {
      throw new VenueRejectedError(
        'invalid',
        `${type.name} is booked by unit, so it has no tee sheet.`,
      );
    }
  }
}

/** node-postgres reads a `smallint[]` as numbers; a driver that answers the text form still parses. */
function daysOf(value: number[] | string): number[] {
  if (Array.isArray(value)) return value.map(Number);
  return value
    .replace(/[{}]/g, '')
    .split(',')
    .filter((part) => part !== '')
    .map(Number);
}
