/**
 * A venue's promo codes — TASK-287 (`BIZ-11`, `EVT-26`; PRD §12 q1498 (9)).
 *
 * The venue makes a code (a percentage or an amount off the courts, for one
 * offer or all, a window, a number of uses) and stops or restarts it; codes
 * are never deleted, because a booking's copy names the one it used. An
 * organizer's code is applied **inside the hold's transaction, under the
 * venue lock**: the code row is locked, its uses counted, the refusal decided
 * by the one rule (`venuePromoRefusal`) and its terms copied onto the booking
 * (`venue_booking_promos`). A use is a copy whose booking still stands (a hold
 * only while unexpired), so a lapsed or cancelled hold gives its use back with
 * nothing to undo. The discount itself is taken when the booking's payment
 * opens (`venuePromoDiscount` on the courts' amount) and written back beside
 * the copy for both views.
 *
 * Every route and the hold refuse while `venue_promo_codes` is off; the hold
 * then draws no box.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ACTIVE_VENUE_BOOKING_STATUSES,
  venuePromoCodeKey,
  venuePromoRefusal,
  VENUE_PROMOS_MAX,
  type VenuePromo,
  type VenuePromoKind,
  type VenuePromoList,
  type VenuePromoRefusal,
  type VenuePromoWrite,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import { FlagsService } from '../flags/flags.service.js';

const UNIQUE_VIOLATION = '23505';

/** A code the organizer typed does not apply. */
export class VenuePromoRefusedError extends Error {
  constructor(readonly reason: VenuePromoRefusal) {
    super(`The promo code does not apply: ${reason}.`);
    this.name = 'VenuePromoRefusedError';
  }
}

/** The venue's own write was refused. */
export class VenuePromoRejectedError extends Error {
  constructor(
    readonly reason: 'off' | 'code_taken' | 'too_many' | 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'VenuePromoRejectedError';
  }
}

/** The terms a booking took, and what they took off once its payment opened. */
export interface VenueBookingPromo {
  readonly code: string;
  readonly kind: VenuePromoKind;
  readonly percentBp: number | null;
  readonly amountMinor: number | null;
  readonly discountMinor: number | null;
}

interface PromoRow {
  id: string;
  code: string;
  kind: VenuePromoKind;
  percent_bp: number | null;
  amount_minor: string | number | null;
  venue_type_id: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  max_uses: number | null;
  active: boolean;
  created_at: Date;
  used?: string | number;
}

const STATUSES = `ARRAY[${ACTIVE_VENUE_BOOKING_STATUSES.map((status) => `'${status}'`).join(', ')}]`;

/** Bookings standing on a code at `$n` (a hold only while it has not lapsed). */
function usedSql(promoRef: string, nowParam: string): string {
  return `(SELECT count(*) FROM venue_booking_promos p
             JOIN venue_bookings b ON b.id = p.booking_id
            WHERE p.promo_id = ${promoRef}
              AND b.status = ANY(${STATUSES})
              AND NOT (b.status = 'held' AND b.hold_expires_at IS NOT NULL
                       AND b.hold_expires_at <= ${nowParam}))`;
}

function viewOf(row: PromoRow): VenuePromo {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    percentBp: row.percent_bp === null ? null : Number(row.percent_bp),
    amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
    venueTypeId: row.venue_type_id,
    startsAt: row.starts_at === null ? null : new Date(row.starts_at).toISOString(),
    endsAt: row.ends_at === null ? null : new Date(row.ends_at).toISOString(),
    maxUses: row.max_uses === null ? null : Number(row.max_uses),
    used: Number(row.used ?? 0),
    active: row.active,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

@Injectable()
export class VenuePromosService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly offers: VenueOffersService,
    private readonly flags: FlagsService,
  ) {}

  /** Is the capability on (the hold's box, the routes' writes)? */
  async isOn(): Promise<boolean> {
    return this.flags.isOn('venue_promo_codes');
  }

  /** Every code of the venue, newest first, with its live uses. */
  async list(businessId: string, now: Date = new Date()): Promise<VenuePromoList> {
    const [rows, currency] = await Promise.all([
      this.dataSource.query<PromoRow[]>(
        `SELECT c.*, ${usedSql('c.id', '$2')} AS used
           FROM venue_promo_codes c
          WHERE c.business_id = $1
          ORDER BY c.created_at DESC, c.id
          LIMIT ${String(VENUE_PROMOS_MAX)}`,
        [businessId, now],
      ),
      this.offers.pricingCurrency(businessId),
    ]);
    return { promos: rows.map(viewOf), currency };
  }

  async create(
    businessId: string,
    input: VenuePromoWrite,
    actorId: string | null,
  ): Promise<VenuePromo> {
    await this.assertOn();
    try {
      return await this.dataSource.transaction(async (manager) => {
        await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 7))`, [businessId]);
        const count = await manager.query<{ n: string }[]>(
          `SELECT count(*) AS n FROM venue_promo_codes WHERE business_id = $1`,
          [businessId],
        );
        if (Number(count[0]?.n ?? 0) >= VENUE_PROMOS_MAX) {
          throw new VenuePromoRejectedError(
            'too_many',
            `A venue keeps at most ${String(VENUE_PROMOS_MAX)} codes.`,
          );
        }
        const rows = await manager.query<PromoRow[]>(
          `INSERT INTO venue_promo_codes
             (business_id, code, kind, percent_bp, amount_minor, venue_type_id,
              starts_at, ends_at, max_uses, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [
            businessId,
            venuePromoCodeKey(input.code),
            input.kind,
            input.kind === 'percent' ? input.percentBp : null,
            input.kind === 'amount' ? input.amountMinor : null,
            input.venueTypeId,
            input.startsAt,
            input.endsAt,
            input.maxUses,
            actorId,
          ],
        );
        const row = rows[0];
        if (row === undefined) throw new Error('The code was not written.');
        return viewOf(row);
      });
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new VenuePromoRejectedError('code_taken', 'This venue already has that code.');
      }
      throw error;
    }
  }

  /** Stop or restart a code; bookings that took it keep their discount. */
  async setActive(
    businessId: string,
    promoId: string,
    active: boolean,
    now: Date = new Date(),
  ): Promise<VenuePromo> {
    await this.assertOn();
    const rows = await this.dataSource.query<PromoRow[]>(
      `WITH changed AS (
         UPDATE venue_promo_codes SET active = $3
          WHERE id = $1 AND business_id = $2
         RETURNING *
       )
       SELECT c.*, ${usedSql('c.id', '$4')} AS used FROM changed c`,
      [promoId, businessId, active, now],
    );
    const row = rows[0];
    if (row === undefined) throw new VenuePromoRejectedError('not_found', 'No such code.');
    return viewOf(row);
  }

  /**
   * Inside the hold's transaction, under the venue lock: apply `code` to the
   * new booking, or throw `VenuePromoRefusedError` (the hold then rolls back).
   */
  async applyIn(
    manager: EntityManager,
    booking: { readonly id: string; readonly businessId: string },
    venueTypeId: string,
    code: string,
    now: Date,
  ): Promise<void> {
    if (!(await this.isOn())) throw new VenuePromoRefusedError('inactive');
    const rows = await manager.query<PromoRow[]>(
      `SELECT * FROM venue_promo_codes WHERE business_id = $1 AND code = $2 FOR UPDATE`,
      [booking.businessId, venuePromoCodeKey(code)],
    );
    const row = rows[0];
    if (row === undefined) throw new VenuePromoRefusedError('unknown');
    const used = await manager.query<{ n: string }[]>(`SELECT ${usedSql('$1', '$2')} AS n`, [
      row.id,
      now,
    ]);
    const refusal = venuePromoRefusal(
      {
        active: row.active,
        startsAt: row.starts_at === null ? null : new Date(row.starts_at),
        endsAt: row.ends_at === null ? null : new Date(row.ends_at),
        venueTypeId: row.venue_type_id,
        maxUses: row.max_uses === null ? null : Number(row.max_uses),
      },
      { now, venueTypeId, used: Number(used[0]?.n ?? 0) },
    );
    if (refusal !== null) throw new VenuePromoRefusedError(refusal);
    await manager.query(
      `INSERT INTO venue_booking_promos (booking_id, promo_id, code, kind, percent_bp, amount_minor)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [booking.id, row.id, row.code, row.kind, row.percent_bp, row.amount_minor],
    );
  }

  /** The terms a booking took, if any. */
  async forBooking(bookingId: string): Promise<VenueBookingPromo | null> {
    const rows = await this.dataSource.query<
      {
        code: string;
        kind: VenuePromoKind;
        percent_bp: number | null;
        amount_minor: string | number | null;
        discount_minor: string | number | null;
      }[]
    >(
      `SELECT code, kind, percent_bp, amount_minor, discount_minor
         FROM venue_booking_promos WHERE booking_id = $1`,
      [bookingId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      code: row.code,
      kind: row.kind,
      percentBp: row.percent_bp === null ? null : Number(row.percent_bp),
      amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
      discountMinor: row.discount_minor === null ? null : Number(row.discount_minor),
    };
  }

  /** What the code took off, once — written when the booking's payment opens. */
  async recordDiscount(bookingId: string, discountMinor: number): Promise<void> {
    await this.dataSource.query(
      `UPDATE venue_booking_promos SET discount_minor = $2
        WHERE booking_id = $1 AND discount_minor IS NULL`,
      [bookingId, discountMinor],
    );
  }

  private async assertOn(): Promise<void> {
    if (!(await this.isOn())) {
      throw new VenuePromoRejectedError('off', 'Promo codes are not available yet.');
    }
  }
}
