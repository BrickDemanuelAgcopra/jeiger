/**
 * Every statement that touches `event_guests` (TASK-173 · `RSVP-6`–`RSVP-9`).
 *
 * The rsvp module's arrangement: the repository where the ORM has an
 * expression for it, every value a bind parameter, an optional
 * `EntityManager` so a write joins the transaction that holds
 * `RsvpStore.lockEvent` — the same advisory lock every headcount-changing
 * RSVP write takes, so two answers on one Meetup never interleave.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { MeetupGuestStatus } from '@jeiger/contracts';
import { DataSource, type EntityManager, In, IsNull, LessThan, Not } from 'typeorm';

import { MeetupGuestRow } from './meetup-guest.entity.js';

/** TASK-223: the check-in columns start empty; only a QR or a host writes them. */
type CheckInColumns =
  'qrTokenHash' | 'qrIssuedAt' | 'checkedInAt' | 'checkedInBy' | 'checkInMethod';

export type NewMeetupGuest = Omit<MeetupGuestRow, 'id' | 'createdAt' | CheckInColumns>;
export type MeetupGuestPatch = Partial<Omit<MeetupGuestRow, 'id' | 'createdAt'>>;

@Injectable()
export class MeetupGuestStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async guestsOf(eventId: string, manager?: EntityManager): Promise<MeetupGuestRow[]> {
    return this.manager(manager)
      .getRepository(MeetupGuestRow)
      .find({ where: { eventId }, order: { firstRsvpAt: 'ASC', id: 'ASC' } });
  }

  async byId(
    eventId: string,
    id: string,
    manager?: EntityManager,
  ): Promise<MeetupGuestRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(MeetupGuestRow)
        .findOne({ where: { eventId, id } })) ?? undefined
    );
  }

  async byUser(
    eventId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<MeetupGuestRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(MeetupGuestRow)
        .findOne({ where: { eventId, userId } })) ?? undefined
    );
  }

  async byEmail(
    eventId: string,
    emailIndex: string,
    manager?: EntityManager,
  ): Promise<MeetupGuestRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(MeetupGuestRow)
        .findOne({ where: { eventId, emailIndex } })) ?? undefined
    );
  }

  /** TASK-223: the guest whose current attendee QR hashes to this, on this event only. */
  async byQrHash(
    eventId: string,
    qrTokenHash: string,
    manager?: EntityManager,
  ): Promise<MeetupGuestRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(MeetupGuestRow)
        .findOne({ where: { eventId, qrTokenHash } })) ?? undefined
    );
  }

  /** TASK-223: one guest, row-locked for the transaction that checks them in or out. */
  async lockById(
    eventId: string,
    id: string,
    manager: EntityManager,
  ): Promise<MeetupGuestRow | undefined> {
    return (
      (await manager.getRepository(MeetupGuestRow).findOne({
        where: { eventId, id },
        lock: { mode: 'pessimistic_write' },
      })) ?? undefined
    );
  }

  /** A live guest pass: the hash matches, and it has not expired. */
  async byPass(eventId: string, passHash: string, now: Date): Promise<MeetupGuestRow | undefined> {
    const row = await this.dataSource
      .getRepository(MeetupGuestRow)
      .findOne({ where: { eventId, passHash } });
    if (row === null || row.passExpiresAt === null || row.passExpiresAt <= now) return undefined;
    return row;
  }

  async insert(row: NewMeetupGuest, manager: EntityManager): Promise<MeetupGuestRow> {
    const repository = manager.getRepository(MeetupGuestRow);
    return repository.save(repository.create(row));
  }

  async update(id: string, patch: MeetupGuestPatch, manager: EntityManager): Promise<void> {
    await manager.getRepository(MeetupGuestRow).update({ id }, patch);
  }

  async setStatuses(
    changes: readonly { readonly id: string; readonly status: MeetupGuestStatus }[],
    manager: EntityManager,
  ): Promise<void> {
    for (const change of changes) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
      await manager
        .getRepository(MeetupGuestRow)
        .update({ id: change.id }, { status: change.status });
    }
  }

  /** Export: an account's own guest rows. */
  async ofUser(userId: string): Promise<MeetupGuestRow[]> {
    return this.dataSource
      .getRepository(MeetupGuestRow)
      .find({ where: { userId }, order: { firstRsvpAt: 'ASC' } });
  }

  /** Erasure: an account's own guest rows. */
  async deleteForUser(userId: string, manager?: EntityManager): Promise<number> {
    const result = await this.manager(manager).getRepository(MeetupGuestRow).delete({ userId });
    return result.affected ?? 0;
  }

  /** The events that still hold guests without an account — the retention job's candidates. */
  async eventsWithVisitors(limit: number): Promise<string[]> {
    const rows = await this.dataSource
      .getRepository(MeetupGuestRow)
      .createQueryBuilder('g')
      .select('DISTINCT g.event_id', 'eventId')
      .where('g.user_id IS NULL')
      .limit(limit)
      .getRawMany<{ eventId: string }>();
    return rows.map((row) => row.eventId);
  }

  /** The retention job: one event's guests without an account, gone. */
  async deleteVisitorsOf(eventId: string): Promise<number> {
    const result = await this.dataSource
      .getRepository(MeetupGuestRow)
      .delete({ eventId, userId: IsNull() });
    return result.affected ?? 0;
  }

  /** Expired passes stop matching on their own; this clears the hash too. */
  async clearExpiredPasses(now: Date): Promise<number> {
    const result = await this.dataSource
      .getRepository(MeetupGuestRow)
      .update(
        { passHash: Not(IsNull()), passExpiresAt: LessThan(now) },
        { passHash: null, passExpiresAt: null },
      );
    return result.affected ?? 0;
  }

  async countByStatus(eventId: string, statuses: readonly MeetupGuestStatus[]): Promise<number> {
    return this.dataSource
      .getRepository(MeetupGuestRow)
      .count({ where: { eventId, status: In([...statuses]) } });
  }
}
