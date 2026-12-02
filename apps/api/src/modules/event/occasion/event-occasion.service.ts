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
import { DataSource, type EntityManager } from 'typeorm';
import {
  EventOccasionViewSchema,
  GameDetailsSchema,
  gameCallOffDue,
  occasionInviteLimit,
  type EventOccasionView,
  type EventOccasionWrite,
} from '@jeiger/contracts';

import { EventAccess } from '../access/event-access.service.js';
import { EventRejectedError } from '../event-errors.js';
import { EventService } from '../lifecycle/event.service.js';
import { EventOccasionRow } from './event-occasion.entity.js';

@Injectable()
export class EventOccasionService {
  private readonly logger = new Logger(EventOccasionService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
    private readonly lifecycle: EventService,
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

  /**
   * TASK-251b (owner 2026-12-02, q1479): how many participants the host may
   * invite, from the party's most guests or the game's most players
   * (`occasionInviteLimit`). Read inside the participant add's transaction, so
   * the count and the limit are judged together. `null`: no such limit.
   */
  async inviteLimitFor(eventId: string, manager: EntityManager): Promise<number | null> {
    const [row] = (await manager.query(
      `SELECT occasion, details FROM event_occasions WHERE event_id = $1`,
      [eventId],
    )) as { occasion: string; details: unknown }[];
    if (row === undefined) return null;
    const parsed = EventOccasionViewSchema.safeParse({ occasion: row });
    return parsed.success && parsed.data.occasion !== null
      ? occasionInviteLimit(parsed.data.occasion)
      : null;
  }

  /**
   * TASK-251b: call off every published game inside its call-off window with
   * too few players in (`gameCallOffDue`: the host plus each Accepted
   * participant). The cancel is the organizer's own cancel
   * (`cancelOnOrganizersRule`), so attendees are told as for any cancellation.
   * One failing game is logged and the rest go on; a game refused (it started,
   * or moved past a cutoff) is left as it is. Answers the ids called off.
   */
  async callOffShortGames(now: Date, limit = 100): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT e.id, e.starts_at, o.details,
              (SELECT count(*) FROM event_participants p
                WHERE p.event_id = e.id AND p.status = 'Accepted')::int AS accepted
         FROM event_occasions o
         JOIN events e ON e.id = o.event_id
        WHERE o.occasion = 'game'
          AND o.details ? 'autoCancelHours'
          AND e.status = 'published'
          AND e.starts_at IS NOT NULL
          AND e.starts_at > $1
          AND e.starts_at - make_interval(hours => (o.details ->> 'autoCancelHours')::int) <= $1
        ORDER BY e.starts_at
        LIMIT $2`,
      [now, limit],
    )) as { id: string; starts_at: Date; details: unknown; accepted: number }[];

    const calledOff: string[] = [];
    for (const row of rows) {
      const details = GameDetailsSchema.safeParse(row.details);
      if (!details.success) continue;
      if (
        !gameCallOffDue({
          details: details.data,
          startsAt: new Date(row.starts_at),
          now,
          accepted: row.accepted,
        })
      ) {
        continue;
      }
      const hours = details.data.autoCancelHours ?? 0;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one game at a time; one failure must not stop the rest
        const cancelled = await this.lifecycle.cancelOnOrganizersRule(
          row.id,
          `Called off automatically: fewer than ${details.data.playersMin} players had said yes ` +
            `${hours} ${hours === 1 ? 'hour' : 'hours'} before the start.`,
        );
        if (cancelled !== undefined) calledOff.push(row.id);
      } catch (error) {
        this.logger.warn(`game ${row.id} not called off: ${String(error)}`);
      }
    }
    return calledOff;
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
