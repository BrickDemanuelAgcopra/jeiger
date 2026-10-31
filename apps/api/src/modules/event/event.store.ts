/**
 * Every read and write of `events`, `event_themes`, `event_participants` and
 * `event_hosts` (`EVT-1`, `EVT-3`, `EVT-5`, `EVT-6`).
 *
 * The store/service split every module makes. Three things about this one:
 *
 * - **Every write takes an `EntityManager`**, because nothing in the aggregate is
 *   one row: a create writes the event, its themes and its hosts and stamps a
 *   draft; a participant add counts the list inside the transaction that
 *   inserts into it.
 * - **Child sets are replaced, not diffed**, for the reason `TopicService.assign`
 *   gives: the form edits a list, and two clients diffing at once produce an
 *   order neither chose.
 * - **The calendar reads are one query each**, joining the three ways a person
 *   relates to an event (organizer, host, participant) in SQL rather than in
 *   JavaScript, so a page is a page and not three pages merged and re-cut.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import type { EventFormat, EventState, EventStatus, EventType } from '@jeiger/contracts';

import {
  EventHostRow,
  EventParticipantRow,
  EventThemeRow,
} from './entities/event-children.entity.js';
import { EventRow } from './entities/event.entity.js';
import type { ProductEventCursor } from './product-events.cursor.js';

/** A participant as the service hands it to the store: contacts already sealed. */
export interface NewParticipant {
  readonly eventId: string;
  readonly userId: string | null;
  readonly name: string;
  readonly emailEncrypted: Buffer | null;
  readonly emailIndex: string | null;
  readonly phoneEncrypted: Buffer | null;
  readonly phoneIndex: string | null;
  readonly createdBy: string;
}

export interface NewHost {
  readonly userId: string | null;
  readonly name: string;
  readonly role: EventHostRow['role'];
}

/**
 * Which events §40's Events console is asking for (P55).
 *
 * Every field is a column of `events`. Nothing here is a permission or a
 * viewer: the route is `@AdminOnly()` and the store answers rows.
 */
export interface AdminEventFilter {
  readonly types?: readonly EventType[];
  readonly statuses?: readonly EventStatus[];
  readonly state?: EventState;
  readonly formats?: readonly EventFormat[];
  readonly isPaid?: boolean;
  /** `true` selects occurrences of a series; `false` selects events with none. */
  readonly recurring?: boolean;
  readonly groupId?: string;
  readonly organizerUserId?: string;
  /** Matched against the title. */
  readonly query?: string;
  readonly limit: number;
  readonly offset: number;
}

/** Which calendar, and for whom. */
export interface CalendarQuery {
  readonly userId: string;
  readonly now: Date;
  readonly limit: number;
  readonly offset: number;
  /**
   * Events this account attends by some record this module does not own —
   * P48's RSVPs, through `EventAttendanceRegistry`. Read by `attending` and
   * `past` only.
   */
  readonly attendedEventIds?: readonly string[];
}

@Injectable()
export class EventStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * ------------------------------------------------------------------- events
   */

  async findById(id: string, manager?: EntityManager): Promise<EventRow | undefined> {
    return (
      (await this.manager(manager).getRepository(EventRow).findOne({ where: { id } })) ?? undefined
    );
  }

  /** Batched, for the indexer. An unknown id is absent. */
  async findMany(ids: readonly string[], manager?: EntityManager): Promise<Map<string, EventRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.manager(manager)
      .getRepository(EventRow)
      .find({ where: { id: In([...ids]) } });
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * The event row under `FOR UPDATE` (P45). What serialises a negotiation move
   * against a participant add, a second response and the expiry job: every one
   * of them takes this lock before it reads the state it is about to change.
   */
  async findForUpdate(id: string, manager: EntityManager): Promise<EventRow | undefined> {
    return (
      (await manager
        .getRepository(EventRow)
        .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } })) ?? undefined
    );
  }

  async insert(
    row: Partial<EventRow> & { type: EventRow['type']; currency: string },
    manager: EntityManager,
  ): Promise<EventRow> {
    const repository = manager.getRepository(EventRow);
    return repository.save(repository.create(row));
  }

  async update(
    id: string,
    patch: Partial<EventRow>,
    manager?: EntityManager,
  ): Promise<EventRow | undefined> {
    const repository = this.manager(manager).getRepository(EventRow);
    await repository.update({ id }, patch);
    return (await repository.findOne({ where: { id } })) ?? undefined;
  }

  /** Hard delete. Cascades to themes, participants and hosts. Drafts only — the service checks. */
  async delete(id: string, manager?: EntityManager): Promise<void> {
    await this.manager(manager).getRepository(EventRow).delete({ id });
  }

  /**
   * §40's Events console (P55).
   *
   * One query builder for the six screens feature map §40 lists, because they
   * are six *filters* of one list and not six lists: *Meetup Events* is
   * `type=meetup`, *Community/Elite* is two types, *Online/Hybrid/Recurring* is
   * two formats or `recurring`, and *All* is no filter at all. Six repositories
   * would be six places for "and not the ones somebody erased" to be forgotten.
   *
   * Newest first, which is the order an operator looking for something that
   * just happened wants; every other read in this store is chronological
   * because it is somebody's calendar.
   */
  async adminList(
    filter: AdminEventFilter,
    manager?: EntityManager,
  ): Promise<{ items: EventRow[]; total: number }> {
    const builder = this.manager(manager)
      .getRepository(EventRow)
      .createQueryBuilder('e')
      .orderBy('e.created_at', 'DESC')
      .addOrderBy('e.id', 'DESC')
      .skip(filter.offset)
      .take(filter.limit);

    if (filter.types !== undefined && filter.types.length > 0) {
      builder.andWhere('e.type IN (:...types)', { types: [...filter.types] });
    }
    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      builder.andWhere('e.status IN (:...statuses)', { statuses: [...filter.statuses] });
    }
    if (filter.state !== undefined) {
      builder.andWhere('e.state = :state', { state: filter.state });
    }
    if (filter.formats !== undefined && filter.formats.length > 0) {
      builder.andWhere('e.format IN (:...formats)', { formats: [...filter.formats] });
    }
    if (filter.isPaid !== undefined) {
      builder.andWhere('e.is_paid = :isPaid', { isPaid: filter.isPaid });
    }
    if (filter.recurring !== undefined) {
      // An occurrence *is* a row with a series (ADR-057); there is no separate
      // kind to filter on, which is why this is a null test and not a type.
      builder.andWhere(filter.recurring ? 'e.series_id IS NOT NULL' : 'e.series_id IS NULL');
    }
    if (filter.groupId !== undefined) {
      builder.andWhere('e.group_id = :groupId', { groupId: filter.groupId });
    }
    if (filter.organizerUserId !== undefined) {
      builder.andWhere('e.organizer_user_id = :organizerUserId', {
        organizerUserId: filter.organizerUserId,
      });
    }
    if (filter.query !== undefined && filter.query.trim().length > 0) {
      builder.andWhere('e.title ILIKE :q', { q: `%${filter.query.trim()}%` });
    }

    const [items, total] = await builder.getManyAndCount();
    return { items, total };
  }

  /**
   * A page of negotiations, with each event's participant statuses counted in
   * one grouped query (P55, `EVENT_NEGOTIATION.listNegotiations`).
   *
   * Two queries for a page rather than one per row: the console shows four
   * counts per event, and a snapshot per row would be twenty-five extra reads
   * for a table nobody is deciding from.
   */
  async negotiationPage(
    filter: {
      readonly states?: readonly EventState[];
      readonly types?: readonly EventType[];
      readonly organizerUserId?: string;
      readonly limit: number;
      readonly offset: number;
    },
    manager?: EntityManager,
  ): Promise<{ items: EventRow[]; counts: Map<string, Map<string, number>>; total: number }> {
    const entityManager = this.manager(manager);
    const builder = entityManager
      .getRepository(EventRow)
      .createQueryBuilder('e')
      .orderBy('e.updated_at', 'DESC')
      .addOrderBy('e.id', 'DESC')
      .skip(filter.offset)
      .take(filter.limit);

    if (filter.states !== undefined && filter.states.length > 0) {
      builder.andWhere('e.state IN (:...states)', { states: [...filter.states] });
    }
    if (filter.types !== undefined && filter.types.length > 0) {
      builder.andWhere('e.type IN (:...types)', { types: [...filter.types] });
    }
    if (filter.organizerUserId !== undefined) {
      builder.andWhere('e.organizer_user_id = :organizerUserId', {
        organizerUserId: filter.organizerUserId,
      });
    }

    const [items, total] = await builder.getManyAndCount();
    if (items.length === 0) return { items, counts: new Map(), total };

    const rows = await entityManager
      .getRepository(EventParticipantRow)
      .createQueryBuilder('p')
      .select('p.event_id', 'eventId')
      .addSelect('p.status', 'status')
      .addSelect('count(*)::int', 'count')
      .where('p.event_id IN (:...ids)', { ids: items.map((row) => row.id) })
      .groupBy('p.event_id')
      .addGroupBy('p.status')
      .getRawMany<{ eventId: string; status: string; count: number }>();

    const counts = new Map<string, Map<string, number>>();
    for (const row of rows) {
      const perEvent = counts.get(row.eventId) ?? new Map<string, number>();
      perEvent.set(row.status, row.count);
      counts.set(row.eventId, perEvent);
    }
    return { items, counts, total };
  }

  /** The indexer's keyset walk. */
  /**
   * The most recent events this account took part in — `SRCH-4`'s affinity
   * signal (P83c).
   *
   * Deliberately **not** `attending`: that one is the calendar, and it pages,
   * joins hosts and organizers, and excludes anything already over. What a
   * ranking term wants is the opposite on both counts — a *past* pottery
   * evening says at least as much about somebody as a future one — and it wants
   * a bounded list rather than a page, because the caller is on the search
   * path and will cap and hash whatever it gets.
   *
   * `Rejected` is excluded for the reason `past` excludes it: declining an
   * invitation is not an interest. Newest first, so the cap keeps the recent
   * half of a long history rather than an arbitrary half.
   */
  async participatedEventIds(
    userId: string,
    limit: number,
    manager?: EntityManager,
  ): Promise<string[]> {
    const rows = await this.manager(manager).query<{ event_id: string }[]>(
      `SELECT p.event_id
         FROM event_participants p
        WHERE p.user_id = $1 AND p.status <> 'Rejected'
        ORDER BY p.created_at DESC
        LIMIT $2`,
      [userId, limit],
    );
    return rows.map((row) => row.event_id);
  }

  /**
   * P91 · `INT-1`: a keyset page of events the public Events API may consider —
   * the given statuses, never an unindexed kind. Group visibility is **not**
   * decided here: it is `EventAccess.canView`'s, which reads the group's port,
   * and the caller asks it of every row this returns.
   */
  async publicPage(
    query: {
      readonly after: string | null;
      readonly limit: number;
      readonly statuses: readonly EventStatus[];
      readonly excludedTypes: readonly EventType[];
      readonly categoryId?: string | undefined;
      readonly locationId?: string | undefined;
    },
    manager?: EntityManager,
  ): Promise<EventRow[]> {
    const builder = this.manager(manager)
      .getRepository(EventRow)
      .createQueryBuilder('e')
      .where('e.status IN (:...statuses)', { statuses: [...query.statuses] })
      .orderBy('e.id', 'ASC')
      .take(query.limit);
    if (query.excludedTypes.length > 0) {
      builder.andWhere('e.type NOT IN (:...excluded)', { excluded: [...query.excludedTypes] });
    }
    if (query.after !== null) builder.andWhere('e.id > :after', { after: query.after });
    if (query.categoryId !== undefined) {
      builder.andWhere('e.category_id = :categoryId', { categoryId: query.categoryId });
    }
    if (query.locationId !== undefined) {
      builder.andWhere('e.location_id = :locationId', { locationId: query.locationId });
    }
    return builder.getMany();
  }

  /**
   * TASK-132b · the published events themed on a product, upcoming first (the
   * soonest start first), then past (the most recent first), one row more than
   * the page is wanted for (q1293, the owner's ruling). "Past" is a start
   * before `now`, the request's clock. The keyset is (bucket, start, id): the
   * start ascends in the upcoming bucket and descends in the past one, and the
   * id breaks ties in both. The start is compared at the millisecond, which a
   * `Date` holds exactly, so a cursor read back from a page always lands.
   * Like `publicPage`, who may see each row is not decided here — the caller
   * asks `EventAccess.canView` of every row this returns.
   */
  async forProduct(
    query: {
      readonly productId: string;
      readonly after: ProductEventCursor | null;
      readonly limit: number;
      readonly now: Date;
      readonly excludedTypes: readonly EventType[];
    },
    manager?: EntityManager,
  ): Promise<EventRow[]> {
    const start = `date_trunc('milliseconds', e.starts_at)`;
    const builder = this.manager(manager)
      .getRepository(EventRow)
      .createQueryBuilder('e')
      .innerJoin(EventThemeRow, 't', 't.event_id = e.id AND t.product_id = :productId', {
        productId: query.productId,
      })
      .where('e.status = :status', { status: 'published' satisfies EventStatus })
      .setParameter('now', query.now)
      .orderBy(`CASE WHEN ${start} >= :now THEN 0 ELSE 1 END`, 'ASC')
      .addOrderBy(`CASE WHEN ${start} >= :now THEN ${start} END`, 'ASC')
      .addOrderBy(`CASE WHEN ${start} < :now THEN ${start} END`, 'DESC')
      .addOrderBy('e.id', 'ASC')
      // `limit`, not `take`: the join is one theme row per event (its key), so
      // there is no fan-out for `take`'s distinct sub-query to undo.
      .limit(query.limit);
    if (query.excludedTypes.length > 0) {
      builder.andWhere('e.type NOT IN (:...excluded)', { excluded: [...query.excludedTypes] });
    }
    if (query.after !== null) {
      const after = { afterStart: query.after.startsAt, afterId: query.after.id };
      builder.andWhere(
        query.after.bucket === 'upcoming'
          ? `((${start} >= :now AND (${start} > :afterStart OR (${start} = :afterStart AND e.id > :afterId)))
              OR ${start} < :now)`
          : `(${start} < :now AND (${start} < :afterStart OR (${start} = :afterStart AND e.id > :afterId)))`,
        after,
      );
    }
    return builder.getMany();
  }

  async scanIds(after: string | null, limit: number, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager)
      .getRepository(EventRow)
      .createQueryBuilder('e')
      .select('e.id', 'id')
      .where(after === null ? '1 = 1' : 'e.id > :after', { after })
      .orderBy('e.id', 'ASC')
      .limit(limit)
      .getRawMany<{ id: string }>();
    return rows.map((row) => row.id);
  }

  /*
   * ------------------------------------------------------------------- themes
   */

  async themesFor(eventId: string, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager)
      .getRepository(EventThemeRow)
      .find({ where: { eventId }, order: { position: 'ASC' } });
    return rows.map((row) => row.productId);
  }

  async themesForMany(
    eventIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, string[]>> {
    if (eventIds.length === 0) return new Map();
    const rows = await this.manager(manager)
      .getRepository(EventThemeRow)
      .find({ where: { eventId: In([...eventIds]) }, order: { position: 'ASC' } });
    const result = new Map<string, string[]>();
    for (const row of rows) {
      const bucket = result.get(row.eventId);
      if (bucket === undefined) result.set(row.eventId, [row.productId]);
      else bucket.push(row.productId);
    }
    return result;
  }

  async replaceThemes(
    eventId: string,
    productIds: readonly string[],
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(EventThemeRow);
    await repository.delete({ eventId });
    if (productIds.length === 0) return;
    await repository.insert(
      productIds.map((productId, position) => ({ eventId, productId, position })),
    );
  }

  /*
   * -------------------------------------------------------------------- hosts
   */

  async hostsFor(eventId: string, manager?: EntityManager): Promise<EventHostRow[]> {
    return this.manager(manager)
      .getRepository(EventHostRow)
      .find({ where: { eventId }, order: { position: 'ASC' } });
  }

  async replaceHosts(
    eventId: string,
    hosts: readonly NewHost[],
    manager: EntityManager,
  ): Promise<EventHostRow[]> {
    const repository = manager.getRepository(EventHostRow);
    await repository.delete({ eventId });
    if (hosts.length === 0) return [];
    await repository.insert(
      hosts.map((host, position) => ({
        eventId,
        userId: host.userId,
        name: host.name,
        role: host.role,
        position,
      })),
    );
    return repository.find({ where: { eventId }, order: { position: 'ASC' } });
  }

  /** Whether this account hosts this event — the calendar's and the media owner's question. */
  async isHost(eventId: string, userId: string, manager?: EntityManager): Promise<boolean> {
    const count = await this.manager(manager)
      .getRepository(EventHostRow)
      .count({ where: { eventId, userId, role: 'host' } });
    return count > 0;
  }

  /*
   * ------------------------------------------------------------- participants
   */

  /**
   * TASK-170 · `EVT-11`: this organizer's other events, newest first — what the
   * invitee picker hands a source keyed on events (RSVPs) so it never asks who
   * organised what.
   */
  async organizedEventIds(
    organizerUserId: string,
    exceptEventId: string,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.manager().query<{ id: string }[]>(
      `SELECT id FROM events
        WHERE organizer_user_id = $1 AND id <> $2
        ORDER BY created_at DESC
        LIMIT $3`,
      [organizerUserId, exceptEventId, limit],
    );
    return rows.map((row) => row.id);
  }

  /**
   * TASK-170 · `EVT-11`: the accounts that were participants of this organizer's
   * other events, most recently added first — the picker's "past guests" from
   * this module's own rows. A participant typed in by name and address has no
   * account and is never here.
   */
  async pastParticipantUserIds(
    organizerUserId: string,
    exceptEventId: string,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.manager().query<{ user_id: string }[]>(
      `SELECT p.user_id
         FROM event_participants p
         JOIN events e ON e.id = p.event_id
        WHERE e.organizer_user_id = $1
          AND e.id <> $2
          AND p.user_id IS NOT NULL
          AND p.user_id <> $1
        GROUP BY p.user_id
        ORDER BY max(p.created_at) DESC
        LIMIT $3`,
      [organizerUserId, exceptEventId, limit],
    );
    return rows.map((row) => row.user_id);
  }

  async participantsFor(eventId: string, manager?: EntityManager): Promise<EventParticipantRow[]> {
    return this.manager(manager)
      .getRepository(EventParticipantRow)
      .find({ where: { eventId }, order: { createdAt: 'ASC' } });
  }

  /**
   * How many participants an event has, **locking the event row** while counting.
   *
   * `FOR UPDATE` on the parent is what makes `event.max_participants` a ceiling
   * rather than a suggestion: two concurrent adds each count forty-nine, each
   * insert one, and the event ends at fifty-one. Locking the event serialises
   * the adds for one event without locking anybody else's.
   */
  async countParticipantsForUpdate(eventId: string, manager: EntityManager): Promise<number> {
    await manager.query(`SELECT id FROM events WHERE id = $1 FOR UPDATE`, [eventId]);
    const rows = await manager.query<{ count: number }[]>(
      `SELECT count(*)::int AS count FROM event_participants WHERE event_id = $1`,
      [eventId],
    );
    return rows[0]?.count ?? 0;
  }

  async insertParticipant(
    participant: NewParticipant,
    manager: EntityManager,
  ): Promise<EventParticipantRow> {
    const repository = manager.getRepository(EventParticipantRow);
    return repository.save(repository.create(participant));
  }

  async findParticipant(
    id: string,
    manager?: EntityManager,
  ): Promise<EventParticipantRow | undefined> {
    return (
      (await this.manager(manager).getRepository(EventParticipantRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /**
   * P46: the participant an invitation token hash was issued to, **on this
   * event**. Scoped to the event so a real token presented under another
   * event's id finds nothing, exactly as a forged one does.
   */
  async findParticipantByTokenHash(
    eventId: string,
    tokenHash: string,
    manager?: EntityManager,
  ): Promise<EventParticipantRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(EventParticipantRow)
        .findOne({ where: { eventId, inviteTokenHash: tokenHash } })) ?? undefined
    );
  }

  /** P46: this account's participant row on this event, for the in-app form. */
  async findParticipantByUser(
    eventId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<EventParticipantRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(EventParticipantRow)
        .findOne({ where: { eventId, userId } })) ?? undefined
    );
  }

  /** P45: a negotiation move on one participant. Scoped to the event, so a stray id changes nothing. */
  async updateParticipant(
    eventId: string,
    participantId: string,
    patch: Pick<
      Partial<EventParticipantRow>,
      'status' | 'sharePct' | 'respondedAt' | 'inviteTokenHash' | 'inviteTokenUsedAt'
    >,
    manager: EntityManager,
  ): Promise<void> {
    await manager.getRepository(EventParticipantRow).update({ id: participantId, eventId }, patch);
  }

  async removeParticipant(
    eventId: string,
    participantId: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.manager(manager)
      .getRepository(EventParticipantRow)
      .delete({ id: participantId, eventId });
    return (result.affected ?? 0) > 0;
  }

  /*
   * ----------------------------------------------------------------- calendar
   */

  /**
   * Events this account organizes or hosts, upcoming or ongoing, soonest first.
   *
   * Drafts included, because a person's own draft is on their own calendar;
   * archived ones are not, because archiving is how an organizer tidies it.
   */
  async hosting(
    query: CalendarQuery,
    manager?: EntityManager,
  ): Promise<{ items: EventRow[]; total: number }> {
    return this.page(
      manager,
      `(e.organizer_user_id = $1 OR EXISTS (
          SELECT 1 FROM event_hosts h WHERE h.event_id = e.id AND h.user_id = $1 AND h.role = 'host'))
        AND e.status IN ('draft', 'published')
        AND (e.starts_at IS NULL OR e.starts_at + make_interval(mins => COALESCE(e.duration_min, 0)) >= $2)`,
      'e.starts_at ASC NULLS LAST, e.id ASC',
      query,
    );
  }

  /**
   * Published events this account is a participant of, not yet ended.
   *
   * `Invited` counts as attending, because the organizer has put them on the
   * list; `Rejected` does not. P48: an event in `attendedEventIds` (a Yes or
   * Maybe RSVP) is attending too.
   */
  async attending(
    query: CalendarQuery,
    manager?: EntityManager,
  ): Promise<{ items: EventRow[]; total: number }> {
    return this.page(
      manager,
      `(EXISTS (SELECT 1 FROM event_participants p
                WHERE p.event_id = e.id AND p.user_id = $1 AND p.status IN ('Invited', 'Accepted', 'CounterProposed'))
         OR e.id = ANY($5::uuid[]))
        AND e.status = 'published'
        AND e.starts_at + make_interval(mins => e.duration_min) >= $2`,
      'e.starts_at ASC, e.id ASC',
      query,
    );
  }

  /** Events this account organized, hosted or took part in, ended, most recent first. */
  async past(
    query: CalendarQuery,
    manager?: EntityManager,
  ): Promise<{ items: EventRow[]; total: number }> {
    return this.page(
      manager,
      `(e.organizer_user_id = $1
         OR EXISTS (SELECT 1 FROM event_hosts h WHERE h.event_id = e.id AND h.user_id = $1)
         OR EXISTS (SELECT 1 FROM event_participants p WHERE p.event_id = e.id AND p.user_id = $1
                      AND p.status <> 'Rejected')
         OR e.id = ANY($5::uuid[]))
        AND e.status IN ('published', 'archived')
        AND e.starts_at IS NOT NULL
        AND e.starts_at + make_interval(mins => COALESCE(e.duration_min, 0)) < $2`,
      'e.starts_at DESC, e.id DESC',
      query,
    );
  }

  /**
   * P49 · `EVT-9`. Events this account saved, not yet ended, soonest first.
   *
   * Cancelled ones stay on the list until they would have ended, so a saver sees
   * the cancellation where they left the event rather than finding it gone.
   */
  async saved(
    query: CalendarQuery,
    manager?: EntityManager,
  ): Promise<{ items: EventRow[]; total: number }> {
    return this.page(
      manager,
      `EXISTS (SELECT 1 FROM saved_events s WHERE s.event_id = e.id AND s.user_id = $1)
        AND e.status IN ('published', 'cancelled')
        AND e.starts_at + make_interval(mins => e.duration_min) >= $2`,
      'e.starts_at ASC, e.id ASC',
      query,
    );
  }

  /**
   * P49 · `EVT-9`. The events a personal calendar feed or a Google Calendar
   * sync carries: everything this account organizes, hosts, takes part in (not
   * rejected) or attends by RSVP, published or cancelled, starting at or after
   * `from`, soonest first, at most `limit`. Drafts never leave JEIGER.
   */
  async calendarEvents(
    query: {
      readonly userId: string;
      readonly from: Date;
      readonly until?: Date;
      readonly attendedEventIds: readonly string[];
      readonly limit: number;
    },
    manager?: EntityManager,
  ): Promise<EventRow[]> {
    const ids = await this.manager(manager).query<{ id: string }[]>(
      `SELECT e.id
         FROM events e
        WHERE (e.organizer_user_id = $1
               OR EXISTS (SELECT 1 FROM event_hosts h WHERE h.event_id = e.id AND h.user_id = $1)
               OR EXISTS (SELECT 1 FROM event_participants p WHERE p.event_id = e.id AND p.user_id = $1
                            AND p.status <> 'Rejected')
               OR e.id = ANY($2::uuid[]))
          AND e.status IN ('published', 'cancelled')
          AND e.starts_at IS NOT NULL AND e.duration_min IS NOT NULL
          AND e.starts_at >= $3
          AND ($4::timestamptz IS NULL OR e.starts_at <= $4)
        ORDER BY e.starts_at ASC, e.id ASC
        LIMIT $5`,
      [query.userId, [...query.attendedEventIds], query.from, query.until ?? null, query.limit],
    );
    const rows = await this.findMany(
      ids.map((row) => row.id),
      manager,
    );
    return ids.flatMap((row) => {
      const found = rows.get(row.id);
      return found === undefined ? [] : [found];
    });
  }

  private async page(
    manager: EntityManager | undefined,
    where: string,
    orderBy: string,
    query: CalendarQuery,
  ): Promise<{ items: EventRow[]; total: number }> {
    const entityManager = this.manager(manager);
    const ids = await entityManager.query<{ id: string; total: number }[]>(
      `SELECT e.id, count(*) OVER ()::int AS total
         FROM events e
        WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT $3 OFFSET $4`,
      // `$5` only where the clause names it: PostgreSQL cannot type a parameter nothing uses.
      where.includes('$5')
        ? [query.userId, query.now, query.limit, query.offset, [...(query.attendedEventIds ?? [])]]
        : [query.userId, query.now, query.limit, query.offset],
    );
    if (ids.length === 0) return { items: [], total: 0 };

    const rows = await this.findMany(
      ids.map((row) => row.id),
      entityManager,
    );
    return {
      // The `IN` does not preserve the SQL order; the id list does.
      items: ids.flatMap((row) => {
        const found = rows.get(row.id);
        return found === undefined ? [] : [found];
      }),
      total: ids[0]?.total ?? 0,
    };
  }

  /**
   * P51 · `GRP-1`. One group's events for its page: `upcoming` (not yet ended,
   * soonest first — cancellations kept, so a member sees one where they looked)
   * or `past` (ended, most recent first).
   *
   * Never drafts, and never `excludedTypes`: the caller passes
   * `UNINDEXED_EVENT_TYPES`, because a Date Event or an Elite-only event is
   * visible to its participants only and a group page is not a participant list.
   * Whether this viewer may see the group's events at all is
   * `GroupEventsController`'s decision; this answers what is on the page.
   */
  async forGroup(
    query: {
      readonly groupId: string;
      readonly window: 'upcoming' | 'past';
      readonly now: Date;
      readonly excludedTypes: readonly string[];
      readonly limit: number;
      readonly offset: number;
    },
    manager?: EntityManager,
  ): Promise<{ items: EventRow[]; total: number }> {
    const entityManager = this.manager(manager);
    const ids = await entityManager.query<{ id: string; total: number }[]>(
      query.window === 'upcoming' ? GROUP_UPCOMING_SQL : GROUP_PAST_SQL,
      [query.groupId, [...query.excludedTypes], query.now, query.limit, query.offset],
    );
    if (ids.length === 0) return { items: [], total: 0 };

    const rows = await this.findMany(
      ids.map((row) => row.id),
      entityManager,
    );
    return {
      items: ids.flatMap((row) => {
        const found = rows.get(row.id);
        return found === undefined ? [] : [found];
      }),
      total: ids[0]?.total ?? 0,
    };
  }

  /*
   * ------------------------------------------------------------------ erasure
   */

  async organizedBy(userId: string, manager?: EntityManager): Promise<EventRow[]> {
    return this.manager(manager)
      .getRepository(EventRow)
      .find({ where: { organizerUserId: userId }, order: { createdAt: 'ASC' } });
  }

  async participationsOf(userId: string, manager?: EntityManager): Promise<EventParticipantRow[]> {
    return this.manager(manager)
      .getRepository(EventParticipantRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  async deleteParticipationsFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(EventParticipantRow).delete({ userId });
    return result.affected ?? 0;
  }

  async deleteHostingsFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(EventHostRow).delete({ userId });
    return result.affected ?? 0;
  }
}

/** `forGroup`'s two pages. Constant text; every value is a parameter. */
const GROUP_UPCOMING_SQL = `SELECT e.id, count(*) OVER ()::int AS total
     FROM events e
    WHERE (e.group_id = $1 OR e.network_group_ids @> ARRAY[$1::uuid])
      AND e.type <> ALL($2::text[])
      AND e.status IN ('published', 'cancelled')
      AND e.starts_at IS NOT NULL
      AND e.starts_at + make_interval(mins => COALESCE(e.duration_min, 0)) >= $3
    ORDER BY e.starts_at ASC, e.id ASC
    LIMIT $4 OFFSET $5`;

const GROUP_PAST_SQL = `SELECT e.id, count(*) OVER ()::int AS total
     FROM events e
    WHERE (e.group_id = $1 OR e.network_group_ids @> ARRAY[$1::uuid])
      AND e.type <> ALL($2::text[])
      AND e.status IN ('published', 'archived')
      AND e.starts_at IS NOT NULL
      AND e.starts_at + make_interval(mins => COALESCE(e.duration_min, 0)) < $3
    ORDER BY e.starts_at DESC, e.id DESC
    LIMIT $4 OFFSET $5`;
