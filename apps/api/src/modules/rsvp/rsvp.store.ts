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
import { DataSource, In, type EntityManager } from 'typeorm';
import { COUNTED_RSVP_STATUSES, LISTED_RSVP_STATUSES, type RsvpStatus } from '@jeiger/contracts';

import { RsvpRow, RsvpSettingsRow } from './entities/rsvp.entity.js';

export type SettingsWrite = Pick<
  RsvpSettingsRow,
  'eventId' | 'capacity' | 'opensAt' | 'closesAt' | 'maxGuests' | 'questions' | 'updatedBy'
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
    'status' | 'guests' | 'answers' | 'respondedAt' | 'firstGoingAt' | 'addedBy' | 'removedBy'
  >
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

  /** People counted against capacity, optionally leaving one account's own RSVP out. */
  async headcount(
    eventId: string,
    manager?: EntityManager,
    excludeUserId?: string,
  ): Promise<number> {
    const rows = await this.manager(manager).query<{ total: number }[]>(
      `SELECT COALESCE(SUM(1 + guests), 0)::int AS total
         FROM rsvps
        WHERE event_id = $1 AND status = ANY($2::text[])
          AND ($3::uuid IS NULL OR user_id <> $3::uuid)`,
      [eventId, [...COUNTED_RSVP_STATUSES], excludeUserId ?? null],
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

  /** Events this account said Yes or Maybe to. The calendar's second source. */
  async attendingEventIds(userId: string): Promise<string[]> {
    const rows = await this.dataSource.getRepository(RsvpRow).find({
      where: { userId, status: In([...LISTED_RSVP_STATUSES]) },
      select: { eventId: true },
    });
    return rows.map((row) => row.eventId);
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

  /*
   * ------------------------------------------------------------------ erasure
   */

  async ofUser(userId: string): Promise<RsvpRow[]> {
    return this.dataSource
      .getRepository(RsvpRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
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
    return {
      deleted: deleted.affected ?? 0,
      forgotten: (added.affected ?? 0) + (removed.affected ?? 0) + (settings.affected ?? 0),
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
}

function rank(status: RsvpStatus): number {
  return LISTED_RSVP_STATUSES.indexOf(status) === -1
    ? LISTED_RSVP_STATUSES.length
    : LISTED_RSVP_STATUSES.indexOf(status);
}
