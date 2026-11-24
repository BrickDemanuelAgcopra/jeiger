/**
 * `venue_rain_checks` and their redemptions — TASK-243f (`RST-7`; ADR-181 §5).
 * The rows `VenueRainCheckService` reads and writes, and the facts about a
 * booking it needs (its payment, its places); every rule is the service's.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  VenueRainCheckKindSchema,
  VenueRainCheckReasonSchema,
  VenueRainCheckUnitSchema,
  type VenueRainCheckKind,
  type VenueRainCheckReason,
  type VenueRainCheckUnit,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface VenueRainCheckRow {
  readonly id: string;
  readonly businessId: string;
  readonly bookingId: string;
  readonly holderUserId: string;
  readonly kind: VenueRainCheckKind;
  readonly reason: VenueRainCheckReason;
  readonly unit: VenueRainCheckUnit;
  readonly amount: number;
  readonly currency: string | null;
  readonly restrictions: string | null;
  readonly expiresAt: Date;
  readonly issuedAt: Date;
  /** The booking it was issued for was refunded: the check is void. */
  readonly refunded: boolean;
}

export interface VenueRainCheckRedemptionRow {
  readonly rainCheckId: string;
  readonly bookingId: string;
  readonly amount: number;
  readonly redeemedAt: Date;
}

/** What the service needs to know about a booking to issue or redeem against it. */
export interface VenueRainCheckBookingFacts {
  readonly id: string;
  readonly eventId: string;
  readonly businessId: string;
  readonly slotStart: Date;
  /** Requested, accepted, or held with its deadline ahead. */
  readonly standing: boolean;
  readonly partySize: number;
  /** Tee-time places held, when the booking holds any. */
  readonly places: number | null;
  readonly payment: {
    readonly status: string;
    readonly amountMinor: number;
    readonly currency: string;
  } | null;
}

export interface NewVenueRainCheck {
  readonly businessId: string;
  readonly bookingId: string;
  readonly holderUserId: string;
  readonly kind: VenueRainCheckKind;
  readonly reason: VenueRainCheckReason;
  readonly unit: VenueRainCheckUnit;
  readonly amount: number;
  readonly currency: string | null;
  readonly restrictions: string | null;
  readonly expiresAt: Date;
  readonly issuedBy: string;
  readonly issuedAt: Date;
}

interface RawCheck {
  id: string;
  business_id: string;
  booking_id: string;
  holder_user_id: string;
  kind: string;
  reason: string;
  unit: string;
  amount: string | number;
  currency: string | null;
  restrictions: string | null;
  expires_at: Date;
  issued_at: Date;
  refunded: boolean;
}

interface RawFacts {
  id: string;
  event_id: string;
  business_id: string;
  slot_start: Date;
  standing: boolean;
  party_size: number;
  places: number | null;
  pay_status: string | null;
  pay_amount: string | number | null;
  pay_currency: string | null;
}

/*
 * `refunded`: the booking it was issued for had its payment refunded, so the
 * check is void — a credit and a cash refund never stack.
 */
const CHECK_COLUMNS = `id, business_id, booking_id, holder_user_id, kind, reason, unit, amount,
  currency, restrictions, expires_at, issued_at,
  EXISTS (SELECT 1 FROM venue_booking_payments p
           WHERE p.booking_id = venue_rain_checks.booking_id AND p.status = 'refunded') AS refunded`;

/*
 * A booking stands while it is requested or accepted, or held with its
 * deadline ahead (a hold expires by being read, ADR-180).
 */
const FACTS = `SELECT b.id, b.event_id, b.business_id, b.slot_start, b.party_size,
    (b.status IN ('requested', 'accepted')
      OR (b.status = 'held' AND b.hold_expires_at > $NOW)) AS standing,
    t.places, p.status AS pay_status, p.amount_minor AS pay_amount, p.currency AS pay_currency
  FROM venue_bookings b
  LEFT JOIN venue_tee_places t ON t.booking_id = b.id
  LEFT JOIN venue_booking_payments p ON p.booking_id = b.id`;

function checkOf(raw: RawCheck): VenueRainCheckRow {
  return {
    id: raw.id,
    businessId: raw.business_id,
    bookingId: raw.booking_id,
    holderUserId: raw.holder_user_id,
    kind: VenueRainCheckKindSchema.parse(raw.kind),
    reason: VenueRainCheckReasonSchema.catch('other').parse(raw.reason),
    unit: VenueRainCheckUnitSchema.parse(raw.unit),
    amount: Number(raw.amount),
    currency: raw.currency?.trim() ?? null,
    restrictions: raw.restrictions,
    expiresAt: new Date(raw.expires_at),
    issuedAt: new Date(raw.issued_at),
    refunded: raw.refunded,
  };
}

function factsOf(raw: RawFacts): VenueRainCheckBookingFacts {
  return {
    id: raw.id,
    eventId: raw.event_id,
    businessId: raw.business_id,
    slotStart: new Date(raw.slot_start),
    standing: raw.standing,
    partySize: Number(raw.party_size),
    places: raw.places === null ? null : Number(raw.places),
    payment:
      raw.pay_status === null || raw.pay_currency === null
        ? null
        : {
            status: raw.pay_status,
            amountMinor: Number(raw.pay_amount),
            currency: raw.pay_currency.trim(),
          },
  };
}

@Injectable()
export class VenueRainCheckStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** One booking's facts, or `null`. */
  async bookingFacts(
    bookingId: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<VenueRainCheckBookingFacts | null> {
    const rows = await this.manager(manager).query<RawFacts[]>(
      `${FACTS.replace('$NOW', '$2')} WHERE b.id = $1`,
      [bookingId, now],
    );
    return rows[0] === undefined ? null : factsOf(rows[0]);
  }

  /** The venue's bookings standing in `[from, to)`: a closure's reach. */
  async standingBetween(
    businessId: string,
    from: Date,
    to: Date,
    now: Date,
    manager?: EntityManager,
  ): Promise<VenueRainCheckBookingFacts[]> {
    const rows = await this.manager(manager).query<RawFacts[]>(
      `${FACTS.replace('$NOW', '$4')}
        WHERE b.business_id = $1 AND b.slot_end > $2 AND b.slot_start < $3
          AND (b.status = 'accepted' OR (b.status = 'held' AND b.hold_expires_at > $4))
        ORDER BY b.slot_start, b.id`,
      [businessId, from, to, now],
    );
    return rows.map(factsOf);
  }

  /** Write a check once per (booking, kind); `null` when one was already there. */
  async insert(check: NewVenueRainCheck, manager?: EntityManager): Promise<string | null> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `INSERT INTO venue_rain_checks
         (business_id, booking_id, holder_user_id, kind, reason, unit, amount, currency,
          restrictions, expires_at, issued_by, issued_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (booking_id, kind) DO NOTHING
       RETURNING id`,
      [
        check.businessId,
        check.bookingId,
        check.holderUserId,
        check.kind,
        check.reason,
        check.unit,
        check.amount,
        check.currency,
        check.restrictions,
        check.expiresAt,
        check.issuedBy,
        check.issuedAt,
      ],
    );
    return rows[0]?.id ?? null;
  }

  async findById(id: string, manager?: EntityManager): Promise<VenueRainCheckRow | null> {
    const rows = await this.manager(manager).query<RawCheck[]>(
      `SELECT ${CHECK_COLUMNS} FROM venue_rain_checks WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : checkOf(rows[0]);
  }

  /** The check under its row lock, so two redemptions cannot both spend what is left. */
  async findForUpdate(id: string, manager: EntityManager): Promise<VenueRainCheckRow | null> {
    const rows = await manager.query<RawCheck[]>(
      `SELECT ${CHECK_COLUMNS} FROM venue_rain_checks WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] === undefined ? null : checkOf(rows[0]);
  }

  /** A venue's checks: those issued for or redeemed on one booking, or the latest hundred. */
  async forBusiness(businessId: string, bookingId?: string): Promise<VenueRainCheckRow[]> {
    const rows = await this.dataSource.query<RawCheck[]>(
      bookingId === undefined
        ? `SELECT ${CHECK_COLUMNS} FROM venue_rain_checks WHERE business_id = $1
            ORDER BY issued_at DESC, id LIMIT 100`
        : `SELECT ${CHECK_COLUMNS} FROM venue_rain_checks WHERE business_id = $1
             AND (booking_id = $2 OR EXISTS (
               SELECT 1 FROM venue_rain_check_redemptions r
                WHERE r.rain_check_id = venue_rain_checks.id AND r.booking_id = $2))
            ORDER BY issued_at DESC, id`,
      bookingId === undefined ? [businessId] : [businessId, bookingId],
    );
    return rows.map(checkOf);
  }

  /** The checks one organizer holds at one venue. */
  async forHolder(holderUserId: string, businessId: string): Promise<VenueRainCheckRow[]> {
    const rows = await this.dataSource.query<RawCheck[]>(
      `SELECT ${CHECK_COLUMNS} FROM venue_rain_checks
        WHERE holder_user_id = $1 AND business_id = $2
        ORDER BY issued_at DESC, id`,
      [holderUserId, businessId],
    );
    return rows.map(checkOf);
  }

  async redemptionsOf(
    ids: readonly string[],
    manager?: EntityManager,
  ): Promise<VenueRainCheckRedemptionRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.manager(manager).query<
      { rain_check_id: string; booking_id: string; amount: string | number; redeemed_at: Date }[]
    >(
      `SELECT rain_check_id, booking_id, amount, redeemed_at FROM venue_rain_check_redemptions
        WHERE rain_check_id = ANY($1::uuid[]) ORDER BY redeemed_at, id`,
      [ids],
    );
    return rows.map((row) => ({
      rainCheckId: row.rain_check_id,
      bookingId: row.booking_id,
      amount: Number(row.amount),
      redeemedAt: new Date(row.redeemed_at),
    }));
  }

  async addRedemption(
    input: {
      readonly rainCheckId: string;
      readonly bookingId: string;
      readonly amount: number;
      readonly redeemedBy: string;
      readonly redeemedAt: Date;
    },
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO venue_rain_check_redemptions
         (rain_check_id, booking_id, amount, redeemed_by, redeemed_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [input.rainCheckId, input.bookingId, input.amount, input.redeemedBy, input.redeemedAt],
    );
  }
}
