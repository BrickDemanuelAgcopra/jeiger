/**
 * `calendar_sync_items` — what JEIGER last wrote into each person's external
 * calendar (`EVT-9`). The record `GoogleCalendarSync` reconciles against.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { EventIntegrationProvider } from '@jeiger/contracts';

import { CalendarSyncItemRow } from '../../entities/event-calendar.entity.js';

@Injectable()
export class CalendarSyncStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private repository(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(CalendarSyncItemRow);
  }

  async itemsFor(
    userId: string,
    provider: EventIntegrationProvider,
  ): Promise<Map<string, CalendarSyncItemRow>> {
    const rows = await this.repository().find({ where: { userId, provider } });
    return new Map(rows.map((row) => [row.eventId, row]));
  }

  async record(
    userId: string,
    provider: EventIntegrationProvider,
    eventId: string,
    externalEventId: string,
    contentHash: string,
    syncedAt: Date,
  ): Promise<void> {
    await this.repository().upsert(
      { userId, provider, eventId, externalEventId, contentHash, syncedAt },
      ['userId', 'provider', 'eventId'],
    );
  }

  async forget(userId: string, provider: EventIntegrationProvider, eventId: string): Promise<void> {
    await this.repository().delete({ userId, provider, eventId });
  }

  /** Whose calendars hold this event — what an edit or a cancellation re-syncs. */
  async userIdsHolding(eventId: string): Promise<string[]> {
    const rows = await this.repository().find({ select: { userId: true }, where: { eventId } });
    return [...new Set(rows.map((row) => row.userId))];
  }

  /** Of these accounts, the ones with an active Google Calendar connection. */
  async withActiveGoogleConnection(userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await this.dataSource.manager.query<{ user_id: string }[]>(
      `SELECT user_id FROM event_integration_connections
        WHERE provider = 'google_calendar' AND status = 'active' AND user_id = ANY($1::uuid[])`,
      [[...userIds]],
    );
    return rows.map((row) => row.user_id);
  }

  async deleteFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await this.repository(manager).delete({ userId });
    return result.affected ?? 0;
  }
}
