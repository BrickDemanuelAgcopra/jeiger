/**
 * `venue_leagues` and `venue_league_weeks` — TASK-243m (`RST-6`, `RST-7`;
 * ADR-181 §5). The rows `VenueLeagueService` reads and writes; every rule is
 * the service's (and `@jeiger/contracts`' `venue-leagues.ts`).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  VenueLeagueBookingRefusalSchema,
  VenueLeagueStatusSchema,
  type VenueLeagueBookingRefusal,
  type VenueLeagueStatus,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface VenueLeagueRow {
  readonly id: string;
  readonly seriesId: string;
  readonly businessId: string;
  readonly organizerUserId: string | null;
  readonly venueTypeId: string;
  readonly weeks: number;
  readonly status: VenueLeagueStatus;
  readonly chargeLeadHours: number;
  readonly retryHours: readonly number[];
  readonly createdAt: Date;
  readonly cancelledAt: Date | null;
}

export interface VenueLeagueWeekRow {
  readonly id: string;
  readonly leagueId: string;
  readonly weekNo: number;
  readonly eventId: string;
  readonly startsAt: Date;
  readonly bookingId: string | null;
  readonly bookingRefusal: VenueLeagueBookingRefusal | null;
  readonly chargeAt: Date;
  readonly attempts: number;
  readonly nextAttemptAt: Date | null;
  readonly attemptTransactionId: string | null;
  readonly lastFailure: string | null;
  /** The week's booking and payment, as they stand (joined, not stored). */
  readonly bookingStatus: string | null;
  readonly paymentStatus: string | null;
  readonly amountMinor: number | null;
  readonly currency: string | null;
}

/** TASK-248b (q1426): a league week's accepted booking — its slot and its units' labels. */
export interface VenueLeagueBookedWeek {
  readonly slotStart: Date;
  readonly slotEnd: Date;
  readonly unitLabels: string[];
}

export interface NewVenueLeague {
  readonly seriesId: string;
  readonly businessId: string;
  readonly organizerUserId: string;
  readonly venueTypeId: string;
  readonly weeks: number;
  readonly chargeLeadHours: number;
  readonly retryHours: readonly number[];
}

export interface NewVenueLeagueWeek {
  readonly weekNo: number;
  readonly eventId: string;
  readonly startsAt: Date;
  readonly chargeAt: Date;
}

interface RawLeague {
  id: string;
  series_id: string;
  business_id: string;
  organizer_user_id: string | null;
  venue_type_id: string;
  weeks: number;
  status: string;
  charge_lead_hours: number;
  retry_hours: number[] | null;
  created_at: Date;
  cancelled_at: Date | null;
}

interface RawWeek {
  id: string;
  league_id: string;
  week_no: number;
  event_id: string;
  starts_at: Date;
  booking_id: string | null;
  booking_refusal: string | null;
  charge_at: Date;
  attempts: number;
  next_attempt_at: Date | null;
  attempt_transaction_id: string | null;
  last_failure: string | null;
  booking_status: string | null;
  payment_status: string | null;
  amount_minor: string | number | null;
  currency: string | null;
}

const LEAGUE_COLUMNS = `id, series_id, business_id, organizer_user_id, venue_type_id, weeks, status,
  charge_lead_hours, retry_hours, created_at, cancelled_at`;

const WEEKS = `SELECT w.id, w.league_id, w.week_no, w.event_id, w.starts_at, w.booking_id,
    w.booking_refusal, w.charge_at, w.attempts, w.next_attempt_at, w.attempt_transaction_id,
    w.last_failure, b.status AS booking_status, p.status AS payment_status,
    p.amount_minor, p.currency
  FROM venue_league_weeks w
  LEFT JOIN venue_bookings b ON b.id = w.booking_id
  LEFT JOIN venue_booking_payments p ON p.booking_id = w.booking_id`;

function leagueOf(raw: RawLeague): VenueLeagueRow {
  return {
    id: raw.id,
    seriesId: raw.series_id,
    businessId: raw.business_id,
    organizerUserId: raw.organizer_user_id,
    venueTypeId: raw.venue_type_id,
    weeks: Number(raw.weeks),
    status: VenueLeagueStatusSchema.parse(raw.status),
    chargeLeadHours: Number(raw.charge_lead_hours),
    retryHours: (raw.retry_hours ?? []).map(Number),
    createdAt: new Date(raw.created_at),
    cancelledAt: raw.cancelled_at === null ? null : new Date(raw.cancelled_at),
  };
}

function weekOf(raw: RawWeek): VenueLeagueWeekRow {
  return {
    id: raw.id,
    leagueId: raw.league_id,
    weekNo: Number(raw.week_no),
    eventId: raw.event_id,
    startsAt: new Date(raw.starts_at),
    bookingId: raw.booking_id,
    bookingRefusal:
      raw.booking_refusal === null
        ? null
        : VenueLeagueBookingRefusalSchema.catch('other').parse(raw.booking_refusal),
    chargeAt: new Date(raw.charge_at),
    attempts: Number(raw.attempts),
    nextAttemptAt: raw.next_attempt_at === null ? null : new Date(raw.next_attempt_at),
    attemptTransactionId: raw.attempt_transaction_id,
    lastFailure: raw.last_failure,
    bookingStatus: raw.booking_status,
    paymentStatus: raw.payment_status,
    amountMinor: raw.amount_minor === null ? null : Number(raw.amount_minor),
    currency: raw.currency?.trim() ?? null,
  };
}

@Injectable()
export class VenueLeagueStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(run: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(run);
  }

  /** Throws `23505` when the series already has a league that is not cancelled. */
  async insertLeague(league: NewVenueLeague, manager?: EntityManager): Promise<VenueLeagueRow> {
    const rows = await this.manager(manager).query<RawLeague[]>(
      `INSERT INTO venue_leagues
         (series_id, business_id, organizer_user_id, venue_type_id, weeks, charge_lead_hours, retry_hours)
       VALUES ($1, $2, $3, $4, $5, $6, $7::int[])
       RETURNING ${LEAGUE_COLUMNS}`,
      [
        league.seriesId,
        league.businessId,
        league.organizerUserId,
        league.venueTypeId,
        league.weeks,
        league.chargeLeadHours,
        [...league.retryHours],
      ],
    );
    const [row] = rows;
    /* c8 ignore next -- an INSERT … RETURNING answers its row */
    if (row === undefined) throw new Error('venue_leagues: the insert returned nothing');
    return leagueOf(row);
  }

  /** Weeks not yet written are added; a week already written is left as it is. */
  async insertWeeks(
    leagueId: string,
    weeks: readonly NewVenueLeagueWeek[],
    manager?: EntityManager,
  ): Promise<void> {
    if (weeks.length === 0) return;
    await this.manager(manager).query(
      `INSERT INTO venue_league_weeks (league_id, week_no, event_id, starts_at, charge_at)
       SELECT $1, w.week_no, w.event_id, w.starts_at, w.charge_at
         FROM unnest($2::int[], $3::uuid[], $4::timestamptz[], $5::timestamptz[])
           AS w(week_no, event_id, starts_at, charge_at)
       ON CONFLICT DO NOTHING`,
      [
        leagueId,
        weeks.map((week) => week.weekNo),
        weeks.map((week) => week.eventId),
        weeks.map((week) => week.startsAt),
        weeks.map((week) => week.chargeAt),
      ],
    );
  }

  /** The series' league that is not cancelled, else its latest cancelled one. */
  async forSeries(seriesId: string, manager?: EntityManager): Promise<VenueLeagueRow | null> {
    const rows = await this.manager(manager).query<RawLeague[]>(
      `SELECT ${LEAGUE_COLUMNS} FROM venue_leagues WHERE series_id = $1
        ORDER BY (status = 'cancelled'), created_at DESC LIMIT 1`,
      [seriesId],
    );
    return rows[0] === undefined ? null : leagueOf(rows[0]);
  }

  async lockLeague(id: string, manager: EntityManager): Promise<VenueLeagueRow | null> {
    const rows = await manager.query<RawLeague[]>(
      `SELECT ${LEAGUE_COLUMNS} FROM venue_leagues WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] === undefined ? null : leagueOf(rows[0]);
  }

  async findLeague(id: string, manager?: EntityManager): Promise<VenueLeagueRow | null> {
    const rows = await this.manager(manager).query<RawLeague[]>(
      `SELECT ${LEAGUE_COLUMNS} FROM venue_leagues WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : leagueOf(rows[0]);
  }

  async cancelLeague(
    id: string,
    actorId: string | null,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE venue_leagues SET status = 'cancelled', cancelled_at = $2, cancelled_by = $3
        WHERE id = $1 AND status = 'active'`,
      [id, now, actorId],
    );
    // No later attempt is made for any week of it.
    await manager.query(
      `UPDATE venue_league_weeks SET next_attempt_at = NULL, updated_at = $2 WHERE league_id = $1`,
      [id, now],
    );
  }

  async endLeague(id: string, manager?: EntityManager): Promise<void> {
    await this.manager(manager).query(
      `UPDATE venue_leagues SET status = 'ended' WHERE id = $1 AND status = 'active'`,
      [id],
    );
  }

  async weeksOf(leagueId: string, manager?: EntityManager): Promise<VenueLeagueWeekRow[]> {
    const rows = await this.manager(manager).query<RawWeek[]>(
      `${WEEKS} WHERE w.league_id = $1 ORDER BY w.week_no`,
      [leagueId],
    );
    return rows.map(weekOf);
  }

  /**
   * TASK-248b (q1426): week `weekNo` of a league that is not cancelled, when its
   * booking stands `accepted` — the slot and the booked units' labels in layout
   * order (`position`, then label); `null` otherwise. Read for the tournament
   * module through `VENUE_LEAGUE_FACTS.weekOf`; nothing here is written.
   */
  async bookedWeek(leagueId: string, weekNo: number): Promise<VenueLeagueBookedWeek | null> {
    const rows = await this.dataSource.manager.query<
      { slot_start: Date; slot_end: Date; labels: string[] | null }[]
    >(
      `SELECT b.slot_start, b.slot_end,
              array_agg(u.label ORDER BY u.position, u.label) FILTER (WHERE u.id IS NOT NULL)
                AS labels
         FROM venue_league_weeks w
         JOIN venue_leagues l ON l.id = w.league_id
         JOIN venue_bookings b ON b.id = w.booking_id
         LEFT JOIN venue_booking_units bu ON bu.booking_id = b.id
         LEFT JOIN venue_units u ON u.id = bu.unit_id
        WHERE w.league_id = $1 AND w.week_no = $2
          AND l.status <> 'cancelled' AND b.status = 'accepted'
        GROUP BY b.id, b.slot_start, b.slot_end`,
      [leagueId, weekNo],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      slotStart: new Date(row.slot_start),
      slotEnd: new Date(row.slot_end),
      unitLabels: row.labels ?? [],
    };
  }

  /**
   * The charge instant of `eventId`'s week in an active league, or `null` when
   * the event is no league's week. The facility payment opens due then.
   */
  async chargeAtFor(eventId: string): Promise<Date | null> {
    const rows = await this.dataSource.manager.query<{ charge_at: Date }[]>(
      `SELECT w.charge_at FROM venue_league_weeks w
         JOIN venue_leagues l ON l.id = w.league_id
        WHERE w.event_id = $1 AND l.status = 'active'
        LIMIT 1`,
      [eventId],
    );
    return rows[0] === undefined ? null : new Date(rows[0].charge_at);
  }

  async setBooked(
    weekId: string,
    bookingId: string,
    nextAttemptAt: Date,
    now: Date,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE venue_league_weeks
          SET booking_id = $2, booking_refusal = NULL, next_attempt_at = $3, updated_at = $4
        WHERE id = $1 AND booking_id IS NULL`,
      [weekId, bookingId, nextAttemptAt, now],
    );
  }

  async setRefused(
    weekId: string,
    refusal: VenueLeagueBookingRefusal,
    now: Date,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE venue_league_weeks
          SET booking_refusal = $2, next_attempt_at = NULL, updated_at = $3
        WHERE id = $1 AND booking_id IS NULL`,
      [weekId, refusal, now],
    );
  }

  /**
   * Claim an unbooked week for booking until `leaseUntil`, atomically: a second
   * run (the start and the sweep) finds it leased and passes it by. True when
   * this caller has it.
   */
  async claimToBook(weekId: string, leaseUntil: Date, now: Date): Promise<boolean> {
    const rows = await this.dataSource.manager.query<{ id: string }[]>(
      // A CTE: a bare UPDATE … RETURNING through `query()` answers [rows, count],
      // whose length is always 2, so every claim read as won.
      `WITH claimed AS (
         UPDATE venue_league_weeks SET next_attempt_at = $2, updated_at = $3
          WHERE id = $1 AND booking_id IS NULL AND booking_refusal IS NULL
            AND (next_attempt_at IS NULL OR next_attempt_at <= $3)
         RETURNING id
       )
       SELECT id FROM claimed`,
      [weekId, leaseUntil, now],
    );
    return rows.length > 0;
  }

  /**
   * Claim a booked week's due attempt until `leaseUntil`, atomically, when no
   * attempt is in flight. A run that dies holding it leaves the lease to lapse,
   * and the next run makes the same attempt again under the same idempotency key.
   */
  async claimToCharge(weekId: string, leaseUntil: Date, now: Date): Promise<boolean> {
    const rows = await this.dataSource.manager.query<{ id: string }[]>(
      `WITH claimed AS (
         UPDATE venue_league_weeks SET next_attempt_at = $2, updated_at = $3
          WHERE id = $1 AND booking_id IS NOT NULL AND attempt_transaction_id IS NULL
            AND next_attempt_at IS NOT NULL AND next_attempt_at <= $3
         RETURNING id
       )
       SELECT id FROM claimed`,
      [weekId, leaseUntil, now],
    );
    return rows.length > 0;
  }

  /** An attempt reached Stripe: it is in flight until its ledger row settles. */
  async setInFlight(
    weekId: string,
    transactionId: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE venue_league_weeks
          SET attempt_transaction_id = $2, attempts = attempts + 1, next_attempt_at = NULL,
              updated_at = $3
        WHERE id = $1`,
      [weekId, transactionId, now],
    );
  }

  /** The week's charge succeeded (or there is nothing left to charge): no later attempt. */
  async setSettled(weekId: string, now: Date, manager?: EntityManager): Promise<void> {
    await this.manager(manager).query(
      `UPDATE venue_league_weeks
          SET attempt_transaction_id = NULL, next_attempt_at = NULL, updated_at = $2
        WHERE id = $1`,
      [weekId, now],
    );
  }

  /**
   * An attempt failed: one more counted (unless it was already counted when it
   * went in flight), the next one scheduled — or none, and the week is unpaid.
   */
  async setFailed(
    weekId: string,
    failure: string,
    attempts: number,
    nextAttemptAt: Date | null,
    now: Date,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE venue_league_weeks
          SET attempts = $3, next_attempt_at = $4, attempt_transaction_id = NULL,
              last_failure = $2, updated_at = $5
        WHERE id = $1`,
      [weekId, failure.slice(0, 80), attempts, nextAttemptAt, now],
    );
  }

  /* ------------------------------------------------------------- the sweep */

  /** Active leagues with fewer weeks written than they count: the series has dates still to come. */
  async leaguesMissingWeeks(limit: number): Promise<VenueLeagueRow[]> {
    const rows = await this.dataSource.manager.query<RawLeague[]>(
      `SELECT ${LEAGUE_COLUMNS} FROM venue_leagues l
        WHERE l.status = 'active'
          AND (SELECT count(*) FROM venue_league_weeks w WHERE w.league_id = l.id) < l.weeks
        ORDER BY l.created_at LIMIT $1`,
      [limit],
    );
    return rows.map(leagueOf);
  }

  /** Weeks of active leagues written but neither booked nor refused. */
  async weeksToBook(now: Date, limit: number): Promise<VenueLeagueWeekRow[]> {
    const rows = await this.dataSource.manager.query<RawWeek[]>(
      `${WEEKS} JOIN venue_leagues l ON l.id = w.league_id
        WHERE l.status = 'active' AND w.booking_id IS NULL AND w.booking_refusal IS NULL
          AND (w.next_attempt_at IS NULL OR w.next_attempt_at <= $1)
        ORDER BY w.starts_at LIMIT $2`,
      [now, limit],
    );
    return rows.map(weekOf);
  }

  /** Booked weeks of active leagues whose next attempt is due, or whose attempt is in flight. */
  async weeksToCharge(now: Date, limit: number): Promise<VenueLeagueWeekRow[]> {
    const rows = await this.dataSource.manager.query<RawWeek[]>(
      `${WEEKS} JOIN venue_leagues l ON l.id = w.league_id
        WHERE l.status = 'active' AND w.booking_id IS NOT NULL
          AND ((w.next_attempt_at IS NOT NULL AND w.next_attempt_at <= $1)
               OR w.attempt_transaction_id IS NOT NULL)
        ORDER BY w.charge_at LIMIT $2`,
      [now, limit],
    );
    return rows.map(weekOf);
  }

  /** Active leagues whose every week is written, has started and has nothing left to try. */
  async leaguesToEnd(now: Date, limit: number): Promise<string[]> {
    const rows = await this.dataSource.manager.query<{ id: string }[]>(
      `SELECT l.id FROM venue_leagues l
        WHERE l.status = 'active'
          AND (SELECT count(*) FROM venue_league_weeks w WHERE w.league_id = l.id) >= l.weeks
          AND NOT EXISTS (SELECT 1 FROM venue_league_weeks w
                           WHERE w.league_id = l.id
                             AND (w.starts_at > $1 OR w.next_attempt_at IS NOT NULL
                                  OR w.attempt_transaction_id IS NOT NULL))
        LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => row.id);
  }
}
