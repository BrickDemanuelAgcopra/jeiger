/**
 * Saving an event (`EVT-9`; feature map §11 "Save event, personal calendar
 * (attending/hosting/saved/past)").
 *
 * A bookmark, and nothing more: saving is not an RSVP, takes no place, reveals no
 * meeting link and is not audited. **Only an event somebody may see can be
 * saved** (a 404 otherwise, as everywhere in this module), and **only a
 * published one** — a draft is not somebody else's to keep, and a cancelled or
 * archived event has nothing left to go to. Saving twice is one save; removing a
 * save that is not there is not an error.
 *
 * The calendar's *saved* list (`EventCalendarService`) reads what is stored here,
 * and a saver who is not attending hears about a change or a cancellation through
 * `events.saved_event_updated` (`SavedEventChangeListener`, q277).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, MoreThan, type EntityManager } from 'typeorm';

import { EventAccess } from '../access/event-access.service.js';
import { SavedEventRow } from '../entities/event-calendar.entity.js';
import { EventRejectedError } from '../event-errors.js';

@Injectable()
export class SavedEvents {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
  ) {}

  private repository(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(SavedEventRow);
  }

  async save(userId: string, eventId: string): Promise<{ saved: true; savedAt: Date }> {
    const event = await this.access.loadVisible(userId, eventId);
    if (event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event cannot be saved.`,
      );
    }
    await this.repository()
      .createQueryBuilder()
      .insert()
      .into(SavedEventRow)
      .values({ userId, eventId })
      .orIgnore()
      .execute();
    const row = await this.repository().findOne({ where: { userId, eventId } });
    return { saved: true, savedAt: row?.createdAt ?? new Date() };
  }

  /** Always succeeds; a save that is not there is already removed. */
  async unsave(userId: string, eventId: string): Promise<void> {
    await this.repository().delete({ userId, eventId });
  }

  async isSaved(userId: string, eventId: string): Promise<boolean> {
    return (await this.repository().count({ where: { userId, eventId } })) > 0;
  }

  /** Of these events, the ones this person saved. */
  async savedAmong(userId: string, eventIds: readonly string[]): Promise<Set<string>> {
    if (eventIds.length === 0) return new Set();
    const rows = await this.repository().find({ where: { userId, eventId: In([...eventIds]) } });
    return new Set(rows.map((row) => row.eventId));
  }

  /** A keyset page of the people who saved an event, for the change notice. */
  async saverIds(eventId: string, afterUserId: string | null, limit: number): Promise<string[]> {
    const rows = await this.repository().find({
      select: { userId: true },
      where: { eventId, ...(afterUserId === null ? {} : { userId: MoreThan(afterUserId) }) },
      order: { userId: 'ASC' },
      take: limit,
    });
    return rows.map((row) => row.userId);
  }

  /** Data rights: every event this person saved, and removing them. */
  async savedBy(userId: string): Promise<SavedEventRow[]> {
    return this.repository().find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  async deleteFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await this.repository(manager).delete({ userId });
    return result.affected ?? 0;
  }
}
