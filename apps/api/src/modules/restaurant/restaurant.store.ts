/**
 * The Restaurant Suite's tables — the only code that reads or writes
 * `reservation_settings`, `reservation_shifts`, `reservation_areas`,
 * `reservation_links`, `reservations`, `waitlist_parties` and
 * `restaurant_kiosks` (P81 · `RST-1`; ADR-089). P85d's two survey tables have
 * their own store beside this one (`surveys/survey.store.ts`), so `reservations`
 * keeps exactly one reader.
 *
 * Three advisory locks, each protecting a question about several rows:
 *
 * - **the venue** (`lockVenue`) — the *same* key `VenueBookingStore.lockVenue`
 *   takes, because a reservation and a venue booking's acceptance draw on one
 *   room: every write that could change who is seated when takes it first;
 * - **a venue's waitlist** (`lockWaitlist`) — the cap, the line and who is at
 *   its head;
 * - **an account** (`lockUser`) — the caps on one person's holds and bookings.
 *
 * A hold counts only while `hold_expires_at` is ahead of the `now` the caller
 * passes, so a lapsed hold frees its covers whether or not the sweep has run.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ACTIVE_WAITLIST_STATUSES,
  HOLDING_RESERVATION_STATUSES,
  UPCOMING_RESERVATION_STATUSES,
  type BookingLinkSource,
  type GuestHistory,
  type ReservationAreaWrite,
  type ReservationHolding,
  type ReservationSettingsWrite,
  type ReservationShiftWrite,
  type ReservationStatus,
  type WaitlistStatus,
} from '@jeiger/contracts';
import { DataSource, In, type EntityManager } from 'typeorm';

import {
  ReservationAreaRow,
  ReservationLinkRow,
  ReservationRow,
  ReservationSettingsRow,
  ReservationShiftRow,
  RestaurantKioskRow,
  WaitlistPartyRow,
} from './entities/restaurant.entities.js';

const LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';

export interface Page {
  readonly limit: number;
  readonly offset: number;
}

export type NewReservation = Omit<
  ReservationRow,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'confirmedAt'
  | 'arrivedAt'
  | 'seatedAt'
  | 'closedAt'
  | 'guestRequests'
> &
  Partial<Pick<ReservationRow, 'confirmedAt' | 'guestRequests'>>;

export type ReservationPatch = Partial<
  Omit<ReservationRow, 'id' | 'businessId' | 'code' | 'createdAt' | 'updatedAt'>
>;

export type NewWaitlistParty = Pick<
  WaitlistPartyRow,
  | 'businessId'
  | 'userId'
  | 'source'
  | 'partySize'
  | 'guestName'
  | 'guestPhoneEncrypted'
  | 'guestPhoneIndex'
  | 'note'
  | 'requests'
  | 'locale'
  | 'quotedWaitMinutes'
  | 'quotedSource'
  | 'statusTokenHash'
  | 'joinedAt'
>;

export type WaitlistPatch = Partial<
  Pick<
    WaitlistPartyRow,
    'status' | 'frontNotifiedAt' | 'notifiedAt' | 'seatedAt' | 'closedAt' | 'quotedWaitMinutes'
  >
>;

export interface ReservationFilter {
  readonly businessId?: string | undefined;
  readonly status?: ReservationStatus | undefined;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
}

export interface WaitlistFilter {
  readonly businessId?: string | undefined;
  readonly status?: WaitlistStatus | undefined;
  /** Closed parties are included only when they closed after this instant. */
  readonly closedSince?: Date | undefined;
}

/** Who a guest is at a business, for their record: an account, else a number. */
export interface GuestKey {
  readonly userId: string | null;
  readonly phoneIndex: string | null;
}

export function guestKeyOf(key: GuestKey): string | null {
  if (key.userId !== null) return `user:${key.userId}`;
  if (key.phoneIndex !== null) return `phone:${key.phoneIndex}`;
  return null;
}

@Injectable()
export class RestaurantStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** The room's lock — the same key `VenueBookingStore.lockVenue` takes. */
  async lockVenue(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query(LOCK_SQL, [businessId]);
  }

  async lockWaitlist(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query(LOCK_SQL, [`restaurant:waitlist:${businessId}`]);
  }

  async lockUser(userId: string, manager: EntityManager): Promise<void> {
    await manager.query(LOCK_SQL, [`restaurant:user:${userId}`]);
  }

  /**
   * P99b · Host mode: a caller's number at one restaurant — the caps an
   * account carries, carried by the number a phone booking is made on.
   */
  async lockGuestPhone(
    businessId: string,
    phoneIndex: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(LOCK_SQL, [`restaurant:phone:${businessId}:${phoneIndex}`]);
  }

  /* ---------------------------------------------------------------- settings */

  settingsOf(businessId: string, manager?: EntityManager): Promise<ReservationSettingsRow | null> {
    return this.manager(manager)
      .getRepository(ReservationSettingsRow)
      .findOne({ where: { businessId } });
  }

  async putSettings(
    businessId: string,
    write: ReservationSettingsWrite,
    actorId: string | null,
    manager?: EntityManager,
  ): Promise<ReservationSettingsRow> {
    const repository = this.manager(manager).getRepository(ReservationSettingsRow);
    await repository.upsert(
      {
        businessId,
        accepting: write.accepting,
        waitlistOpen: write.waitlistOpen,
        intervalMinutes: write.intervalMinutes,
        minParty: write.minParty,
        maxParty: write.maxParty,
        durations: write.durations.map((rule) => ({ ...rule })),
        minNoticeMinutes: write.minNoticeMinutes,
        maxDaysAhead: write.maxDaysAhead,
        policy: { ...write.policy },
        updatedBy: actorId,
      },
      ['businessId'],
    );
    return (await repository.findOne({ where: { businessId } })) as ReservationSettingsRow;
  }

  async closeIntake(
    businessId: string,
    patch: { accepting?: false; waitlistOpen?: false },
    actorId: string,
  ): Promise<void> {
    await this.manager()
      .getRepository(ReservationSettingsRow)
      .update({ businessId }, { ...patch, updatedBy: actorId });
  }

  shiftsOf(businessId: string, manager?: EntityManager): Promise<ReservationShiftRow[]> {
    return this.manager(manager)
      .getRepository(ReservationShiftRow)
      .find({ where: { businessId }, order: { sortOrder: 'ASC', id: 'ASC' } });
  }

  /**
   * Replace a business's shifts with this list. A shift is only a rule —
   * nothing points at one — so a shift left out is deleted; an id that is not
   * this business's is treated as new.
   */
  async replaceShifts(
    businessId: string,
    shifts: readonly ReservationShiftWrite[],
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(ReservationShiftRow);
    const existing = new Set((await repository.find({ where: { businessId } })).map((s) => s.id));
    const kept = new Set<string>();
    for (const [index, shift] of shifts.entries()) {
      const values = {
        businessId,
        name: shift.name,
        windows: shift.windows,
        intervalMinutes: shift.intervalMinutes,
        maxParty: shift.maxParty,
        // The order the business listed them in: rows written in one
        // transaction share `created_at`, so it cannot order them.
        sortOrder: index,
        active: shift.active,
      };
      if (shift.id !== undefined && existing.has(shift.id)) {
        kept.add(shift.id);
        // oxlint-disable-next-line no-await-in-loop -- a dozen shifts at most, one transaction.
        await repository.update({ id: shift.id }, values);
      } else {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await repository.insert(values);
      }
    }
    const removed = [...existing].filter((id) => !kept.has(id));
    if (removed.length > 0) await repository.delete({ id: In(removed) });
  }

  areasOf(businessId: string, manager?: EntityManager): Promise<ReservationAreaRow[]> {
    return this.manager(manager)
      .getRepository(ReservationAreaRow)
      .find({ where: { businessId }, order: { sortOrder: 'ASC', id: 'ASC' } });
  }

  /**
   * Replace a business's areas with this list. A reservation names its area,
   * so an area left out is **deactivated**, never deleted: the booking still
   * says where it was seated, and the area simply takes no new ones.
   */
  async replaceAreas(
    businessId: string,
    areas: readonly ReservationAreaWrite[],
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(ReservationAreaRow);
    const existing = new Set((await repository.find({ where: { businessId } })).map((a) => a.id));
    const kept = new Set<string>();
    for (const area of areas) {
      const values = {
        businessId,
        name: area.name,
        covers: area.covers,
        minParty: area.minParty,
        maxParty: area.maxParty,
        sortOrder: area.sortOrder,
        active: area.active,
      };
      if (area.id !== undefined && existing.has(area.id)) {
        kept.add(area.id);
        // oxlint-disable-next-line no-await-in-loop -- thirty areas at most, one transaction.
        await repository.update({ id: area.id }, values);
      } else {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await repository.insert(values);
      }
    }
    const retired = [...existing].filter((id) => !kept.has(id));
    if (retired.length > 0) await repository.update({ id: In(retired) }, { active: false });
  }

  /* ------------------------------------------------------------------- links */

  async insertLink(link: {
    businessId: string;
    code: string;
    label: string;
    source: BookingLinkSource;
    createdBy: string;
  }): Promise<ReservationLinkRow> {
    const repository = this.manager().getRepository(ReservationLinkRow);
    return repository.save(repository.create({ ...link, active: true }));
  }

  async linksOf(businessId: string): Promise<{ row: ReservationLinkRow; reservations: number }[]> {
    const rows = await this.manager()
      .getRepository(ReservationLinkRow)
      .find({ where: { businessId }, order: { createdAt: 'DESC', id: 'ASC' } });
    if (rows.length === 0) return [];
    const counts = await this.manager().query<{ link_id: string; n: number }[]>(
      `SELECT link_id, count(*)::int AS n FROM reservations
        WHERE link_id = ANY($1::uuid[]) AND status NOT IN ('held', 'expired')
        GROUP BY link_id`,
      [rows.map((row) => row.id)],
    );
    const byLink = new Map(counts.map((count) => [count.link_id, Number(count.n)]));
    return rows.map((row) => ({ row, reservations: byLink.get(row.id) ?? 0 }));
  }

  linkByCode(code: string): Promise<ReservationLinkRow | null> {
    return this.manager().getRepository(ReservationLinkRow).findOne({ where: { code } });
  }

  async setLinkActive(businessId: string, linkId: string, active: boolean): Promise<boolean> {
    const result = await this.manager()
      .getRepository(ReservationLinkRow)
      .update({ id: linkId, businessId }, { active });
    return (result.affected ?? 0) > 0;
  }

  /* ------------------------------------------------------------ reservations */

  async insertReservation(row: NewReservation, manager: EntityManager): Promise<ReservationRow> {
    const repository = manager.getRepository(ReservationRow);
    return repository.save(
      repository.create({
        confirmedAt: null,
        arrivedAt: null,
        seatedAt: null,
        closedAt: null,
        ...row,
      }),
    );
  }

  findReservation(id: string, manager?: EntityManager): Promise<ReservationRow | null> {
    return this.manager(manager).getRepository(ReservationRow).findOne({ where: { id } });
  }

  lockReservation(id: string, manager: EntityManager): Promise<ReservationRow | null> {
    return manager
      .getRepository(ReservationRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  /** Does any booking at this business already hold this code? Asked under the venue lock. */
  async isCodeTaken(businessId: string, code: string, manager: EntityManager): Promise<boolean> {
    const rows = await manager.query<{ n: number }[]>(
      'SELECT count(*)::int AS n FROM reservations WHERE business_id = $1 AND code = $2',
      [businessId, code],
    );
    return Number(rows[0]?.n ?? 0) > 0;
  }

  findByCode(businessId: string, code: string): Promise<ReservationRow | null> {
    return this.manager().getRepository(ReservationRow).findOne({ where: { businessId, code } });
  }

  async updateReservation(
    id: string,
    patch: ReservationPatch,
    manager?: EntityManager,
  ): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await this.manager(manager).getRepository(ReservationRow).update({ id }, patch);
  }

  /**
   * The covers already held over `[from, to)` — one holding per reservation
   * that holds (a hold only while unexpired), with its area.
   */
  async reservationHoldings(
    businessId: string,
    from: Date,
    to: Date,
    now: Date,
    excludeId: string | null,
    manager?: EntityManager,
  ): Promise<ReservationHolding[]> {
    const rows = await this.manager(manager).query<
      { starts_at: Date; ends_at: Date; party_size: number; area_id: string | null }[]
    >(
      `SELECT starts_at, ends_at, party_size, area_id
         FROM reservations
        WHERE business_id = $1
          AND status = ANY($2::text[])
          AND (status <> 'held' OR hold_expires_at > $5)
          AND starts_at < $4
          AND ends_at > $3
          AND ($6::uuid IS NULL OR id <> $6::uuid)`,
      [businessId, [...HOLDING_RESERVATION_STATUSES], from, to, now, excludeId],
    );
    return rows.map((row) => ({
      start: new Date(row.starts_at),
      end: new Date(row.ends_at),
      partySize: Number(row.party_size),
      areaId: row.area_id,
    }));
  }

  /**
   * The slot of each of these reservations that still holds its table (P97a):
   * a hold only while unexpired, and nothing for a booking that was cancelled,
   * completed, expired or never came. The Guest Manager reads a table's
   * commitments through this rather than copying the slot, so a modified or
   * cancelled booking never leaves a stale block on a table.
   */
  async reservationWindows(
    businessId: string,
    ids: readonly string[],
    now: Date,
    manager?: EntityManager,
  ): Promise<{ id: string; start: Date; end: Date; partySize: number }[]> {
    if (ids.length === 0) return [];
    const rows = await this.manager(manager).query<
      { id: string; starts_at: Date; ends_at: Date; party_size: number }[]
    >(
      `SELECT id, starts_at, ends_at, party_size
         FROM reservations
        WHERE business_id = $1
          AND id = ANY($2::uuid[])
          AND status = ANY($3::text[])
          AND (status <> 'held' OR hold_expires_at > $4)`,
      [businessId, [...ids], [...HOLDING_RESERVATION_STATUSES], now],
    );
    return rows.map((row) => ({
      id: row.id,
      start: new Date(row.starts_at),
      end: new Date(row.ends_at),
      partySize: Number(row.party_size),
    }));
  }

  async countLiveHolds(userId: string, now: Date, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM reservations
        WHERE user_id = $1 AND status = 'held' AND hold_expires_at > $2`,
      [userId, now],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async countUpcoming(userId: string, now: Date, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM reservations
        WHERE user_id = $1 AND status = ANY($2::text[]) AND ends_at > $3`,
      [userId, [...UPCOMING_RESERVATION_STATUSES], now],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * P99b: this number's upcoming bookings at this restaurant, earliest first —
   * whoever made them (a phone booking, a host's, an account's confirmed with
   * this number). Served by `reservations_guest_phone_idx`.
   */
  upcomingByPhone(
    businessId: string,
    phoneIndex: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<ReservationRow[]> {
    return this.manager(manager)
      .getRepository(ReservationRow)
      .createQueryBuilder('r')
      .where('r.business_id = :businessId', { businessId })
      .andWhere('r.guest_phone_index = :phoneIndex', { phoneIndex })
      .andWhere('r.status IN (:...statuses)', { statuses: [...UPCOMING_RESERVATION_STATUSES] })
      .andWhere('r.ends_at > :now', { now })
      .orderBy('r.starts_at', 'ASC')
      .addOrderBy('r.id', 'ASC')
      .getMany();
  }

  async listReservations(
    filter: ReservationFilter,
    page: Page,
  ): Promise<{ items: ReservationRow[]; total: number }> {
    const query = this.manager().getRepository(ReservationRow).createQueryBuilder('r');
    if (filter.businessId !== undefined) {
      query.andWhere('r.business_id = :businessId', { businessId: filter.businessId });
    }
    if (filter.status !== undefined)
      query.andWhere('r.status = :status', { status: filter.status });
    if (filter.from !== undefined) query.andWhere('r.ends_at > :from', { from: filter.from });
    if (filter.to !== undefined) query.andWhere('r.starts_at < :to', { to: filter.to });
    const [items, total] = await query
      .orderBy('r.starts_at', 'ASC')
      .addOrderBy('r.id', 'ASC')
      .take(page.limit)
      .skip(page.offset)
      .getManyAndCount();
    return { items, total };
  }

  async reservationsOfUser(
    userId: string,
    page: Page,
  ): Promise<{ items: ReservationRow[]; total: number }> {
    const [items, total] = await this.manager()
      .getRepository(ReservationRow)
      .findAndCount({
        where: { userId },
        order: { startsAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  /**
   * Each guest's record at this business (feature map §22 "no-show
   * tracking"): visits (seated or completed), no-shows and late cancellations,
   * keyed by {@link guestKeyOf}. One query for a whole page.
   */
  async guestHistories(
    businessId: string,
    keys: readonly GuestKey[],
  ): Promise<Map<string, GuestHistory>> {
    const userIds = [...new Set(keys.flatMap((key) => (key.userId === null ? [] : [key.userId])))];
    const phones = [
      ...new Set(
        keys.flatMap((key) =>
          key.userId === null && key.phoneIndex !== null ? [key.phoneIndex] : [],
        ),
      ),
    ];
    const histories = new Map<string, GuestHistory>();
    if (userIds.length === 0 && phones.length === 0) return histories;
    const rows = await this.manager().query<
      {
        user_id: string | null;
        guest_phone_index: string | null;
        visits: number;
        no_shows: number;
        late_cancels: number;
      }[]
    >(
      `SELECT user_id, CASE WHEN user_id IS NULL THEN guest_phone_index END AS guest_phone_index,
              count(*) FILTER (WHERE status IN ('seated', 'completed'))::int AS visits,
              count(*) FILTER (WHERE status = 'no_show')::int AS no_shows,
              count(*) FILTER (WHERE status = 'cancelled' AND late_cancel)::int AS late_cancels
         FROM reservations
        WHERE business_id = $1
          AND (user_id = ANY($2::uuid[]) OR (user_id IS NULL AND guest_phone_index = ANY($3::text[])))
        GROUP BY 1, 2`,
      [businessId, userIds, phones],
    );
    for (const row of rows) {
      const key = guestKeyOf({ userId: row.user_id, phoneIndex: row.guest_phone_index });
      if (key === null) continue;
      histories.set(key, {
        visits: Number(row.visits),
        noShows: Number(row.no_shows),
        lateCancels: Number(row.late_cancels),
      });
    }
    return histories;
  }

  /** Holds that ran out and still say `held` — the sweep's page. */
  /**
   * The bookings behind a page of rows another part of the module is listing
   * (P85d's survey dashboard): one query, never one per row.
   */
  async reservationsByIds(ids: readonly string[]): Promise<Map<string, ReservationRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.manager()
      .getRepository(ReservationRow)
      .find({ where: { id: In([...new Set(ids)]) } });
    return new Map(rows.map((row) => [row.id, row]));
  }

  async lapsedHolds(now: Date, limit: number): Promise<string[]> {
    const rows = await this.manager().query<{ id: string }[]>(
      `SELECT id FROM reservations WHERE status = 'held' AND hold_expires_at <= $1
        ORDER BY hold_expires_at ASC LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => row.id);
  }

  /* ---------------------------------------------------------------- waitlist */

  async insertParty(party: NewWaitlistParty, manager: EntityManager): Promise<WaitlistPartyRow> {
    const repository = manager.getRepository(WaitlistPartyRow);
    return repository.save(
      repository.create({
        ...party,
        status: 'waiting',
        frontNotifiedAt: null,
        notifiedAt: null,
        seatedAt: null,
        closedAt: null,
      }),
    );
  }

  findParty(id: string, manager?: EntityManager): Promise<WaitlistPartyRow | null> {
    return this.manager(manager).getRepository(WaitlistPartyRow).findOne({ where: { id } });
  }

  lockParty(id: string, manager: EntityManager): Promise<WaitlistPartyRow | null> {
    return manager
      .getRepository(WaitlistPartyRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  partyByTokenHash(hash: string): Promise<WaitlistPartyRow | null> {
    return this.manager()
      .getRepository(WaitlistPartyRow)
      .findOne({ where: { statusTokenHash: hash } });
  }

  async updateParty(id: string, patch: WaitlistPatch, manager?: EntityManager): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await this.manager(manager).getRepository(WaitlistPartyRow).update({ id }, patch);
  }

  /** Replace a no-account party's status link. A party with an account never had one. */
  async updatePartyToken(id: string, tokenHash: string): Promise<void> {
    await this.manager()
      .createQueryBuilder()
      .update(WaitlistPartyRow)
      .set({ statusTokenHash: tokenHash })
      .where('id = :id AND status_token_hash IS NOT NULL', { id })
      .execute();
  }

  /** The venue's live parties: waiting or notified. */
  activeParties(businessId: string, manager?: EntityManager): Promise<WaitlistPartyRow[]> {
    return this.manager(manager)
      .getRepository(WaitlistPartyRow)
      .find({
        where: { businessId, status: In([...ACTIVE_WAITLIST_STATUSES]) },
        order: { joinedAt: 'ASC', id: 'ASC' },
      });
  }

  /** When this venue's waitlist parties were seated since an instant — the pace. */
  async seatingsSince(businessId: string, since: Date): Promise<Date[]> {
    const rows = await this.manager().query<{ seated_at: Date }[]>(
      `SELECT seated_at FROM waitlist_parties
        WHERE business_id = $1 AND seated_at >= $2 ORDER BY seated_at ASC`,
      [businessId, since],
    );
    return rows.map((row) => new Date(row.seated_at));
  }

  async listParties(
    filter: WaitlistFilter,
    page: Page,
  ): Promise<{ items: WaitlistPartyRow[]; total: number }> {
    const query = this.manager().getRepository(WaitlistPartyRow).createQueryBuilder('p');
    if (filter.businessId !== undefined) {
      query.andWhere('p.business_id = :businessId', { businessId: filter.businessId });
    }
    if (filter.status !== undefined)
      query.andWhere('p.status = :status', { status: filter.status });
    if (filter.closedSince !== undefined) {
      query.andWhere('(p.closed_at IS NULL OR p.closed_at >= :since)', {
        since: filter.closedSince,
      });
    }
    const [items, total] = await query
      .orderBy('p.joined_at', 'ASC')
      .addOrderBy('p.id', 'ASC')
      .take(page.limit)
      .skip(page.offset)
      .getManyAndCount();
    return { items, total };
  }

  partiesOfUser(userId: string): Promise<WaitlistPartyRow[]> {
    return this.manager()
      .getRepository(WaitlistPartyRow)
      .find({ where: { userId }, order: { joinedAt: 'DESC', id: 'ASC' }, take: 50 });
  }

  /* ------------------------------------------------------------------ kiosks */

  async insertKiosk(kiosk: {
    businessId: string;
    name: string;
    locale: string;
    languages: readonly string[];
    tokenHash: string;
    createdBy: string;
  }): Promise<RestaurantKioskRow> {
    const repository = this.manager().getRepository(RestaurantKioskRow);
    return repository.save(
      repository.create({
        ...kiosk,
        languages: [...kiosk.languages],
        active: true,
        lastSeenAt: null,
        revokedAt: null,
      }),
    );
  }

  kiosksOf(businessId: string): Promise<RestaurantKioskRow[]> {
    return this.manager()
      .getRepository(RestaurantKioskRow)
      .find({ where: { businessId }, order: { createdAt: 'DESC', id: 'ASC' } });
  }

  kioskByTokenHash(tokenHash: string): Promise<RestaurantKioskRow | null> {
    return this.manager().getRepository(RestaurantKioskRow).findOne({ where: { tokenHash } });
  }

  async revokeKiosk(businessId: string, kioskId: string, now: Date): Promise<boolean> {
    const result = await this.manager()
      .getRepository(RestaurantKioskRow)
      .update({ id: kioskId, businessId, active: true }, { active: false, revokedAt: now });
    return (result.affected ?? 0) > 0;
  }

  async touchKiosk(kioskId: string, now: Date): Promise<void> {
    await this.manager()
      .getRepository(RestaurantKioskRow)
      .update({ id: kioskId }, { lastSeenAt: now });
  }

  async listKiosks(page: Page): Promise<{ items: RestaurantKioskRow[]; total: number }> {
    const [items, total] = await this.manager()
      .getRepository(RestaurantKioskRow)
      .findAndCount({
        order: { createdAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  /* ----------------------------------------------------------------- erasure */

  reservationRowsOfUser(userId: string): Promise<ReservationRow[]> {
    return this.manager()
      .getRepository(ReservationRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  waitlistRowsOfUser(userId: string): Promise<WaitlistPartyRow[]> {
    return this.manager()
      .getRepository(WaitlistPartyRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  /**
   * `AUTH-6`: a reservation still ahead is cancelled (the table goes back to the
   * room), then every row loses the person — account, name, contact, requests,
   * card — and keeps what the business's book counts. Answers the rows changed.
   */
  async detachUser(userId: string, now: Date, manager: EntityManager): Promise<number> {
    await manager.query(
      `UPDATE reservations
          SET status = 'cancelled', cancelled_by = 'system', closed_at = $2, updated_at = $2
        WHERE user_id = $1 AND status IN ('held', 'confirmed', 'arrived')`,
      [userId, now],
    );
    const rows = await manager.query<{ id: string }[]>(
      `WITH detached AS (
         UPDATE reservations
            SET user_id = NULL, guest_name = NULL, guest_phone_encrypted = NULL,
                guest_phone_index = NULL, guest_email_encrypted = NULL, special_requests = NULL,
                host_note = NULL, card_method_id = NULL, card_held_at = NULL, updated_at = $2
          WHERE user_id = $1
          RETURNING id)
       SELECT id FROM detached`,
      [userId, now],
    );
    return rows.length;
  }

  /** Forget which staff member set a setting, made a link or a kiosk; the rows stay. */
  async forgetStaff(userId: string, manager: EntityManager): Promise<number> {
    // Sequential: inside a transaction every query runs on one connection, and
    // `pg` deprecates a second issued while the first is in flight.
    const settings = await manager
      .getRepository(ReservationSettingsRow)
      .update({ updatedBy: userId }, { updatedBy: null });
    const links = await manager
      .getRepository(ReservationLinkRow)
      .update({ createdBy: userId }, { createdBy: null });
    const kiosks = await manager
      .getRepository(RestaurantKioskRow)
      .update({ createdBy: userId }, { createdBy: null });
    return [settings, links, kiosks].reduce((sum, result) => sum + (result.affected ?? 0), 0);
  }

  /**
   * P101g · whether this account was at **any** of these listings since
   * `since`: a reservation that arrived, was seated or completed, or a waitlist
   * party that was seated — an enterprise audience's `diners` rule, asked about
   * one viewer at a serve. A booking that never happened is not a visit.
   */
  async visitedSince(
    userId: string,
    businessIds: readonly string[],
    since: Date,
  ): Promise<boolean> {
    if (businessIds.length === 0) return false;
    const rows: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM reservations
        WHERE user_id = $1 AND business_id = ANY($2::uuid[])
          AND status IN ('arrived', 'seated', 'completed') AND starts_at >= $3
       UNION ALL
       SELECT 1 FROM waitlist_parties
        WHERE user_id = $1 AND business_id = ANY($2::uuid[])
          AND status = 'seated' AND seated_at >= $3
       LIMIT 1`,
      [userId, [...businessIds], since],
    );
    return rows.length > 0;
  }

  async deletePartiesOfUser(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(WaitlistPartyRow).delete({ userId });
    return result.affected ?? 0;
  }
}
