/**
 * `venue_bookings` and `venue_theme_notices` — the only code that reads either
 * table (`EVT-4`, `RST-4`; PDD §8.5).
 *
 * Two things here carry the capacity rule, and they only work together:
 *
 * - **`lockVenue`** takes `pg_advisory_xact_lock` on a key derived from the
 *   business id. Every acceptance for one venue takes it first, so two accepts
 *   for overlapping slots serialise instead of each counting the other's party
 *   as absent. It is transaction-scoped, so a crashed request cannot leave a
 *   venue locked. The lock is on the *venue*, not on the booking row, because
 *   the thing being protected is a sum across rows.
 * - **`placesHeld`** sums the party sizes of accepted bookings whose half-open
 *   slot overlaps the one being accepted — `start < otherEnd AND end >
 *   otherStart` — which is exactly "these people are in the room at the same
 *   time". Back-to-back slots do not overlap.
 *
 * `hashtextextended(…, 0)` yields a `bigint`, the single-key form of the
 * advisory lock. A collision between two business ids would serialise two
 * unrelated venues' acceptances, which is slower and never wrong.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ACTIVE_VENUE_BOOKING_STATUSES,
  type ReservationHolding,
  VENUE_CELL_KEY_STRIDE,
  type VenueBlockKind,
  type VenueCellHold,
  type VenueBookingStatus,
  type VenuePreorderItem,
} from '@jeiger/contracts';
import { DataSource, In, type EntityManager } from 'typeorm';

import { VenueBookingRow, VenueThemeNoticeRow } from './entities/venue-booking.entity.js';

export interface NewVenueBooking {
  readonly eventId: string;
  readonly businessId: string;
  readonly slotStart: Date;
  readonly slotEnd: Date;
  readonly partySize: number;
  readonly preorder: readonly VenuePreorderItem[];
}

export interface VenueBookingFilter {
  /**
   * One venue's bookings, or — for §40's platform-wide console (P55) —
   * `undefined` for every venue's.
   *
   * Optional rather than a second query builder: the business console's filter
   * is this one with a business named, and two builders would be two places for
   * the overlap predicate `occupancyOf` restates to drift.
   */
  readonly businessId?: string | undefined;
  readonly status?: VenueBookingStatus | undefined;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
}

@Injectable()
export class VenueBookingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * ----------------------------------------------------------------- bookings
   */

  async insert(booking: NewVenueBooking, manager?: EntityManager): Promise<VenueBookingRow> {
    const repository = this.manager(manager).getRepository(VenueBookingRow);
    return repository.save(
      repository.create({
        ...booking,
        preorder: [...booking.preorder],
        status: 'requested',
        capacityBlocked: false,
        proposedSlotStart: null,
        proposedSlotEnd: null,
        notes: null,
        conversationId: null,
        decidedBy: null,
        decidedAt: null,
        holdExpiresAt: null,
        instant: false,
      }),
    );
  }

  /**
   * TASK-241c: an instant booking's hold, `held` until `expiresAt`. The active
   * index (which counts `held`) makes a second standing booking for the event a
   * `23505`.
   */
  async insertHold(
    booking: NewVenueBooking,
    expiresAt: Date,
    manager: EntityManager,
  ): Promise<VenueBookingRow> {
    const repository = manager.getRepository(VenueBookingRow);
    return repository.save(
      repository.create({
        ...booking,
        preorder: [...booking.preorder],
        status: 'held',
        capacityBlocked: false,
        proposedSlotStart: null,
        proposedSlotEnd: null,
        notes: null,
        conversationId: null,
        decidedBy: null,
        decidedAt: null,
        holdExpiresAt: expiresAt,
        instant: true,
      }),
    );
  }

  /**
   * Write `expired` on this event's holds that lapsed by `now`, and free their
   * cells — the write that follows a hold having expired by being read, so the
   * active index no longer counts it. Answers how many it moved.
   */
  async expireLapsedHolds(eventId: string, now: Date, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE venue_bookings SET status = 'expired', updated_at = now()
          WHERE event_id = $1 AND status = 'held' AND hold_expires_at <= $2
          RETURNING id
       ) SELECT id FROM moved`,
      [eventId, now],
    );
    if (rows.length > 0) {
      const ids = rows.map((row) => row.id);
      await manager.query(`DELETE FROM venue_cell_holds WHERE booking_id = ANY($1::uuid[])`, [ids]);
      // TASK-243c: and its tee-time places.
      await manager.query(`DELETE FROM venue_tee_places WHERE booking_id = ANY($1::uuid[])`, [ids]);
    }
    return rows.length;
  }

  /**
   * TASK-282 (`EVT-26`): give a standing hold until `expiresAt` — the booking,
   * its cells and its tee-time places together, so the exclusion constraint and
   * every reader see one deadline. A hold already lapsed or confirmed is left.
   */
  async extendHold(bookingId: string, expiresAt: Date, manager?: EntityManager): Promise<boolean> {
    const run = this.manager(manager);
    const moved = await run.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE venue_bookings SET hold_expires_at = $2, updated_at = now()
          WHERE id = $1 AND status = 'held' AND hold_expires_at > now()
          RETURNING id)
       SELECT id FROM moved`,
      [bookingId, expiresAt],
    );
    if (moved.length === 0) return false;
    await run.query(
      `UPDATE venue_cell_holds SET expires_at = $2 WHERE booking_id = $1 AND expires_at IS NOT NULL`,
      [bookingId, expiresAt],
    );
    await run.query(
      `UPDATE venue_tee_places SET expires_at = $2 WHERE booking_id = $1 AND expires_at IS NOT NULL`,
      [bookingId, expiresAt],
    );
    return true;
  }

  /** Make a hold's cells (and tee-time places, TASK-243c) permanent: an accepted booking's do not lapse. */
  async keepCells(bookingId: string, manager: EntityManager): Promise<void> {
    await manager.query(`UPDATE venue_cell_holds SET expires_at = NULL WHERE booking_id = $1`, [
      bookingId,
    ]);
    await manager.query(`UPDATE venue_tee_places SET expires_at = NULL WHERE booking_id = $1`, [
      bookingId,
    ]);
  }

  findById(id: string, manager?: EntityManager): Promise<VenueBookingRow | null> {
    return this.manager(manager).getRepository(VenueBookingRow).findOne({ where: { id } });
  }

  /** One booking, row-locked for a decision. */
  async findForUpdate(id: string, manager: EntityManager): Promise<VenueBookingRow | null> {
    return manager
      .getRepository(VenueBookingRow)
      .createQueryBuilder('booking')
      .setLock('pessimistic_write')
      .where('booking.id = :id', { id })
      .getOne();
  }

  /** The booking that still stands for an event, if any (at most one, by index). */
  findActiveForEvent(eventId: string, manager?: EntityManager): Promise<VenueBookingRow | null> {
    return this.manager(manager)
      .getRepository(VenueBookingRow)
      .findOne({ where: { eventId, status: In([...ACTIVE_VENUE_BOOKING_STATUSES]) } });
  }

  /** The newest booking for an event, whatever its status — what the organizer sees. */
  latestForEvent(eventId: string): Promise<VenueBookingRow | null> {
    return this.manager()
      .getRepository(VenueBookingRow)
      .findOne({ where: { eventId }, order: { createdAt: 'DESC' } });
  }

  async update(
    id: string,
    patch: Partial<
      Pick<
        VenueBookingRow,
        | 'status'
        | 'proposedSlotStart'
        | 'proposedSlotEnd'
        | 'capacityBlocked'
        | 'notes'
        | 'conversationId'
        | 'decidedBy'
        | 'decidedAt'
        | 'holdExpiresAt'
        | 'instant'
      >
    >,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).getRepository(VenueBookingRow).update({ id }, patch);
  }

  /** The bookings list and calendar (P54). Newest slot last, as a calendar reads. */
  async list(
    filter: VenueBookingFilter,
    page: { limit: number; offset: number },
  ): Promise<{ items: VenueBookingRow[]; total: number }> {
    const query = this.manager().getRepository(VenueBookingRow).createQueryBuilder('booking');
    // TASK-247b (q1412): an event's bookings only — a tournament's are read through
    // `VenueTournamentHoldService`, because this list's wire names the event.
    query.where('booking.event_id IS NOT NULL');
    if (filter.businessId !== undefined) {
      query.andWhere('booking.business_id = :businessId', { businessId: filter.businessId });
    }
    if (filter.status !== undefined) {
      query.andWhere('booking.status = :status', { status: filter.status });
    }
    if (filter.from !== undefined) {
      query.andWhere('booking.slot_end > :from', { from: filter.from });
    }
    if (filter.to !== undefined) {
      query.andWhere('booking.slot_start < :to', { to: filter.to });
    }
    const [items, total] = await query
      .orderBy('booking.slot_start', 'ASC')
      .addOrderBy('booking.id', 'ASC')
      .take(page.limit)
      .skip(page.offset)
      .getManyAndCount();
    return { items, total };
  }

  /*
   * ----------------------------------------------------------------- capacity
   */

  /*
   * ------------------------------------------- units and cells (TASK-241a/b)
   */

  /** The units each booking was given, for a page of bookings. */
  async unitIdsFor(
    bookingIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (bookingIds.length === 0) return out;
    const rows = await this.manager(manager).query<{ booking_id: string; unit_id: string }[]>(
      `SELECT booking_id, unit_id FROM venue_booking_units
        WHERE booking_id = ANY($1::uuid[]) ORDER BY unit_id`,
      [[...bookingIds]],
    );
    for (const row of rows) {
      const list = out.get(row.booking_id) ?? [];
      list.push(row.unit_id);
      out.set(row.booking_id, list);
    }
    return out;
  }

  /**
   * The cells held at this venue over `[from, to)` by holds still standing at
   * `now` — the input to `freeVenueUnits`, read under the venue lock by an
   * acceptance and without it by the calendar.
   */
  async cellHolds(
    businessId: string,
    from: Date,
    to: Date,
    now: Date,
    manager?: EntityManager,
  ): Promise<VenueCellHold[]> {
    // TASK-284: the venue's own blocks take cells exactly as bookings do, so
    // every reader that offers or takes units sees them; each says its kind.
    const rows = await this.manager(manager).query<
      {
        space_id: string;
        cell: number;
        slot_start: Date;
        slot_end: Date;
        block_kind: VenueBlockKind | null;
      }[]
    >(
      `SELECT space_id, cell, lower(slot) AS slot_start, upper(slot) AS slot_end,
              NULL::text AS block_kind
         FROM venue_cell_holds
        WHERE business_id = $1
          AND slot && tstzrange($2, $3, '[)')
          AND (expires_at IS NULL OR expires_at > $4)
       UNION ALL
       SELECT c.space_id, c.cell, lower(c.slot), upper(c.slot), b.kind
         FROM venue_block_cells c
         JOIN venue_blocks b ON b.id = c.block_id
        WHERE c.business_id = $1
          AND c.slot && tstzrange($2, $3, '[)')`,
      [businessId, from, to, now],
    );
    return rows.map((row): VenueCellHold => {
      const hold = {
        spaceId: row.space_id,
        cell: Number(row.cell),
        start: new Date(row.slot_start),
        end: new Date(row.slot_end),
      };
      return row.block_kind === null ? hold : Object.assign(hold, { blockKind: row.block_kind });
    });
  }

  /**
   * Delete this venue's holds that lapsed by `now`. The exclusion constraint
   * cannot see the clock, so a lapsed hold must be gone before a write that
   * could overlap it — called under the venue lock, first.
   */
  async deleteLapsedHolds(businessId: string, now: Date, manager: EntityManager): Promise<void> {
    await manager.query(
      `DELETE FROM venue_cell_holds WHERE business_id = $1 AND expires_at IS NOT NULL AND expires_at <= $2`,
      [businessId, now],
    );
    await manager.query(
      `DELETE FROM venue_tee_places WHERE business_id = $1 AND expires_at IS NOT NULL AND expires_at <= $2`,
      [businessId, now],
    );
  }

  /**
   * Give a booking its units and take their cells for `[slotStart, slotEnd)`.
   * A cell another booking holds over an overlapping slot is refused by
   * `venue_cell_holds_no_overlap` with SQLSTATE 23P01, which the caller maps.
   */
  async holdUnits(
    booking: { readonly id: string; readonly businessId: string },
    units: readonly {
      readonly id: string;
      readonly spaceId: string;
      readonly cellBase: number;
      readonly cells: readonly number[];
    }[],
    slot: { readonly start: Date; readonly end: Date },
    expiresAt: Date | null,
    manager: EntityManager,
  ): Promise<void> {
    if (units.length === 0) return;
    await manager.query(
      `INSERT INTO venue_booking_units (booking_id, unit_id)
       SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
      [booking.id, units.map((unit) => unit.id)],
    );
    const spaceIds: string[] = [];
    const cells: number[] = [];
    const keys: string[] = [];
    for (const unit of units) {
      for (const cell of new Set(unit.cells)) {
        spaceIds.push(unit.spaceId);
        cells.push(cell);
        keys.push(String(unit.cellBase * VENUE_CELL_KEY_STRIDE + cell));
      }
    }
    await manager.query(
      `INSERT INTO venue_cell_holds (booking_id, business_id, space_id, cell, cell_key, slot, expires_at)
       SELECT $1, $2, s.space_id, s.cell, int8range(s.key, s.key + 1), tstzrange($6, $7, '[)'), $8
         FROM unnest($3::uuid[], $4::smallint[], $5::bigint[]) AS s(space_id, cell, key)`,
      [booking.id, booking.businessId, spaceIds, cells, keys, slot.start, slot.end, expiresAt],
    );
  }

  /** Free every cell a booking holds, and its tee-time places (its unit list is kept as history). */
  async releaseCells(bookingId: string, manager: EntityManager): Promise<void> {
    await manager.query(`DELETE FROM venue_cell_holds WHERE booking_id = $1`, [bookingId]);
    await manager.query(`DELETE FROM venue_tee_places WHERE booking_id = $1`, [bookingId]);
  }

  /*
   * ----------------------------------------- session extensions (TASK-243o)
   */

  /**
   * Lengthen every cell hold of a booking by `minutes`, in place: the same
   * cells, the same start, the end later. `venue_cell_holds_no_overlap` judges
   * each row as it is updated, so a cell another booking holds inside the extra
   * time (its turnaround included, since the held end already carries it) is
   * refused with 23P01 and nothing moves. Answers how many rows were lengthened.
   */
  async extendCells(bookingId: string, minutes: number, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ booking_id: string }[]>(
      `WITH extended AS (
         UPDATE venue_cell_holds
            SET slot = tstzrange(lower(slot), upper(slot) + make_interval(mins => $2::int), '[)')
          WHERE booking_id = $1
         RETURNING booking_id
       )
       SELECT booking_id FROM extended`,
      [bookingId, minutes],
    );
    return rows.length;
  }

  /** Move an extended booking's end (its start, units and status are unchanged). */
  async extendSlot(bookingId: string, slotEnd: Date, manager: EntityManager): Promise<void> {
    await manager.getRepository(VenueBookingRow).update({ id: bookingId }, { slotEnd });
  }

  /** Does the booking hold tee-time places (a golf booking, never extended)? */
  async holdsTeePlaces(bookingId: string, manager?: EntityManager): Promise<boolean> {
    const rows = await this.manager(manager).query<{ held: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM venue_tee_places WHERE booking_id = $1) AS held`,
      [bookingId],
    );
    return rows[0]?.held === true;
  }

  /**
   * TASK-243o: the minutes a booking was extended by, in all — how much later
   * than its event it may end and still be the event's booking.
   */
  async extendedMinutes(bookingId: string): Promise<number> {
    const rows = await this.manager().query<{ minutes: string | number | null }[]>(
      `SELECT COALESCE(SUM(minutes), 0) AS minutes FROM venue_booking_extensions WHERE booking_id = $1`,
      [bookingId],
    );
    return Number(rows[0]?.minutes ?? 0);
  }

  /** TASK-288: this venue's bookings whose id starts with `prefix` (eight hex digits), newest first. */
  async idsByPrefix(businessId: string, prefix: string): Promise<string[]> {
    const rows = await this.manager().query<{ id: string }[]>(
      `SELECT id FROM venue_bookings
        WHERE business_id = $1 AND id::text LIKE $2 || '%'
        ORDER BY created_at DESC LIMIT 10`,
      [businessId, prefix],
    );
    return rows.map((row) => row.id);
  }

  /** Serialise every acceptance for one venue for the rest of this transaction. */
  async lockVenue(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [businessId]);
  }

  /** Places held by *other* accepted bookings overlapping `[slotStart, slotEnd)`. */
  async placesHeld(
    businessId: string,
    slotStart: Date,
    slotEnd: Date,
    excludeBookingId: string | null,
    manager?: EntityManager,
  ): Promise<number> {
    const rows = await this.manager(manager).query<{ held: number }[]>(
      `SELECT coalesce(sum(party_size), 0)::int AS held
         FROM venue_bookings
        WHERE business_id = $1
          AND status = 'accepted'
          AND slot_start < $3
          AND slot_end > $2
          AND ($4::uuid IS NULL OR id <> $4::uuid)`,
      [businessId, slotStart, slotEnd, excludeBookingId],
    );
    return rows[0]?.held ?? 0;
  }

  /**
   * Accepted bookings overlapping `[from, to)`, as holdings of the **room** —
   * P81's reservations count them against the venue, not against an area.
   */
  async acceptedHoldings(
    businessId: string,
    from: Date,
    to: Date,
    manager?: EntityManager,
  ): Promise<ReservationHolding[]> {
    const rows = await this.manager(manager).query<
      { slot_start: Date; slot_end: Date; party_size: number }[]
    >(
      `SELECT slot_start, slot_end, party_size
         FROM venue_bookings
        WHERE business_id = $1
          AND status = 'accepted'
          AND slot_start < $3
          AND slot_end > $2`,
      [businessId, from, to],
    );
    return rows.map((row) => ({
      start: new Date(row.slot_start),
      end: new Date(row.slot_end),
      partySize: Number(row.party_size),
      areaId: null,
    }));
  }

  /**
   * The slot of each of these bookings while it is `accepted` (P97a) — what a
   * table set aside for a venue booking is committed to. A declined, withdrawn
   * or reconciled-away booking answers nothing, so its tables free themselves.
   */
  async acceptedWindows(
    businessId: string,
    ids: readonly string[],
    manager?: EntityManager,
  ): Promise<{ id: string; start: Date; end: Date; partySize: number }[]> {
    if (ids.length === 0) return [];
    const rows = await this.manager(manager).query<
      { id: string; slot_start: Date; slot_end: Date; party_size: number }[]
    >(
      `SELECT id, slot_start, slot_end, party_size
         FROM venue_bookings
        WHERE business_id = $1 AND id = ANY($2::uuid[]) AND status = 'accepted'`,
      [businessId, [...ids]],
    );
    return rows.map((row) => ({
      id: row.id,
      start: new Date(row.slot_start),
      end: new Date(row.slot_end),
      partySize: Number(row.party_size),
    }));
  }

  /** `placesHeld` for many venues at once — the availability hint's read. */
  async placesHeldByVenue(
    businessIds: readonly string[],
    slotStart: Date,
    slotEnd: Date,
  ): Promise<Map<string, number>> {
    if (businessIds.length === 0) return new Map();
    const rows = await this.manager().query<{ business_id: string; held: number }[]>(
      `SELECT business_id, sum(party_size)::int AS held
         FROM venue_bookings
        WHERE business_id = ANY($1::uuid[])
          AND status = 'accepted'
          AND slot_start < $3
          AND slot_end > $2
        GROUP BY business_id`,
      [[...businessIds], slotStart, slotEnd],
    );
    return new Map(rows.map((row) => [row.business_id, Number(row.held)]));
  }

  /*
   * ------------------------------------------------------------ theme notices
   */

  /**
   * Record that a business was told about a themed event, once.
   *
   * `ON CONFLICT DO NOTHING RETURNING` answers `null` when the notice already
   * exists, which is how a redelivered trigger knows to stay quiet.
   */
  async insertNotice(
    notice: { eventId: string; businessId: string; productIds: readonly string[] },
    manager?: EntityManager,
  ): Promise<string | null> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `INSERT INTO venue_theme_notices (event_id, business_id, product_ids)
       VALUES ($1, $2, $3::uuid[])
       ON CONFLICT (event_id, business_id) DO NOTHING
       RETURNING id`,
      [notice.eventId, notice.businessId, [...notice.productIds]],
    );
    return rows[0]?.id ?? null;
  }

  async setNoticeConversation(noticeId: string, conversationId: string): Promise<void> {
    await this.manager()
      .getRepository(VenueThemeNoticeRow)
      .update({ id: noticeId }, { conversationId });
  }

  /*
   * ------------------------------------------------------------------ erasure
   */

  decidedBy(userId: string): Promise<VenueBookingRow[]> {
    return this.manager()
      .getRepository(VenueBookingRow)
      .find({ where: { decidedBy: userId }, order: { decidedAt: 'ASC' } });
  }

  /** Forget who decided; the decision stands. Answers the rows changed. */
  async forgetDecider(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(VenueBookingRow)
      .update({ decidedBy: userId }, { decidedBy: null });
    return result.affected ?? 0;
  }
}
