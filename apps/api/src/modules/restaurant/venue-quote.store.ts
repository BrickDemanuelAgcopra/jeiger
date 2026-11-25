/**
 * `venue_booking_quotes` — TASK-243e (`RST-4`, `RST-6`, `RST-7`; ADR-181 §4).
 * The rows `VenueQuoteService` reads and writes; every rule is the service's.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  VenueQuoteCancellationStepSchema,
  VenueQuoteLineSchema,
  VenueQuoteShotgunSchema,
  VenueQuoteStatusSchema,
  type VenueQuoteCancellationStep,
  type VenueQuoteLine,
  type VenueQuoteShotgun,
  type VenueQuoteStatus,
  type VenueQuoteWrite,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { z } from 'zod';

export interface VenueQuoteRow {
  readonly id: string;
  readonly bookingId: string;
  readonly businessId: string;
  readonly status: VenueQuoteStatus;
  readonly currency: string;
  readonly lines: VenueQuoteLine[];
  readonly totalMinor: number;
  readonly depositMinor: number;
  readonly depositDueAt: Date | null;
  readonly balanceDueAt: Date | null;
  readonly finalHeadcountAt: Date | null;
  readonly cancellation: VenueQuoteCancellationStep[];
  readonly expiresAt: Date;
  readonly note: string | null;
  /** TASK-243l: the shotgun start the quote names, if any. */
  readonly shotgun: VenueQuoteShotgun | null;
  readonly sentAt: Date;
  readonly decidedAt: Date | null;
}

interface RawRow {
  id: string;
  booking_id: string;
  business_id: string;
  status: string;
  currency: string;
  lines: unknown;
  total_minor: string | number;
  deposit_minor: string | number;
  deposit_due_at: Date | null;
  balance_due_at: Date | null;
  final_headcount_at: Date | null;
  cancellation: unknown;
  expires_at: Date;
  note: string | null;
  shotgun: unknown;
  sent_at: Date;
  decided_at: Date | null;
}

const COLUMNS = `id, booking_id, business_id, status, currency, lines, total_minor, deposit_minor,
  deposit_due_at, balance_due_at, final_headcount_at, cancellation, expires_at, note, shotgun,
  sent_at, decided_at`;

const date = (value: Date | string | null): Date | null =>
  value === null ? null : new Date(value);

function rowOf(raw: RawRow): VenueQuoteRow {
  const lines = z.array(VenueQuoteLineSchema).safeParse(raw.lines);
  const steps = z.array(VenueQuoteCancellationStepSchema).safeParse(raw.cancellation);
  const shotgun = raw.shotgun == null ? null : VenueQuoteShotgunSchema.safeParse(raw.shotgun);
  return {
    id: raw.id,
    bookingId: raw.booking_id,
    businessId: raw.business_id,
    status: VenueQuoteStatusSchema.catch('withdrawn').parse(raw.status),
    currency: raw.currency.trim(),
    lines: lines.success ? lines.data : [],
    totalMinor: Number(raw.total_minor),
    depositMinor: Number(raw.deposit_minor),
    depositDueAt: date(raw.deposit_due_at),
    balanceDueAt: date(raw.balance_due_at),
    finalHeadcountAt: date(raw.final_headcount_at),
    cancellation: steps.success ? steps.data : [],
    expiresAt: new Date(raw.expires_at),
    note: raw.note,
    shotgun: shotgun?.success === true ? shotgun.data : null,
    sentAt: new Date(raw.sent_at),
    decidedAt: date(raw.decided_at),
  };
}

@Injectable()
export class VenueQuoteStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The booking's latest quote, whatever its status. */
  async latestFor(bookingId: string, manager?: EntityManager): Promise<VenueQuoteRow | null> {
    const rows = await (manager ?? this.dataSource.manager).query<RawRow[]>(
      `SELECT ${COLUMNS} FROM venue_booking_quotes WHERE booking_id = $1
        ORDER BY sent_at DESC, id DESC LIMIT 1`,
      [bookingId],
    );
    return rows[0] === undefined ? null : rowOf(rows[0]);
  }

  /** Withdraw the standing `sent` quote and write a new one, in the caller's transaction. */
  async replace(
    input: {
      readonly bookingId: string;
      readonly businessId: string;
      readonly currency: string;
      readonly write: VenueQuoteWrite;
      readonly totalMinor: number;
      readonly sentBy: string;
      readonly now: Date;
    },
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE venue_booking_quotes SET status = 'withdrawn', decided_at = $2
        WHERE booking_id = $1 AND status = 'sent'`,
      [input.bookingId, input.now],
    );
    const { write } = input;
    await manager.query(
      `INSERT INTO venue_booking_quotes
         (booking_id, business_id, currency, lines, total_minor, deposit_minor, deposit_due_at,
          balance_due_at, final_headcount_at, cancellation, expires_at, note, sent_by, sent_at,
          shotgun)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15::jsonb)`,
      [
        input.bookingId,
        input.businessId,
        input.currency,
        JSON.stringify(write.lines),
        input.totalMinor,
        write.depositMinor,
        write.depositDueAt,
        write.balanceDueAt,
        write.finalHeadcountAt,
        JSON.stringify(write.cancellation),
        write.expiresAt,
        write.note,
        input.sentBy,
        input.now,
        write.shotgun == null ? null : JSON.stringify(write.shotgun),
      ],
    );
  }

  /**
   * Move a `sent` quote to `to`; true when this call moved it (a CTE, so the
   * count is the rows changed, never TypeORM's `[rows, count]`).
   */
  async decide(
    quoteId: string,
    to: 'accepted' | 'declined',
    actorId: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<boolean> {
    const moved = await (manager ?? this.dataSource.manager).query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE venue_booking_quotes SET status = $2, decided_by = $3, decided_at = $4
          WHERE id = $1 AND status = 'sent'
          RETURNING id
       ) SELECT id FROM moved`,
      [quoteId, to, actorId, now],
    );
    return moved.length > 0;
  }

  /** Put back an acceptance the booking refused (capacity, courts) so the quote stands again. */
  async reopen(quoteId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE venue_booking_quotes SET status = 'sent', decided_by = NULL, decided_at = NULL
        WHERE id = $1 AND status = 'accepted'`,
      [quoteId],
    );
  }

  /** The accepted quote a booking stands on, if any. */
  async acceptedFor(bookingId: string): Promise<VenueQuoteRow | null> {
    const rows = await this.dataSource.query<RawRow[]>(
      `SELECT ${COLUMNS} FROM venue_booking_quotes WHERE booking_id = $1 AND status = 'accepted'`,
      [bookingId],
    );
    return rows[0] === undefined ? null : rowOf(rows[0]);
  }
}
