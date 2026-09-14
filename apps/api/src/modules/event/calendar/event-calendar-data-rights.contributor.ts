/**
 * P49's personal data under `AUTH-6` erasure and export (`EVT-8`, `EVT-9`):
 * saved events, the calendar feed token, Zoom and Google Calendar connections
 * and what was synced through them, and the series a person organized.
 *
 * Registered as its own `DataRightsRegistry` contributor rather than folded into
 * P43's `event` one, so the two can be read — and fail — separately.
 *
 * ## Erasure
 *
 * - **Deleted**: saves, the feed token, both connections (their tokens are
 *   ciphertext, deleted with the row; revoking at the provider is not attempted
 *   inside an erasure, whose failure must not depend on Zoom) and the sync
 *   records. The copies already in the person's own Google Calendar are theirs.
 * - **Series they organized**: a draft series is removed (its event is P43's to
 *   delete); an active one is **cancelled**, so no further occurrence is created
 *   for an account that no longer exists — the occurrences already published are
 *   handled by P43's contributor, which cancels the upcoming ones.
 * - **Meetings they own**: the meeting id is forgotten on every event, because the
 *   token that could change it is gone.
 *
 * ## Export
 *
 * The saved event ids, whether a feed exists, which providers are connected (never
 * a token) and the series organized.
 */

/* oxlint-disable no-await-in-loop -- one transaction manager is one connection */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { CalendarFeedTokenRow } from '../entities/event-calendar.entity.js';
import { EventRow } from '../entities/event.entity.js';
import { IntegrationConnectionStore } from '../integrations/integration-connection.store.js';
import { EventSeriesStore } from '../recurrence/event-series.store.js';
import { SavedEvents } from '../saved/saved-events.service.js';
import { CalendarSyncStore } from './google/calendar-sync.store.js';

export const SERIES_ERASURE_CANCEL_REASON = 'The organizer’s account was closed.';

export interface EventCalendarExportSection {
  readonly savedEvents: { readonly eventId: string; readonly savedAt: string }[];
  readonly calendarFeed: { readonly active: boolean; readonly createdAt: string | null };
  readonly integrations: {
    readonly provider: string;
    readonly status: string;
    readonly connectedAt: string;
  }[];
  readonly organizedSeries: {
    readonly id: string;
    readonly rrule: string;
    readonly timezone: string;
    readonly status: string;
    readonly firstStartsAt: string;
  }[];
}

@Injectable()
export class EventCalendarDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: DataRightsRegistry,
    private readonly saved: SavedEvents,
    private readonly connections: IntegrationConnectionStore,
    private readonly syncItems: CalendarSyncStore,
    private readonly series: EventSeriesStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'event-calendar',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const saved = await this.saved.deleteFor(userId, manager);
      const feed = await manager.getRepository(CalendarFeedTokenRow).delete({ userId });
      const connections = await this.connections.deleteFor(userId, manager);
      const synced = await this.syncItems.deleteFor(userId, manager);

      const meetings = await manager
        .getRepository(EventRow)
        .update(
          { onlineMeetingOwnerId: userId },
          { onlineMeetingId: null, onlineMeetingOwnerId: null },
        );

      let seriesRemoved = 0;
      let seriesCancelled = 0;
      for (const row of await this.series.organizedBy(userId, manager)) {
        if (row.status === 'draft') {
          await manager
            .getRepository(EventRow)
            .update(
              { seriesId: row.id },
              { seriesId: null, occurrenceStartsAt: null, seriesDetached: false },
            );
          await this.series.delete(row.id, manager);
          seriesRemoved += 1;
        } else if (row.status === 'active') {
          await this.series.update(
            row.id,
            {
              status: 'cancelled',
              cancelledAt: new Date(),
              cancelledBy: null,
              cancelReason: SERIES_ERASURE_CANCEL_REASON,
            },
            manager,
          );
          seriesCancelled += 1;
        }
      }
      const anonymised = await this.series.anonymiseOrganizer(userId, manager);

      return {
        removed: {
          saved_events: saved,
          calendar_feed_tokens: feed.affected ?? 0,
          event_integration_connections: connections,
          calendar_sync_items: synced,
          event_series: seriesRemoved,
        },
        retained: {
          event_series: anonymised,
          event_series_cancelled: seriesCancelled,
          events_meeting_forgotten: meetings.affected ?? 0,
        },
      };
    });
  }

  private async exportFor(userId: string): Promise<EventCalendarExportSection> {
    const [saved, feed, connections, series] = await Promise.all([
      this.saved.savedBy(userId),
      this.dataSource.manager.getRepository(CalendarFeedTokenRow).findOne({ where: { userId } }),
      this.connections.listFor(userId),
      this.series.organizedBy(userId),
    ]);
    return {
      savedEvents: saved.map((row) => ({
        eventId: row.eventId,
        savedAt: row.createdAt.toISOString(),
      })),
      calendarFeed: { active: feed !== null, createdAt: feed?.createdAt.toISOString() ?? null },
      integrations: connections.map((row) => ({
        provider: row.provider,
        status: row.status,
        connectedAt: row.createdAt.toISOString(),
      })),
      organizedSeries: series.map((row) => ({
        id: row.id,
        rrule: row.rrule,
        timezone: row.timezone,
        status: row.status,
        firstStartsAt: row.firstStartsAt.toISOString(),
      })),
    };
  }
}
