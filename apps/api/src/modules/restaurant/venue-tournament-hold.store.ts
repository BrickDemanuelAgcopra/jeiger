/**
 * `venue_tournament_holds` and the tournament-subject rows of `venue_bookings`
 * (TASK-247b, PRD §12 q1412). The only code that reads either half for a
 * tournament; an event's bookings stay `VenueBookingStore`'s.
 *
 * TASK-247c (q1416, q1417): a lanes hold's range (`first_lane`, `last_lane`),
 * who asked (`requested_by`, told when the venue answers; forgotten on
 * erasure) and the booking's inbox thread.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ACTIVE_VENUE_BOOKING_STATUSES,
  VenueBookingStatusSchema,
  type TournamentVenueHoldStart,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import type {
  VenueTournamentHoldAsk,
  VenueTournamentHoldFact,
} from './venue-tournament-holds.port.js';

interface RawHold {
  booking_id: string;
  tournament_id: string;
  hold_key: string;
  label: string;
  business_id: string;
  venue_type_id: string;
  start_kind: string;
  slot_start: Date;
  slot_end: Date;
  party_size: number;
  status: string;
  decided_at: Date | null;
  notes: string | null;
  held: boolean;
  first_lane: number | null;
  last_lane: number | null;
  requested_by: string | null;
  conversation_id: string | null;
}

/** What the restaurant module itself needs beside the port's fact. */
export interface VenueTournamentHoldRecord extends VenueTournamentHoldFact {
  /** TASK-247c (q1416): the lanes asked for, by the centre's numbers; `null` for a tee sheet's hold. */
  readonly laneRange: { readonly first: number; readonly last: number } | null;
  /** TASK-247c (q1417): who asked (told of the answer); `null` once erased. */
  readonly requestedBy: string | null;
  /** TASK-247c (q1417): the request's thread in the venue's inbox. */
  readonly conversationId: string | null;
}

const SELECT = `
  SELECT h.booking_id, h.tournament_id, h.hold_key, h.label, b.business_id, h.venue_type_id,
         h.start_kind, b.slot_start, b.slot_end, b.party_size, b.status, b.decided_at, b.notes,
         (EXISTS (SELECT 1 FROM venue_tee_blocks k WHERE k.booking_id = h.booking_id)
           OR EXISTS (SELECT 1 FROM venue_cell_holds c WHERE c.booking_id = h.booking_id)) AS held,
         h.first_lane, h.last_lane, h.requested_by, b.conversation_id
    FROM venue_tournament_holds h
    JOIN venue_bookings b ON b.id = h.booking_id`;

function startOf(kind: string): TournamentVenueHoldStart {
  if (kind === 'shotgun' || kind === 'lanes') return kind;
  return 'tee_times';
}

function recordOf(row: RawHold): VenueTournamentHoldRecord {
  return {
    bookingId: row.booking_id,
    tournamentId: row.tournament_id,
    holdKey: row.hold_key,
    label: row.label,
    businessId: row.business_id,
    venueTypeId: row.venue_type_id,
    start: startOf(row.start_kind),
    startsAt: new Date(row.slot_start),
    endsAt: new Date(row.slot_end),
    players: Number(row.party_size),
    status: VenueBookingStatusSchema.parse(row.status),
    held: row.held,
    decidedAt: row.decided_at === null ? null : new Date(row.decided_at),
    notes: row.notes,
    laneRange:
      row.first_lane === null || row.last_lane === null
        ? null
        : { first: Number(row.first_lane), last: Number(row.last_lane) },
    requestedBy: row.requested_by,
    conversationId: row.conversation_id,
  };
}

const ACTIVE = [...ACTIVE_VENUE_BOOKING_STATUSES];

@Injectable()
export class VenueTournamentHoldStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** A request: the booking (`requested`, no event) and what it asks of the venue, one statement. */
  async insert(ask: VenueTournamentHoldAsk, manager: EntityManager): Promise<string> {
    const rows = await manager.query<{ booking_id: string }[]>(
      `WITH booking AS (
         INSERT INTO venue_bookings
           (event_id, tournament_id, business_id, slot_start, slot_end, party_size, status)
         VALUES (NULL, $1, $2, $3, $4, $5, 'requested')
         RETURNING id
       )
       INSERT INTO venue_tournament_holds
         (booking_id, tournament_id, hold_key, label, venue_type_id, start_kind,
          first_lane, last_lane, requested_by)
       SELECT id, $1, $6, $7, $8, $9, $10, $11, $12 FROM booking
       RETURNING booking_id`,
      [
        ask.tournamentId,
        ask.businessId,
        ask.startsAt,
        ask.endsAt,
        ask.players,
        ask.holdKey,
        ask.label,
        ask.venueTypeId,
        ask.start,
        ask.lanes?.first ?? null,
        ask.lanes?.last ?? null,
        ask.actorUserId,
      ],
    );
    const id = rows[0]?.booking_id;
    /* c8 ignore next -- an INSERT … SELECT from a one-row CTE always returns its row */
    if (id === undefined) throw new Error('the tournament hold was not written');
    return id;
  }

  /** The request still standing for one of the tournament's windows, if any. */
  async standing(
    tournamentId: string,
    holdKey: string,
    manager?: EntityManager,
  ): Promise<VenueTournamentHoldRecord | null> {
    const rows = await this.manager(manager).query<RawHold[]>(
      `${SELECT}
        WHERE h.tournament_id = $1 AND h.hold_key = $2 AND b.status = ANY($3::text[])
        ORDER BY b.created_at DESC
        LIMIT 1`,
      [tournamentId, holdKey, ACTIVE],
    );
    const row = rows[0];
    return row === undefined ? null : recordOf(row);
  }

  async byId(
    bookingId: string,
    manager?: EntityManager,
  ): Promise<VenueTournamentHoldRecord | null> {
    const rows = await this.manager(manager).query<RawHold[]>(`${SELECT} WHERE h.booking_id = $1`, [
      bookingId,
    ]);
    const row = rows[0];
    return row === undefined ? null : recordOf(row);
  }

  async forTournament(tournamentId: string): Promise<VenueTournamentHoldRecord[]> {
    const rows = await this.manager().query<RawHold[]>(
      `${SELECT} WHERE h.tournament_id = $1 ORDER BY b.created_at DESC, h.booking_id`,
      [tournamentId],
    );
    return rows.map(recordOf);
  }

  async forBusiness(businessId: string, limit: number): Promise<VenueTournamentHoldRecord[]> {
    const rows = await this.manager().query<RawHold[]>(
      `${SELECT} WHERE b.business_id = $1 ORDER BY b.slot_start, h.booking_id LIMIT $2`,
      [businessId, limit],
    );
    return rows.map(recordOf);
  }

  /** TASK-247c (q1416): the units a lanes hold was given at acceptance. */
  async heldUnitIds(bookingId: string, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager).query<{ unit_id: string }[]>(
      `SELECT unit_id FROM venue_booking_units WHERE booking_id = $1`,
      [bookingId],
    );
    return rows.map((row) => row.unit_id);
  }
}
