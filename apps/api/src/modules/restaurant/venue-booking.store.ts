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
      }),
    );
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
