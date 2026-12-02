/**
 * A party's or a friendly game's details — TASK-251 (`HOME-3`, `EVT-23`;
 * PRD §12 q1479, owner 2026-12-01).
 *
 * Host a Party and Get a Friendly Game Going start an ordinary `meetup` event;
 * this stores what makes it a party or a game (capacity, plus-ones, dress
 * code; sport, players, skill, the golf set-up) beside it, as
 * `EventVenueSetupService` stores the venue's answers.
 *
 * Reading is for anybody who may see the event. Writing is the organizer's
 * (and an accepted co-host's), on a draft or a published event, like any other
 * edit of an event already made. A Meetup is the only kind that takes one.
 *
 * **A stored row that no longer parses is read as none** — the schema is the
 * contract, and a row written under an older one is shown as a plain Meetup
 * rather than failing the event page; the next write replaces it.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  EventOccasionViewSchema,
  type EventOccasionView,
  type EventOccasionWrite,
} from '@jeiger/contracts';

import { EventAccess } from '../access/event-access.service.js';
import { EventRejectedError } from '../event-errors.js';
import { EventOccasionRow } from './event-occasion.entity.js';

@Injectable()
export class EventOccasionService {
  private readonly logger = new Logger(EventOccasionService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
  ) {}

  /** For anybody who may see the event. */
  async read(viewerId: string | null, eventId: string): Promise<EventOccasionView> {
    await this.access.loadVisible(viewerId, eventId);
    return this.occasionOf(eventId);
  }

  async occasionOf(eventId: string): Promise<EventOccasionView> {
    const row = await this.dataSource
      .getRepository(EventOccasionRow)
      .findOne({ where: { eventId } });
    if (row === null) return { occasion: null };
    const parsed = EventOccasionViewSchema.safeParse({
      occasion: { occasion: row.occasion, details: row.details },
    });
    if (!parsed.success) {
      this.logger.warn(`event_occasions row for ${eventId} no longer parses; read as none`);
      return { occasion: null };
    }
    return parsed.data;
  }

  /** Set or replace the occasion. The caller parsed `input` with `EventOccasionWriteSchema`. */
  async write(
    userId: string,
    eventId: string,
    input: EventOccasionWrite,
  ): Promise<EventOccasionView> {
    const event = await this.access.loadEditable(userId, eventId);
    if (event.type !== 'meetup') {
      throw new EventRejectedError('invalid', 'Only a Meetup Event can be a party or a game.');
    }
    if (event.status !== 'draft' && event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event cannot be edited. Restore it first.`,
      );
    }
    await this.dataSource.query(
      `INSERT INTO event_occasions (event_id, occasion, details, updated_by)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (event_id) DO UPDATE
         SET occasion = EXCLUDED.occasion,
             details = EXCLUDED.details,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
      [eventId, input.occasion, JSON.stringify(input.details), userId],
    );
    return this.occasionOf(eventId);
  }
}
