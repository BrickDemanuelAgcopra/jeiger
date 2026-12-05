/**
 * A friendly game's scores — TASK-262 (`EVT-24`, PRD §12 q1486).
 *
 * Who may enter or confirm a result: the game's editors, its participants and
 * the guests on its list — the people playing — once the game has started.
 * Somebody other than who entered a result confirms it, once; a correction is
 * a new result. Only a Meetup that is a game takes results.
 *
 * A confirmed result of a competitive game is handed to the ratings through
 * `GameResultRatingsRegistry` (TASK-262b); a friendly game's never is.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  GameResultSchema,
  mayConfirmResult,
  type GameResult,
  type GameResultList,
  type GameResultWrite,
} from '@jeiger/contracts';

import { EventAccess } from '../access/event-access.service.js';
import { EventGuestListRegistry } from '../access/event-guest-list.registry.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';
import { EventOccasionService } from '../occasion/event-occasion.service.js';
import { GameResultRatingsRegistry } from './game-result-ratings.port.js';

interface ResultRow {
  id: string;
  round: number;
  sides: unknown;
  score: unknown;
  entered_by: string;
  confirmed_by: string | null;
  confirmed_at: Date | null;
  created_at: Date;
}

@Injectable()
export class EventGameResultsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
    private readonly store: EventStore,
    private readonly occasions: EventOccasionService,
    private readonly guestList: EventGuestListRegistry,
    private readonly ratings: GameResultRatingsRegistry,
  ) {}

  async list(viewerId: string, eventId: string, now = new Date()): Promise<GameResultList> {
    const event = await this.access.loadVisible(viewerId, eventId);
    await this.gameOf(event);
    const rows: ResultRow[] = await this.dataSource.query(
      `SELECT id, round, sides, score, entered_by, confirmed_by, confirmed_at, created_at
         FROM event_game_results WHERE event_id = $1 ORDER BY round, created_at`,
      [eventId],
    );
    const playing = await this.isPlaying(viewerId, event);
    const items = rows.flatMap((row) => {
      const parsed = GameResultSchema.safeParse(toView(row));
      if (!parsed.success) return [];
      return [{ ...parsed.data, mayConfirm: playing && mayConfirmResult(parsed.data, viewerId) }];
    });
    const mayEnter = started(event, now) && playing;
    const players = mayEnter ? await this.playersOf(event) : [];
    return { items, mayEnter, players };
  }

  async enter(
    userId: string,
    eventId: string,
    write: GameResultWrite,
    now = new Date(),
  ): Promise<GameResult> {
    const event = await this.access.loadVisible(userId, eventId);
    await this.gameOf(event);
    await this.assertPlaying(userId, event, now);
    const rows: ResultRow[] = await this.dataSource.query(
      `INSERT INTO event_game_results (event_id, round, sides, score, entered_by)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
       RETURNING id, round, sides, score, entered_by, confirmed_by, confirmed_at, created_at`,
      [eventId, write.round, JSON.stringify(write.sides), JSON.stringify(write.score), userId],
    );
    return GameResultSchema.parse(toView(single(rows)));
  }

  async confirm(
    userId: string,
    eventId: string,
    resultId: string,
    now = new Date(),
  ): Promise<GameResult> {
    const event = await this.access.loadVisible(userId, eventId);
    const competitive = await this.gameOf(event);
    await this.assertPlaying(userId, event, now);
    // A CTE, so TypeORM answers the rows rather than `[rows, count]`.
    const rows: ResultRow[] = await this.dataSource.query(
      `WITH confirmed AS (
         UPDATE event_game_results
            SET confirmed_by = $3, confirmed_at = now()
          WHERE id = $1 AND event_id = $2 AND confirmed_at IS NULL AND entered_by <> $3
          RETURNING id, round, sides, score, entered_by, confirmed_by, confirmed_at, created_at
       ) SELECT * FROM confirmed`,
      [resultId, eventId, userId],
    );
    if (rows.length === 0) {
      throw new EventRejectedError(
        'invalid',
        'That result is already confirmed, or was entered by you; somebody else confirms it.',
      );
    }
    const result = GameResultSchema.parse(toView(single(rows)));
    // TASK-262b: only a competitive game's confirmed result moves a rating.
    if (competitive !== null) {
      await this.ratings.recordConfirmed({ eventId, sport: competitive, result });
    }
    return result;
  }

  /** The game's sport when it is competitive, `null` when friendly; refuses anything else. */
  private async gameOf(event: EventRow): Promise<string | null> {
    const view = await this.occasions.occasionOf(event.id);
    const occasion = view.occasion;
    if (event.type !== 'meetup' || occasion?.occasion !== 'game') {
      throw new EventRejectedError('invalid', 'Only a friendly game takes scores.');
    }
    return occasion.details.competitive === true ? occasion.details.sport : null;
  }

  private async assertPlaying(userId: string, event: EventRow, now: Date): Promise<void> {
    if (!started(event, now)) {
      throw new EventRejectedError('invalid', 'Scores are entered once the game has started.');
    }
    if (!(await this.isPlaying(userId, event))) {
      throw new EventRejectedError('not_found', 'No such event.');
    }
  }

  /** The organizer and every participant with an account, for a side to name. */
  private async playersOf(
    event: EventRow,
  ): Promise<{ readonly userId: string; readonly name: string | null }[]> {
    const participants = await this.store.participantsFor(event.id);
    const named = participants.flatMap((participant) =>
      participant.userId === null || participant.userId === event.organizerUserId
        ? []
        : [{ userId: participant.userId, name: participant.name }],
    );
    return event.organizerUserId === null
      ? named
      : [{ userId: event.organizerUserId, name: null }, ...named];
  }

  private async isPlaying(userId: string, event: EventRow): Promise<boolean> {
    if (await this.access.canEdit(userId, event)) return true;
    const participants = await this.store.participantsFor(event.id);
    if (participants.some((participant) => participant.userId === userId)) return true;
    return this.guestList.includes(event.id, { kind: 'user', userId });
  }
}

function started(event: EventRow, now: Date): boolean {
  return event.startsAt !== null && now.getTime() >= event.startsAt.getTime();
}

function single(rows: readonly ResultRow[]): ResultRow {
  const [row] = rows;
  if (row === undefined) throw new Error('event_game_results: no row returned');
  return row;
}

function toView(row: ResultRow): unknown {
  return {
    id: row.id,
    round: row.round,
    sides: row.sides,
    score: row.score,
    enteredBy: row.entered_by,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at === null ? null : new Date(row.confirmed_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}
