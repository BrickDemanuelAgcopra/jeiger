/**
 * Every read and write of `rsvps` and `event_rsvp_settings`. Nothing outside
 * this module calls it, and it reads no other module's table.
 *
 * **Capacity is a sum across rows**, which no CHECK can hold, so every write
 * that can change a headcount takes {@link lockEvent} — a transaction-scoped
 * advisory lock on the event id (CLAUDE.md, the P44 venue-capacity pattern) —
 * before it reads the sum. A row lock on one RSVP cannot protect a total.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, LessThan, type EntityManager } from 'typeorm';
import {
  ACTIVE_EVENT_WAITLIST_STATUSES,
  ATTENDANCE_STATUSES,
  COUNTED_RSVP_STATUSES,
  LISTED_RSVP_STATUSES,
  PLACE_HOLDING_STATUSES,
  type AttendanceStatus,
  type EventWaitlistStatus,
  type RsvpStatus,
} from '@jeiger/contracts';

import { CheckInRow, RsvpRow, RsvpSettingsRow, WaitlistEntryRow } from './entities/rsvp.entity.js';

export type SettingsWrite = Pick<
  RsvpSettingsRow,
  | 'eventId'
  | 'capacity'
  | 'opensAt'
  | 'closesAt'
  | 'maxGuests'
  | 'questions'
  | 'waitlistEnabled'
  | 'updatedBy'
> &
  // TASK-173: a Meetup's options; every other kind leaves them at their defaults.
  Partial<
    Pick<
      RsvpSettingsRow,
      | 'allowMaybe'
      | 'approvalRequired'
      | 'plusOneNamesRequired'
      | 'shareLinkRsvp'
      | 'hideGuestList'
      | 'hideGuestCount'
      | 'remindersEnabled'
      | 'guestUploads'
    >
  >;

export type NewRsvp = Pick<
  RsvpRow,
  | 'eventId'
  | 'groupId'
  | 'userId'
  | 'status'
  | 'guests'
  | 'answers'
  | 'respondedAt'
  | 'firstGoingAt'
  | 'addedBy'
  | 'removedBy'
>;

export type RsvpPatch = Partial<
  Pick<
    RsvpRow,
    | 'status'
    | 'guests'
    | 'answers'
    | 'respondedAt'
    | 'firstGoingAt'
    | 'addedBy'
    | 'removedBy'
    | 'attendance'
    | 'attendanceAt'
    | 'attendanceMethod'
    | 'attendanceBy'
    | 'qrTokenHash'
    | 'qrIssuedAt'
  >
>;

export type NewWaitlistEntry = Pick<
  WaitlistEntryRow,
  'eventId' | 'groupId' | 'userId' | 'status' | 'guests' | 'priority' | 'joinedAt'
>;

export type WaitlistPatch = Partial<
  Pick<
    WaitlistEntryRow,
    | 'status'
    | 'guests'
    | 'priority'
    | 'positionOverride'
    | 'offeredAt'
    | 'claimExpiresAt'
    | 'resolvedAt'
    | 'removedBy'
  >
>;

export type NewCheckIn = Pick<
  CheckInRow,
  'eventId' | 'rsvpId' | 'userId' | 'action' | 'method' | 'guests' | 'recordedBy' | 'recordedAt'
>;

export interface RsvpCounts {
  readonly going: number;
  readonly maybe: number;
  /** Going attendees plus their guests. */
  readonly headcount: number;
}

@Injectable()
export class RsvpStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * ----------------------------------------------------------------- settings
   */

  async settingsFor(
    eventId: string,
    manager?: EntityManager,
  ): Promise<RsvpSettingsRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(RsvpSettingsRow)
        .findOne({ where: { eventId } })) ?? undefined
    );
  }

  async saveSettings(write: SettingsWrite, manager: EntityManager): Promise<RsvpSettingsRow> {
    const repository = manager.getRepository(RsvpSettingsRow);
    await repository.upsert(write, ['eventId']);
    return repository.findOneOrFail({ where: { eventId: write.eventId } });
  }

  /*
   * --------------------------------------------------------------------- lock
   */

  /** Serialise every headcount-changing write on one event, until the transaction ends. */
  async lockEvent(eventId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [eventId]);
  }

  /*
   * ------------------------------------------------------------------- rsvps
   */

  async find(
    eventId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<RsvpRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(RsvpRow)
        .findOne({ where: { eventId, userId } })) ?? undefined
    );
  }

  async insert(row: NewRsvp, manager: EntityManager): Promise<RsvpRow> {
    const repository = manager.getRepository(RsvpRow);
    return repository.save(repository.create(row));
  }

  async update(id: string, patch: RsvpPatch, manager: EntityManager): Promise<RsvpRow> {
    const repository = manager.getRepository(RsvpRow);
    await repository.update({ id }, patch);
    return repository.findOneOrFail({ where: { id } });
  }

  /**
   * TASK-258c (q1486): the places a Meetup's guest list holds — every guest in
   * a place-holding status and their plus-ones — so a paid Meetup's checkout
   * counts them beside its own orders. Asked for a Meetup only.
   */
  async meetupGuestPlaces(eventId: string, manager?: EntityManager): Promise<number> {
    const rows = await this.manager(manager).query<{ total: number }[]>(
      `SELECT COALESCE(SUM(1 + plus_ones), 0)::int AS total
         FROM event_guests
        WHERE event_id = $1 AND status = ANY($2::text[])`,
      [eventId, [...PLACE_HOLDING_STATUSES]],
    );
    return Number(rows[0]?.total ?? 0);
  }

  /**
   * People counted against capacity, optionally leaving one account's own row
   * out.
   *
   * **Two terms, not one** (P86a): every Yes and its guests, **plus the party
   * of every live waitlist offer**. A place held for somebody who has been
   * promoted is spent as far as anybody else is concerned — that is the whole
   * point of a claim window — so leaving it out would let a passer-by take the
   * seat the queue had just given away.
   *
   * A lapsed offer counts for nothing, decided by `claim_expires_at` against
   * `now` rather than by a sweep having run: the P81a rule that a temporary
   * claim on inventory **expires by being read**, which makes the delayed job
   * bookkeeping rather than the guarantee.
   *
   * `excludeUserId` leaves out all three of that account's rows, which is what
   * makes "claim the offer you are holding" arithmetic work: the claimant's
   * held place must not be counted against the Yes that is spending it.
   *
   * **The third term is P86b's** (`RSVP-4`): an unpaid ticket order holds the
   * places it is for until `hold_expires_at`, exactly as an offer does. Three
   * books over one room, and one lock over all three (the P81a rule) — a
   * passer-by must not take the seat a checkout is paying for, and a settled
   * order is already in the first term because it wrote an `rsvps` row.
   */
  async headcount(
    eventId: string,
    manager?: EntityManager,
    excludeUserId?: string,
    now: Date = new Date(),
  ): Promise<number> {
    const rows = await this.manager(manager).query<{ total: number }[]>(
      `SELECT (
                SELECT COALESCE(SUM(1 + guests), 0)::int
                  FROM rsvps
                 WHERE event_id = $1 AND status = ANY($2::text[])
                   AND ($3::uuid IS NULL OR user_id <> $3::uuid)
              ) + (
                SELECT COALESCE(SUM(1 + guests), 0)::int
                  FROM event_waitlist_entries
                 WHERE event_id = $1 AND status = 'offered' AND claim_expires_at > $4
                   AND ($3::uuid IS NULL OR user_id <> $3::uuid)
              ) + (
                SELECT COALESCE(SUM(quantity), 0)::int
                  FROM event_ticket_orders
                 WHERE event_id = $1 AND status = 'pending' AND hold_expires_at > $4
                   AND ($3::uuid IS NULL OR buyer_user_id IS NULL
                        OR buyer_user_id <> $3::uuid)
              ) AS total`,
      [eventId, [...COUNTED_RSVP_STATUSES], excludeUserId ?? null, now],
    );
    return rows[0]?.total ?? 0;
  }

  async counts(eventId: string, manager?: EntityManager): Promise<RsvpCounts> {
    const rows = await this.manager(manager).query<RsvpCounts[]>(
      `SELECT count(*) FILTER (WHERE status = 'going')::int AS going,
              count(*) FILTER (WHERE status = 'maybe')::int AS maybe,
              COALESCE(SUM(1 + guests) FILTER (WHERE status = 'going'), 0)::int AS headcount
         FROM rsvps
        WHERE event_id = $1`,
      [eventId],
    );
    return rows[0] ?? { going: 0, maybe: 0, headcount: 0 };
  }

  /** Going first, then Maybe, each in the order they answered. */
  async listed(
    eventId: string,
    statuses: readonly RsvpStatus[] = LISTED_RSVP_STATUSES,
  ): Promise<RsvpRow[]> {
    const rows = await this.dataSource.getRepository(RsvpRow).find({
      where: { eventId, status: In([...statuses]) },
      order: { respondedAt: 'ASC', id: 'ASC' },
    });
    return rows.toSorted((a, b) => rank(a.status) - rank(b.status));
  }

  /**
   * A page of RSVPs for §40's *RSVPs & Attendance ▸ RSVPs* console (P55).
   *
   * Filtered by event and by status, newest answer first — the order an
   * operator looking into "somebody says their RSVP vanished" wants, and the
   * opposite of {@link allFor}'s, which is an attendee list and reads
   * chronologically.
   */
  async adminList(filter: {
    readonly eventId?: string;
    readonly userId?: string;
    readonly statuses?: readonly RsvpStatus[];
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: RsvpRow[]; total: number }> {
    const builder = this.dataSource
      .getRepository(RsvpRow)
      .createQueryBuilder('r')
      .orderBy('r.responded_at', 'DESC')
      .addOrderBy('r.id', 'DESC')
      .skip(filter.offset)
      .take(filter.limit);

    if (filter.eventId !== undefined) {
      builder.andWhere('r.event_id = :eventId', { eventId: filter.eventId });
    }
    if (filter.userId !== undefined) {
      builder.andWhere('r.user_id = :userId', { userId: filter.userId });
    }
    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      builder.andWhere('r.status IN (:...statuses)', { statuses: [...filter.statuses] });
    }

    const [items, total] = await builder.getManyAndCount();
    return { items, total };
  }

  /** Every RSVP on the event, whatever its status — the organizer's view. */
  async allFor(eventId: string): Promise<RsvpRow[]> {
    return this.dataSource
      .getRepository(RsvpRow)
      .find({ where: { eventId }, order: { respondedAt: 'ASC', id: 'ASC' } });
  }

  /** Account ids with one of these statuses on the event — a notification's audience. */
  async userIdsWith(eventId: string, statuses: readonly RsvpStatus[]): Promise<string[]> {
    const rows = await this.dataSource
      .getRepository(RsvpRow)
      .find({ where: { eventId, status: In([...statuses]) }, select: { userId: true } });
    return rows.map((row) => row.userId);
  }

  /*
   * P88a · `NOT-1`: the reads behind `EventBroadcastAudience`. Two sources —
   * RSVPs by status, and the live queue — keyset-paged on the account id,
   * ids only. The statuses are always the caller's closed lists
   * (`LISTED_RSVP_STATUSES`, one status, `ACTIVE_EVENT_WAITLIST_STATUSES`).
   */

  async rsvpCountWith(eventId: string, statuses: readonly RsvpStatus[]): Promise<number> {
    const rows = await this.dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM rsvps WHERE event_id = $1 AND status = ANY($2::text[])`,
      [eventId, [...statuses]],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async rsvpPageWith(
    eventId: string,
    statuses: readonly RsvpStatus[],
    after: string | null,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT user_id FROM rsvps
        WHERE event_id = $1 AND status = ANY($2::text[])
          AND ($3::uuid IS NULL OR user_id > $3::uuid)
        ORDER BY user_id
        LIMIT $4`,
      [eventId, [...statuses], after, limit],
    );
    return rows.map((row) => row.user_id);
  }

  async activeWaitlistCount(eventId: string): Promise<number> {
    const rows = await this.dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM event_waitlist_entries
        WHERE event_id = $1 AND status = ANY($2::text[])`,
      [eventId, [...ACTIVE_EVENT_WAITLIST_STATUSES]],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async activeWaitlistPage(
    eventId: string,
    after: string | null,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT user_id FROM event_waitlist_entries
        WHERE event_id = $1 AND status = ANY($2::text[])
          AND ($3::uuid IS NULL OR user_id > $3::uuid)
        ORDER BY user_id
        LIMIT $4`,
      [eventId, [...ACTIVE_EVENT_WAITLIST_STATUSES], after, limit],
    );
    return rows.map((row) => row.user_id);
  }

  /**
   * What the export shows about each of these accounts on this event: their
   * listed RSVP, or failing that their live queue entry. An account with
   * neither is absent — it is not in the event's population.
   */
  async broadcastFactsAmong(
    eventId: string,
    userIds: readonly string[],
  ): Promise<
    {
      userId: string;
      status: string;
      guests: number;
      respondedAt: Date;
      attendance: string | null;
    }[]
  > {
    if (userIds.length === 0) return [];
    const rows = await this.dataSource.query<
      {
        user_id: string;
        status: string;
        guests: number;
        responded_at: Date;
        attendance: string | null;
      }[]
    >(
      `SELECT user_id, status, guests, responded_at, attendance FROM rsvps
        WHERE event_id = $1 AND status = ANY($2::text[]) AND user_id = ANY($3::uuid[])
       UNION ALL
       SELECT w.user_id, 'waitlist', w.guests, w.joined_at, NULL FROM event_waitlist_entries w
        WHERE w.event_id = $1 AND w.status = ANY($4::text[]) AND w.user_id = ANY($3::uuid[])
          AND NOT EXISTS (
            SELECT 1 FROM rsvps r
             WHERE r.event_id = $1 AND r.user_id = w.user_id AND r.status = ANY($2::text[])
          )`,
      [eventId, [...LISTED_RSVP_STATUSES], [...userIds], [...ACTIVE_EVENT_WAITLIST_STATUSES]],
    );
    return rows.map((row) => ({
      userId: row.user_id,
      status: row.status,
      guests: Number(row.guests),
      respondedAt: new Date(row.responded_at),
      attendance: row.attendance,
    }));
  }

  /**
   * TASK-170 · `EVT-11`: the accounts that said Yes to any of these events,
   * most recent answer first — the invitee picker's "past guests" from this
   * module's rows. The event ids are the event module's answer (the organizer's
   * other events); this store never learns who organised what.
   */
  async goingUserIdsAcross(eventIds: readonly string[], limit: number): Promise<string[]> {
    if (eventIds.length === 0) return [];
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT user_id FROM rsvps
        WHERE event_id = ANY($1::uuid[]) AND status = 'going'
        GROUP BY user_id
        ORDER BY max(responded_at) DESC
        LIMIT $2`,
      [[...eventIds], limit],
    );
    return rows.map((row) => row.user_id);
  }

  /** Events this account said Yes or Maybe to. The calendar's second source. */
  async attendingEventIds(userId: string): Promise<string[]> {
    const rows = await this.dataSource.getRepository(RsvpRow).find({
      where: { userId, status: In([...LISTED_RSVP_STATUSES]) },
      select: { eventId: true },
    });
    return rows.map((row) => row.eventId);
  }

  /**
   * P87c: which of these accounts is on **this** event's attendee list — the
   * inverse of `attendingEventIds`, over the same `LISTED_RSVP_STATUSES`, so
   * "on the list" means one thing wherever it is asked. Instant Match's
   * question, and deliberately not a `going`-only one: a Maybe who turned up
   * is at the event, and is the same person the door scanner will check in.
   */
  async attendingAmong(eventId: string, userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await this.dataSource.getRepository(RsvpRow).find({
      where: {
        eventId,
        userId: In([...userIds]),
        status: In([...LISTED_RSVP_STATUSES]),
      },
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  /**
   * Going attendees whose first Yes on this event is their first Yes anywhere
   * in the same group — or anywhere at all, for a standalone event.
   */
  async firstTimers(eventId: string): Promise<number> {
    const rows = await this.dataSource.query<{ total: number }[]>(
      `SELECT count(*)::int AS total
         FROM rsvps r
        WHERE r.event_id = $1 AND r.status = 'going'
          AND NOT EXISTS (
            SELECT 1 FROM rsvps earlier
             WHERE earlier.user_id = r.user_id
               AND earlier.event_id <> r.event_id
               AND earlier.first_going_at IS NOT NULL
               AND earlier.first_going_at < r.first_going_at
               AND (r.group_id IS NULL OR earlier.group_id = r.group_id))`,
      [eventId],
    );
    return rows[0]?.total ?? 0;
  }

  /** `rsvp_count`: events this account has said Yes to and not been removed from. */
  async goingCountOf(userId: string): Promise<number> {
    return this.dataSource.getRepository(RsvpRow).count({ where: { userId, status: 'going' } });
  }

  /**
   * `events_attended`: events this account was **recorded at** (P86a, q267).
   *
   * Beside `rsvp_count` rather than replacing it. `rsvp_count` has meant
   * "standing Yes answers" on every profile since P48, and quietly changing what
   * a published number counts is worse than adding a second one that says what
   * it means. Neither is shown until `profile.visible_stats` names it.
   */
  async attendedCountOf(userId: string): Promise<number> {
    return this.dataSource
      .getRepository(RsvpRow)
      .count({ where: { userId, attendance: 'checked_in' } });
  }

  /*
   * ------------------------------------------------------- RSVP-2, the queue
   */

  /** One account's live entry on an event, if it has one. */
  async waitlistEntryOf(
    eventId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<WaitlistEntryRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(WaitlistEntryRow)
        .findOne({
          where: { eventId, userId, status: In([...ACTIVE_EVENT_WAITLIST_STATUSES]) },
        })) ?? undefined
    );
  }

  async waitlistEntry(id: string, manager?: EntityManager): Promise<WaitlistEntryRow | undefined> {
    return (
      (await this.manager(manager).getRepository(WaitlistEntryRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /**
   * Every entry still in an event's queue.
   *
   * Unordered on purpose: the order is `eventWaitlistLine`'s, a pure function
   * three surfaces share, and a second one in SQL could disagree with it.
   */
  async waitlistEntries(eventId: string, manager?: EntityManager): Promise<WaitlistEntryRow[]> {
    return this.manager(manager)
      .getRepository(WaitlistEntryRow)
      .find({ where: { eventId, status: In([...ACTIVE_EVENT_WAITLIST_STATUSES]) } });
  }

  async insertWaitlistEntry(
    row: NewWaitlistEntry,
    manager: EntityManager,
  ): Promise<WaitlistEntryRow> {
    const repository = manager.getRepository(WaitlistEntryRow);
    return repository.save(repository.create(row));
  }

  async updateWaitlistEntry(
    id: string,
    patch: WaitlistPatch,
    manager: EntityManager,
  ): Promise<WaitlistEntryRow> {
    const repository = manager.getRepository(WaitlistEntryRow);
    await repository.update({ id }, patch);
    return repository.findOneOrFail({ where: { id } });
  }

  /** Offers whose window has closed, on this event, under the caller's lock. */
  async lapsedOffers(
    eventId: string,
    now: Date,
    manager: EntityManager,
  ): Promise<WaitlistEntryRow[]> {
    return manager
      .getRepository(WaitlistEntryRow)
      .find({ where: { eventId, status: 'offered', claimExpiresAt: LessThan(now) } });
  }

  async waitlistCounts(
    eventId: string,
    manager?: EntityManager,
  ): Promise<{ waiting: number; offered: number }> {
    const rows = await this.manager(manager).query<{ waiting: number; offered: number }[]>(
      `SELECT count(*) FILTER (WHERE status = 'waiting')::int AS waiting,
              count(*) FILTER (WHERE status = 'offered')::int AS offered
         FROM event_waitlist_entries
        WHERE event_id = $1`,
      [eventId],
    );
    return rows[0] ?? { waiting: 0, offered: 0 };
  }

  /** A page of queue entries for §40's *RSVPs & Attendance ▸ Waitlists*. */
  async adminWaitlist(filter: {
    readonly eventId?: string;
    readonly userId?: string;
    readonly statuses?: readonly EventWaitlistStatus[];
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: WaitlistEntryRow[]; total: number }> {
    const builder = this.dataSource
      .getRepository(WaitlistEntryRow)
      .createQueryBuilder('w')
      .orderBy('w.joined_at', 'DESC')
      .addOrderBy('w.id', 'DESC')
      .skip(filter.offset)
      .take(filter.limit);

    if (filter.eventId !== undefined) {
      builder.andWhere('w.event_id = :eventId', { eventId: filter.eventId });
    }
    if (filter.userId !== undefined) {
      builder.andWhere('w.user_id = :userId', { userId: filter.userId });
    }
    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      builder.andWhere('w.status IN (:...statuses)', { statuses: [...filter.statuses] });
    }

    const [items, total] = await builder.getManyAndCount();
    return { items, total };
  }

  /*
   * -------------------------------------------- RSVP-3, attendance and its log
   */

  /**
   * The RSVP a scanned token belongs to, **scoped to its event**.
   *
   * A real token presented under another event's id is a forged token
   * (ADR-054), so the event is part of the lookup and not something checked
   * afterwards.
   */
  async rsvpByQrHash(
    eventId: string,
    qrTokenHash: string,
    manager?: EntityManager,
  ): Promise<RsvpRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(RsvpRow)
        .findOne({ where: { eventId, qrTokenHash } })) ?? undefined
    );
  }

  /** One append to the attendance history. There is no update and no upsert. */
  async insertCheckIn(row: NewCheckIn, manager: EntityManager): Promise<CheckInRow> {
    const repository = manager.getRepository(CheckInRow);
    return repository.save(repository.create(row));
  }

  async attendanceCounts(
    eventId: string,
    manager?: EntityManager,
  ): Promise<{ checkedIn: number; noShow: number; undecided: number }> {
    const rows = await this.manager(manager).query<
      { checkedIn: number; noShow: number; undecided: number }[]
    >(
      `SELECT count(*) FILTER (WHERE attendance = 'checked_in')::int AS "checkedIn",
              count(*) FILTER (WHERE attendance = 'no_show')::int   AS "noShow",
              count(*) FILTER (WHERE attendance IS NULL)::int       AS "undecided"
         FROM rsvps
        WHERE event_id = $1 AND status = ANY($2::text[])`,
      [eventId, [...LISTED_RSVP_STATUSES]],
    );
    return rows[0] ?? { checkedIn: 0, noShow: 0, undecided: 0 };
  }

  /** This account's own attendance history, newest first. */
  async attendanceHistoryOf(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: RsvpRow[]; total: number }> {
    const [items, total] = await this.dataSource.getRepository(RsvpRow).findAndCount({
      where: { userId, attendance: In([...ATTENDANCE_STATUSES]) },
      order: { attendanceAt: 'DESC', id: 'DESC' },
      take: limit,
      skip: offset,
    });
    return { items, total };
  }

  /** A page of attendance rows for §40's *QR Check-ins* and *No-shows*. */
  async adminAttendance(filter: {
    readonly eventId?: string;
    readonly userId?: string;
    readonly statuses: readonly AttendanceStatus[];
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: RsvpRow[]; total: number }> {
    const builder = this.dataSource
      .getRepository(RsvpRow)
      .createQueryBuilder('r')
      .where('r.attendance IN (:...statuses)', { statuses: [...filter.statuses] })
      .orderBy('r.attendance_at', 'DESC')
      .addOrderBy('r.id', 'DESC')
      .skip(filter.offset)
      .take(filter.limit);

    if (filter.eventId !== undefined) {
      builder.andWhere('r.event_id = :eventId', { eventId: filter.eventId });
    }
    if (filter.userId !== undefined) {
      builder.andWhere('r.user_id = :userId', { userId: filter.userId });
    }

    const [items, total] = await builder.getManyAndCount();
    return { items, total };
  }

  /**
   * The retention sweep — one of the **two** deletes this module has over
   * `event_check_ins`, the other being the erasure contributor's.
   *
   * `rsvp-append-only.test.ts` greps the module for any third, which is what
   * "append-only" means for a table PostgreSQL cannot be told to enforce it on
   * (the P58 rule).
   */
  async deleteCheckInsBefore(before: Date, limit: number): Promise<number> {
    // The DELETE sits **inside** a CTE and the statement ends in a SELECT: a
    // top-level `DELETE … RETURNING` through `manager.query` hands back
    // `[rows, affected]` rather than rows, which is the P50 trap.
    const rows = await this.dataSource.query<{ deleted: number }[]>(
      `WITH doomed AS (
         SELECT id FROM event_check_ins WHERE recorded_at < $1 ORDER BY recorded_at LIMIT $2
       ), removed AS (
         DELETE FROM event_check_ins WHERE id IN (SELECT id FROM doomed) RETURNING 1
       )
       SELECT count(*)::int AS deleted FROM removed`,
      [before, limit],
    );
    return rows[0]?.deleted ?? 0;
  }

  /*
   * P100d · registration answer retention (`AnswerRetention`, ADR-139).
   */

  /**
   * Events whose RSVPs closed before the cut-off and that still hold answers,
   * keyset-paged on `(closes_at, event_id)`. A candidate, not a verdict: the
   * sweep asks the event module whether it has **ended**.
   */
  async answerRetentionCandidates(
    before: Date,
    after: { readonly closesAt: Date; readonly eventId: string } | undefined,
    limit: number,
  ): Promise<{ eventId: string; closesAt: Date }[]> {
    const rows = await this.dataSource.query<{ event_id: string; closes_at: Date }[]>(
      `SELECT s.event_id, s.closes_at
         FROM event_rsvp_settings s
        WHERE s.closes_at < $1
          AND ($2::timestamptz IS NULL OR (s.closes_at, s.event_id) > ($2::timestamptz, $3::uuid))
          AND EXISTS (
                SELECT 1 FROM rsvps r
                 WHERE r.event_id = s.event_id AND r.answers_json <> '[]'::jsonb
              )
        ORDER BY s.closes_at, s.event_id
        LIMIT $4`,
      [before, after?.closesAt ?? null, after?.eventId ?? null, limit],
    );
    return rows.map((row) => ({ eventId: row.event_id, closesAt: new Date(row.closes_at) }));
  }

  /** Clear every answer on one event's RSVPs; the count of rows that held any. */
  async clearAnswers(eventId: string): Promise<number> {
    // Inside a CTE, ending in a SELECT — the P50 `[rows, affected]` trap again.
    const rows = await this.dataSource.query<{ cleared: number }[]>(
      `WITH cleared AS (
         UPDATE rsvps SET answers_json = '[]'::jsonb
          WHERE event_id = $1 AND answers_json <> '[]'::jsonb
          RETURNING 1
       )
       SELECT count(*)::int AS cleared FROM cleared`,
      [eventId],
    );
    return rows[0]?.cleared ?? 0;
  }

  /*
   * ------------------------------------------------------------------ erasure
   */

  async ofUser(userId: string): Promise<RsvpRow[]> {
    return this.dataSource
      .getRepository(RsvpRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  async waitlistEntriesOfUser(userId: string): Promise<WaitlistEntryRow[]> {
    return this.dataSource
      .getRepository(WaitlistEntryRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  async checkInsOfUser(userId: string): Promise<CheckInRow[]> {
    return this.dataSource
      .getRepository(CheckInRow)
      .find({ where: { userId }, order: { recordedAt: 'ASC' } });
  }

  /** Delete this account's RSVPs and forget it as the organizer who added or removed anyone. */
  async erase(
    userId: string,
    manager: EntityManager,
  ): Promise<{ deleted: number; forgotten: number }> {
    const deleted = await manager.getRepository(RsvpRow).delete({ userId });
    const added = await manager
      .getRepository(RsvpRow)
      .update({ addedBy: userId }, { addedBy: null });
    const removed = await manager
      .getRepository(RsvpRow)
      .update({ removedBy: userId }, { removedBy: null });
    const settings = await manager
      .getRepository(RsvpSettingsRow)
      .update({ updatedBy: userId }, { updatedBy: null });

    /*
     * P86a. The queue and the attendance log are this module's rows too, and a
     * registry contributor that erased one table and forgot the other is
     * exactly what `DataRightsRegistry`'s one-interface rule exists to prevent.
     *
     * This is the **second** of the module's two deletes over `event_check_ins`
     * (the retention sweep is the other), and the reason
     * `rsvp-append-only.test.ts` allows a `delete` here by name rather than
     * forbidding it everywhere.
     */
    const queued = await manager.getRepository(WaitlistEntryRow).delete({ userId });
    const checkIns = await manager.getRepository(CheckInRow).delete({ userId });
    const queueRemovals = await manager
      .getRepository(WaitlistEntryRow)
      .update({ removedBy: userId }, { removedBy: null });
    const recorded = await manager
      .getRepository(CheckInRow)
      .update({ recordedBy: userId }, { recordedBy: null });
    const attributed = await manager
      .getRepository(RsvpRow)
      .update({ attendanceBy: userId }, { attendanceBy: null });

    return {
      deleted: (deleted.affected ?? 0) + (queued.affected ?? 0) + (checkIns.affected ?? 0),
      forgotten:
        (added.affected ?? 0) +
        (removed.affected ?? 0) +
        (settings.affected ?? 0) +
        (queueRemovals.affected ?? 0) +
        (recorded.affected ?? 0) +
        (attributed.affected ?? 0),
    };
  }

  /** P50: standing Yes answers across a group's events, for its statistics. */
  async goingCountForGroup(groupId: string): Promise<number> {
    const rows: { count: number }[] = await this.manager().query(
      `SELECT count(*)::int AS count FROM rsvps WHERE group_id = $1 AND status = 'going'`,
      [groupId],
    );
    return rows[0]?.count ?? 0;
  }

  /*
   * --------------------------------------------------- P100e saved segments
   */

  /**
   * Which of these accounts were checked in at an event of one of these groups
   * at or after `since` — a segment's `attended` rule. The RSVP's **current**
   * mark, so an undone check-in no longer counts (the analytics rule).
   */
  async checkedInAmong(
    groupIds: readonly string[],
    since: Date,
    userIds: readonly string[],
  ): Promise<string[]> {
    if (groupIds.length === 0 || userIds.length === 0) return [];
    const rows: { user_id: string }[] = await this.manager().query(
      `SELECT DISTINCT user_id FROM rsvps
        WHERE group_id = ANY($1::uuid[]) AND attendance = 'checked_in' AND attendance_at >= $2
          AND user_id = ANY($3::uuid[])`,
      [[...groupIds], since, [...userIds]],
    );
    return rows.map((row) => row.user_id);
  }

  /**
   * Which of these accounts answered this event with one of these statuses —
   * a segment's `rsvp_status` rule. The event's rows must carry one of the
   * scope's groups, so a rule over an event that is no longer the subject's
   * matches nobody.
   */
  async answeredAmong(
    eventId: string,
    groupIds: readonly string[],
    statuses: readonly RsvpStatus[],
    userIds: readonly string[],
  ): Promise<string[]> {
    if (groupIds.length === 0 || statuses.length === 0 || userIds.length === 0) return [];
    const rows: { user_id: string }[] = await this.manager().query(
      `SELECT user_id FROM rsvps
        WHERE event_id = $1 AND group_id = ANY($2::uuid[]) AND status = ANY($3::text[])
          AND user_id = ANY($4::uuid[])`,
      [eventId, [...groupIds], [...statuses], [...userIds]],
    );
    return rows.map((row) => row.user_id);
  }

  /** Which of these accounts are in this event's live queue (`waiting` or `offered`). */
  async queuedAmong(
    eventId: string,
    groupIds: readonly string[],
    userIds: readonly string[],
  ): Promise<string[]> {
    if (groupIds.length === 0 || userIds.length === 0) return [];
    const rows: { user_id: string }[] = await this.manager().query(
      `SELECT user_id FROM event_waitlist_entries
        WHERE event_id = $1 AND group_id = ANY($2::uuid[]) AND status = ANY($3::text[])
          AND user_id = ANY($4::uuid[])`,
      [eventId, [...groupIds], [...ACTIVE_EVENT_WAITLIST_STATUSES], [...userIds]],
    );
    return rows.map((row) => row.user_id);
  }
}

function rank(status: RsvpStatus): number {
  return LISTED_RSVP_STATUSES.indexOf(status) === -1
    ? LISTED_RSVP_STATUSES.length
    : LISTED_RSVP_STATUSES.indexOf(status);
}
