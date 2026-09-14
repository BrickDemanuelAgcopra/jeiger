/**
 * Google Calendar push (`EVT-9`; feature map §11 "Google Calendar"): the events a
 * person attends and hosts, kept in their primary Google Calendar.
 *
 * ## Reconciliation, not replay
 *
 * A sync never applies "this one thing changed". It computes what the person's
 * calendar *should* hold — exactly the personal feed's events
 * (`CalendarFeeds.eventsFor`), upcoming within `calendar.sync_upcoming_days`,
 * each rendered for its owner by `calendarEntryFor` so a link hidden until RSVP
 * stays hidden — and compares that with `calendar_sync_items`, what JEIGER last
 * wrote:
 *
 * | desired | recorded | action |
 * |---|---|---|
 * | yes | no | insert |
 * | yes, different content | yes | update |
 * | yes, same content hash | yes | nothing |
 * | no (left, cancelled, no longer visible) | yes, event not over | delete |
 * | no, event over | yes | forget the record, keep the entry as history |
 *
 * So a lost domain event, a redelivered one, a Google outage and the nightly
 * reconciliation all end in the same calendar. Every trigger is just "sync this
 * person" (`CalendarSyncListener`, `CalendarSyncProcessor`).
 *
 * ## Google's API
 *
 * Calendar API v3 `events.insert` on `calendars/primary` with a client-chosen
 * `id` (`googleCalendarEventIdFor`: base32hex, stable per event), so a retried
 * insert cannot duplicate; an id Google already has — including one deleted
 * earlier — answers 409 and is written with `events.update` instead. A delete
 * that finds nothing (404, 410) is a delete that already happened. A 401 marks
 * the connection for reconnection and stops; anything else is thrown for the
 * job's retries.
 */

import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { googleCalendarEventIdFor } from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import { EventStore } from '../../event.store.js';
import {
  IntegrationConnections,
  IntegrationUnavailableError,
} from '../../integrations/integration-connections.service.js';
import { IntegrationHttp, IntegrationHttpError } from '../../integrations/integration-http.js';
import type { ResolvedIntegrationProvider } from '../../integrations/integration-provider.registry.js';
import type { CalendarEntry } from '../calendar-entry.js';
import { CalendarFeeds } from '../feed/calendar-feed.service.js';
import { CalendarSyncStore } from './calendar-sync.store.js';

const MS_PER_DAY = 86_400_000;
const PRIMARY = '/calendars/primary/events';

export interface SyncResult {
  readonly inserted: number;
  readonly updated: number;
  readonly deleted: number;
  readonly skipped: 'not_connected' | 'reconnect' | 'not_available' | null;
}

/** The Calendar API v3 event resource JEIGER writes. */
export function googleEventBody(entry: CalendarEntry): Record<string, unknown> {
  return {
    id: googleCalendarEventIdFor(entry.eventId),
    summary: entry.title,
    description: entry.description,
    ...(entry.location === undefined ? {} : { location: entry.location }),
    start: { dateTime: entry.startsAt.toISOString(), timeZone: entry.timezone },
    end: { dateTime: entry.endsAt.toISOString(), timeZone: entry.timezone },
    status: 'confirmed',
    source: { title: 'JEIGER', url: entry.url },
    extendedProperties: { private: { jeigerEventId: entry.eventId } },
  };
}

export function contentHashOf(body: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

@Injectable()
export class GoogleCalendarSync {
  private readonly logger = new Logger(GoogleCalendarSync.name);

  constructor(
    private readonly connections: IntegrationConnections,
    private readonly http: IntegrationHttp,
    private readonly feeds: CalendarFeeds,
    private readonly items: CalendarSyncStore,
    private readonly events: EventStore,
    private readonly config: ConfigStore,
  ) {}

  async syncUser(userId: string, now: Date = new Date()): Promise<SyncResult> {
    let access: { token: string; provider: ResolvedIntegrationProvider };
    try {
      access = await this.connections.accessToken(userId, 'google_calendar', now);
    } catch (error) {
      if (error instanceof IntegrationUnavailableError) {
        return { inserted: 0, updated: 0, deleted: 0, skipped: error.why };
      }
      throw error;
    }

    const [days, limit, webBaseUrl] = await Promise.all([
      this.config.get('calendar.sync_upcoming_days'),
      this.config.get('calendar.feed_max_events'),
      this.config.get('notification.web_base_url'),
    ]);
    const rows = await this.feeds.eventsFor(
      userId,
      now,
      limit,
      new Date(now.getTime() + days * MS_PER_DAY),
    );
    const desired = new Map(
      (await this.feeds.entriesFor(userId, rows, webBaseUrl))
        .filter((entry) => !entry.cancelled)
        .map((entry) => [entry.eventId, entry] as const),
    );
    const recorded = await this.items.itemsFor(userId, 'google_calendar');

    let inserted = 0;
    let updated = 0;
    let deleted = 0;
    try {
      for (const [eventId, entry] of desired) {
        const body = googleEventBody(entry);
        const hash = contentHashOf(body);
        const item = recorded.get(eventId);
        if (item?.contentHash === hash) continue;
        // oxlint-disable-next-line no-await-in-loop -- one person's calendar, in order
        const wasInsert = await this.write(access, body, item === undefined);
        // oxlint-disable-next-line no-await-in-loop
        await this.items.record(userId, 'google_calendar', eventId, String(body['id']), hash, now);
        if (wasInsert) inserted += 1;
        else updated += 1;
      }

      const gone = [...recorded.values()].filter((item) => !desired.has(item.eventId));
      const goneEvents = await this.events.findMany(gone.map((item) => item.eventId));
      for (const item of gone) {
        const event = goneEvents.get(item.eventId);
        const over =
          event?.startsAt != null &&
          event.startsAt.getTime() + (event.durationMin ?? 0) * 60_000 < now.getTime();
        if (!over) {
          // oxlint-disable-next-line no-await-in-loop
          await this.remove(access, item.externalEventId);
          deleted += 1;
        }
        // oxlint-disable-next-line no-await-in-loop
        await this.items.forget(userId, 'google_calendar', item.eventId);
      }
    } catch (error) {
      if (error instanceof IntegrationHttpError && error.status === 401) {
        await this.connections.markRefused(userId, 'google_calendar', error.status);
        this.logger.warn(`Google refused the calendar token of ${userId}; marked for reconnection`);
        return { inserted, updated, deleted, skipped: 'reconnect' };
      }
      throw error;
    }
    return { inserted, updated, deleted, skipped: null };
  }

  /** Answers whether the event was inserted (rather than updated). */
  private async write(
    access: { token: string; provider: ResolvedIntegrationProvider },
    body: Record<string, unknown>,
    insertFirst: boolean,
  ): Promise<boolean> {
    const id = encodeURIComponent(String(body['id']));
    if (insertFirst) {
      try {
        await this.http.api(
          access.provider,
          access.token,
          'POST',
          PRIMARY,
          'google calendar insert',
          body,
        );
        return true;
      } catch (error) {
        if (!(error instanceof IntegrationHttpError && error.status === 409)) throw error;
      }
    }
    try {
      await this.http.api(
        access.provider,
        access.token,
        'PUT',
        `${PRIMARY}/${id}`,
        'google calendar update',
        body,
      );
      return false;
    } catch (error) {
      // Recorded, but removed from the calendar by hand: put it back.
      if (error instanceof IntegrationHttpError && (error.status === 404 || error.status === 410)) {
        await this.http.api(
          access.provider,
          access.token,
          'POST',
          PRIMARY,
          'google calendar insert',
          body,
        );
        return true;
      }
      throw error;
    }
  }

  private async remove(
    access: { token: string; provider: ResolvedIntegrationProvider },
    externalEventId: string,
  ): Promise<void> {
    try {
      await this.http.api(
        access.provider,
        access.token,
        'DELETE',
        `${PRIMARY}/${encodeURIComponent(externalEventId)}`,
        'google calendar delete',
      );
    } catch (error) {
      if (error instanceof IntegrationHttpError && (error.status === 404 || error.status === 410))
        return;
      throw error;
    }
  }
}
