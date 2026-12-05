/**
 * Reads and writes `event_visibility` — TASK-258b (`EVT-24`, PRD §12 q1486).
 *
 * The one place that knows the table: `EventAccess` asks it whether a private
 * event may be seen, and every list asks it which of its rows are not public.
 * Parameterized SQL only; a value the catalogue no longer holds reads as
 * private, the safe side.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EventVisibilitySchema, type EventVisibility } from '@jeiger/contracts';

@Injectable()
export class EventVisibilityStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The event's visibility; `public` when it has no row. */
  async of(eventId: string): Promise<EventVisibility> {
    const rows: { visibility: string }[] = await this.dataSource.query(
      `SELECT visibility FROM event_visibility WHERE event_id = $1`,
      [eventId],
    );
    const stored = rows[0]?.visibility;
    if (stored === undefined) return 'public';
    const parsed = EventVisibilitySchema.safeParse(stored);
    return parsed.success ? parsed.data : 'private';
  }

  /** Which of these events are kept out of lists (unlisted or private). */
  async unlistedAmong(eventIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (eventIds.length === 0) return new Set();
    const rows: { event_id: string }[] = await this.dataSource.query(
      `SELECT event_id FROM event_visibility
        WHERE event_id = ANY($1::uuid[]) AND visibility <> 'public'`,
      [eventIds],
    );
    return new Set(rows.map((row) => row.event_id));
  }

  async set(eventId: string, visibility: EventVisibility, userId: string | null): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO event_visibility (event_id, visibility, updated_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (event_id) DO UPDATE
         SET visibility = EXCLUDED.visibility,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
      [eventId, visibility, userId],
    );
  }
}
