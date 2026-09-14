/**
 * `.ics` export (`EVT-9`; feature map §11 ".ics"): one event, and the tokenised
 * personal feed a calendar application subscribes to.
 *
 * ## One event
 *
 * `GET /events/:id/calendar.ics` is public and answers exactly what the event
 * page answers: nothing (404) to somebody who may not see the event, and the
 * meeting link only to somebody `EventOnlineAccess` shows it to. A draft is not
 * exported.
 *
 * ## The personal feed
 *
 * A calendar application fetches a URL on a timer with no session, so the feed
 * is authorised by a **bearer token in the URL**: 256 random bits,
 * base64url, **stored only as its SHA-256** (the invitation-token rule), one per
 * person. `POST /me/calendar/feed` issues a new one and so revokes the old;
 * `DELETE` revokes. The token travels as `?t=`, which `SENSITIVE_KEYS` already
 * redacts from logs and traces. A forged or revoked token is a 404.
 *
 * The feed carries what the person organizes, hosts, takes part in or has RSVPed
 * to — published, or cancelled so a subscribed calendar removes it — from
 * `calendar.feed_past_days` ago, at most `calendar.feed_max_events`. Saved events
 * are not in it: a bookmark is not a plan (q278). Each entry is built for the
 * feed's owner, so their own RSVPs reveal their own links and nobody else's.
 */

import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { ConfigStore } from '../../../config/config-store.service.js';
import { EventAccess } from '../../access/event-access.service.js';
import { CalendarFeedTokenRow } from '../../entities/event-calendar.entity.js';
import type { EventRow } from '../../entities/event.entity.js';
import { EventRejectedError } from '../../event-errors.js';
import { EventStore } from '../../event.store.js';
import { EventOnlineAccess } from '../../online/event-online-access.service.js';
import { calendarEntryFor, isCalendarPlaceable, type CalendarEntry } from '../calendar-entry.js';
import { EventAttendanceRegistry } from '../event-attendance.registry.js';
import { writeIcs, type IcsEvent } from '../ics/ics-writer.js';

export const ICS_PRODUCT_ID = '-//JEIGER//Events//EN';
const MS_PER_DAY = 86_400_000;
/** `last_used_at` is written at most this often, so a feed polled every minute is not a write a minute. */
const LAST_USED_WRITE_INTERVAL_MS = 60 * 60_000;

export function hashFeedToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export interface FeedStatus {
  readonly active: boolean;
  readonly createdAt: Date | null;
  readonly lastUsedAt: Date | null;
}

@Injectable()
export class CalendarFeeds {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: EventStore,
    private readonly access: EventAccess,
    private readonly online: EventOnlineAccess,
    private readonly attendance: EventAttendanceRegistry,
    private readonly config: ConfigStore,
  ) {}

  private tokens(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(CalendarFeedTokenRow);
  }

  /*
   * ---------------------------------------------------------------- one event
   */

  async eventIcs(
    viewerId: string | null,
    eventId: string,
    now: Date = new Date(),
  ): Promise<string> {
    const event = await this.access.loadVisible(viewerId, eventId);
    if (event.status === 'draft' || !isCalendarPlaceable(event)) {
      throw new EventRejectedError('not_found', 'This event has no date to export yet.');
    }
    const entry = calendarEntryFor(
      event,
      await this.online.accessFor(viewerId, event),
      await this.config.get('notification.web_base_url'),
    );
    return writeIcs({
      productId: ICS_PRODUCT_ID,
      generatedAt: now,
      events: [await this.icsEvent(entry)],
    });
  }

  /*
   * ------------------------------------------------------------ personal feed
   */

  /** Issue a new token, revoking any previous one. The token is shown once. */
  async rotate(userId: string): Promise<{ token: string; url: string }> {
    const token = randomBytes(32).toString('base64url');
    await this.dataSource.manager.query(
      `INSERT INTO calendar_feed_tokens (user_id, token_hash) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE
         SET token_hash = EXCLUDED.token_hash, created_at = now(), last_used_at = NULL`,
      [userId, hashFeedToken(token)],
    );
    return { token, url: await this.feedUrl(token) };
  }

  async revoke(userId: string): Promise<void> {
    await this.tokens().delete({ userId });
  }

  async status(userId: string): Promise<FeedStatus> {
    const row = await this.tokens().findOne({ where: { userId } });
    return {
      active: row !== null,
      createdAt: row?.createdAt ?? null,
      lastUsedAt: row?.lastUsedAt ?? null,
    };
  }

  /** The feed for a presented token. A 404 for anything but a current token. */
  async feed(token: string, now: Date = new Date()): Promise<string> {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) {
      throw new EventRejectedError('not_found', 'No such calendar feed.');
    }
    const row = await this.tokens().findOne({ where: { tokenHash: hashFeedToken(token) } });
    if (row === null) throw new EventRejectedError('not_found', 'No such calendar feed.');

    if (
      row.lastUsedAt === null ||
      now.getTime() - row.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS
    ) {
      await this.tokens().update({ userId: row.userId }, { lastUsedAt: now });
    }

    const [pastDays, limit, webBaseUrl] = await Promise.all([
      this.config.get('calendar.feed_past_days'),
      this.config.get('calendar.feed_max_events'),
      this.config.get('notification.web_base_url'),
    ]);
    const events = await this.eventsFor(
      row.userId,
      new Date(now.getTime() - pastDays * MS_PER_DAY),
      limit,
    );
    const entries = await this.entriesFor(row.userId, events, webBaseUrl);
    return writeIcs({
      productId: ICS_PRODUCT_ID,
      name: 'JEIGER',
      generatedAt: now,
      events: await Promise.all(entries.map(async (entry) => this.icsEvent(entry))),
    });
  }

  /** The events a person's external calendar carries from `from`. Shared with the Google sync. */
  async eventsFor(userId: string, from: Date, limit: number, until?: Date): Promise<EventRow[]> {
    return this.store.calendarEvents({
      userId,
      from,
      ...(until === undefined ? {} : { until }),
      attendedEventIds: await this.attendance.eventIdsFor(userId),
      limit,
    });
  }

  /** Each event as its owner may see it; one the owner can no longer see is left out. */
  async entriesFor(
    userId: string,
    events: readonly EventRow[],
    webBaseUrl: string,
  ): Promise<CalendarEntry[]> {
    const entries: CalendarEntry[] = [];
    for (const event of events) {
      // oxlint-disable-next-line no-await-in-loop -- bounded by calendar.feed_max_events
      if (!isCalendarPlaceable(event) || !(await this.access.canView(userId, event))) continue;
      // oxlint-disable-next-line no-await-in-loop
      entries.push(calendarEntryFor(event, await this.online.accessFor(userId, event), webBaseUrl));
    }
    return entries;
  }

  private async icsEvent(entry: CalendarEntry): Promise<IcsEvent> {
    const host = new URL(await this.config.get('notification.web_base_url')).hostname;
    return {
      uid: `${entry.eventId}@${host}`,
      startsAt: entry.startsAt,
      endsAt: entry.endsAt,
      updatedAt: entry.updatedAt,
      summary: entry.title,
      description: entry.description,
      location: entry.location,
      url: entry.url,
      status: entry.cancelled ? 'CANCELLED' : 'CONFIRMED',
    };
  }

  private async feedUrl(token: string): Promise<string> {
    const base = await this.config.get('calendar.feed_base_url');
    const url = new URL('/api/v1/calendar/feed.ics', base);
    url.searchParams.set('t', token);
    return url.toString();
  }
}
