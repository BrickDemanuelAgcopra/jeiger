/**
 * P49 against a real PostgreSQL (`EVT-8`, `EVT-9`; ADR-057).
 *
 * The unit specs prove the rules over fakes; this proves what a fake can only
 * imitate:
 *
 * 1. **The materialiser race.** Two `EventSeriesService.materialise` runs for one
 *    series at once — the nightly job and a publish — create each date exactly
 *    once, because each holds the series `FOR UPDATE` and
 *    `events_series_occurrence_unique` stands behind it.
 * 2. **The store's SQL**: the calendar feed's events (organizer, host, participant
 *    not rejected, RSVP ids; published or cancelled; the window and the limit),
 *    the saved list, the series scan and the connection upsert that keeps a
 *    refresh token a refresh did not replace.
 * 3. **The migration's invariants** (`23514`, `23505`) and its `down`.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { EventAccess } from '../../src/modules/event/access/event-access.service.js';
import { EventAttendanceRegistry } from '../../src/modules/event/calendar/event-attendance.registry.js';
import {
  CalendarFeeds,
  hashFeedToken,
} from '../../src/modules/event/calendar/feed/calendar-feed.service.js';
import { CalendarSyncStore } from '../../src/modules/event/calendar/google/calendar-sync.store.js';
import { SavedEvents } from '../../src/modules/event/saved/saved-events.service.js';
import type { EventRow } from '../../src/modules/event/entities/event.entity.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { IntegrationConnectionStore } from '../../src/modules/event/integrations/integration-connection.store.js';
import { EventSeriesService } from '../../src/modules/event/recurrence/event-series.service.js';
import { EventSeriesStore } from '../../src/modules/event/recurrence/event-series.store.js';
import { fakeAudit, fakeConfig, fakeEvents } from '../modules/event/support/event-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000e000';
const HOST = 'aaaaaaaa-0000-4000-8000-00000000e001';
const PARTICIPANT = 'aaaaaaaa-0000-4000-8000-00000000e002';
const REJECTED = 'aaaaaaaa-0000-4000-8000-00000000e003';
const RSVPER = 'aaaaaaaa-0000-4000-8000-00000000e004';
const NOW = new Date('2030-06-01T08:00:00.000Z');
const DAY = 86_400_000;

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError)
      return (error.driverError as { code?: string }).code ?? '';
    throw error;
  }
}

describe('P49 recurrence, saved events and calendars', () => {
  let dataSource: DataSource;
  let store: EventStore;
  let seriesStore: EventSeriesStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      // P100b: `events.network_id` / `network_group_ids`, which the entity maps.
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE calendar_sync_items, event_integration_connections, calendar_feed_tokens, saved_events, events, event_series CASCADE',
    );
    store = new EventStore(dataSource);
    seriesStore = new EventSeriesStore(dataSource);
  });

  const insertEvent = (overrides: Partial<EventRow> = {}): Promise<EventRow> =>
    dataSource.transaction((manager) =>
      store.insert(
        {
          type: 'standard',
          status: 'published',
          title: 'Bake-off',
          startsAt: new Date(NOW.getTime() + 2 * DAY),
          durationMin: 120,
          timezone: 'Europe/Berlin',
          publishedAt: NOW,
          organizerUserId: ORGANIZER,
          currency: 'EUR',
          ...overrides,
        },
        manager,
      ),
    );

  describe('the materialiser race (EVT-8)', () => {
    it('creates each date once when two runs overlap', async () => {
      const first = await insertEvent({ startsAt: new Date('2030-06-06T17:00:00.000Z') });
      const series = await dataSource.transaction((manager) =>
        seriesStore.insert(
          {
            organizerUserId: ORGANIZER,
            rrule: 'FREQ=DAILY;COUNT=10',
            timezone: 'Europe/Berlin',
            firstStartsAt: first.startsAt as Date,
            maxOccurrences: 10,
            createdBy: ORGANIZER,
          },
          manager,
        ),
      );
      await dataSource.transaction(async (manager) => {
        await store.update(
          first.id,
          { seriesId: series.id, occurrenceStartsAt: first.startsAt },
          manager,
        );
        await seriesStore.update(series.id, { status: 'active' }, manager);
      });

      const groups = { contextFor: vi.fn(), isActiveMember: vi.fn() };
      const service = new EventSeriesService(
        dataSource,
        store,
        seriesStore,
        new EventAccess(
          store,
          { can: vi.fn(async () => false) } as never,
          groups as never,
          {} as never,
          { isAccepted: async () => false, isLive: async () => false } as never,
          { isOn: async () => false } as never,
        ),
        {} as never,
        fakeConfig({ 'event.recurrence_horizon_days': 30 }),
        { forLocation: vi.fn(async () => ({})) } as never,
        fakeAudit() as never,
        fakeEvents() as never,
        { assign: vi.fn(async () => []), assignedTo: vi.fn(async () => []) } as never,
        groups as never,
      );

      const [a, b] = await Promise.all([
        service.materialise(series.id, NOW),
        service.materialise(series.id, NOW),
      ]);
      expect(a.length + b.length).toBe(9);

      const occurrences = await seriesStore.occurrencesOf(series.id);
      expect(occurrences).toHaveLength(10);
      expect(new Set(occurrences.map((row) => row.occurrenceStartsAt?.toISOString())).size).toBe(
        10,
      );
      expect((await seriesStore.findById(series.id))?.status).toBe('ended');
    });
  });

  describe('the store’s SQL', () => {
    it('lists a person’s calendar events by every relationship, status, window and limit', async () => {
      const organized = await insertEvent({ title: 'Organized' });
      const hosted = await insertEvent({
        title: 'Hosted',
        organizerUserId: null,
        startsAt: new Date(NOW.getTime() + 3 * DAY),
      });
      const participated = await insertEvent({
        title: 'Participant',
        organizerUserId: null,
        startsAt: new Date(NOW.getTime() + 4 * DAY),
      });
      const rejected = await insertEvent({ title: 'Rejected', organizerUserId: null });
      const rsvped = await insertEvent({
        title: 'RSVP',
        organizerUserId: null,
        startsAt: new Date(NOW.getTime() + 5 * DAY),
      });
      const cancelled = await insertEvent({
        title: 'Cancelled',
        status: 'cancelled',
        cancelledAt: NOW,
        cancelReason: 'Rain',
        startsAt: new Date(NOW.getTime() + 6 * DAY),
      });
      await insertEvent({ title: 'Draft', status: 'draft', publishedAt: null });
      await insertEvent({ title: 'Long ago', startsAt: new Date(NOW.getTime() - 60 * DAY) });

      await dataSource.query(
        `INSERT INTO event_hosts (event_id, user_id, name, role) VALUES ($1, $2, 'Hal', 'host')`,
        [hosted.id, HOST],
      );
      await dataSource.query(
        `INSERT INTO event_participants (event_id, user_id, name, status) VALUES ($1, $2, 'Pat', 'Accepted'), ($3, $4, 'Rex', 'Rejected')`,
        [participated.id, PARTICIPANT, rejected.id, REJECTED],
      );

      const titles = async (userId: string, attended: string[] = [], limit = 50) =>
        (
          await store.calendarEvents({
            userId,
            from: new Date(NOW.getTime() - DAY),
            attendedEventIds: attended,
            limit,
          })
        ).map((row) => row.title);

      expect(await titles(ORGANIZER)).toEqual(['Organized', 'Cancelled']);
      expect(await titles(HOST)).toEqual(['Hosted']);
      expect(await titles(PARTICIPANT)).toEqual(['Participant']);
      expect(await titles(REJECTED)).toEqual([]);
      expect(await titles(RSVPER, [rsvped.id])).toEqual(['RSVP']);
      expect(await titles(ORGANIZER, [], 1)).toEqual(['Organized']);
      expect(
        (
          await store.calendarEvents({
            userId: ORGANIZER,
            from: NOW,
            until: new Date(NOW.getTime() + 3 * DAY),
            attendedEventIds: [],
            limit: 50,
          })
        ).map((row) => row.id),
      ).toEqual([organized.id]);
      expect(cancelled.id).toBeDefined();
    });

    it('lists saved events that have not ended, and drops a save with its event', async () => {
      const upcoming = await insertEvent({ title: 'Upcoming' });
      const ended = await insertEvent({
        title: 'Ended',
        startsAt: new Date(NOW.getTime() - 2 * DAY),
      });
      const draft = await insertEvent({ title: 'Draft', status: 'draft', publishedAt: null });
      await dataSource.query(
        `INSERT INTO saved_events (user_id, event_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
        [RSVPER, upcoming.id, ended.id, draft.id],
      );

      const page = await store.saved({ userId: RSVPER, now: NOW, limit: 10, offset: 0 });
      expect(page.items.map((row) => row.title)).toEqual(['Upcoming']);
      expect(page.total).toBe(1);

      await store.delete(draft.id);
      expect(Number((await dataSource.query(`SELECT count(*) FROM saved_events`))[0].count)).toBe(
        2,
      );
    });

    it('finds the active series whose window is behind, and moves only a draft series', async () => {
      const make = (status: 'draft' | 'active' | 'ended', through: Date | null) =>
        dataSource.transaction(async (manager) => {
          const row = await seriesStore.insert(
            {
              organizerUserId: ORGANIZER,
              rrule: 'FREQ=WEEKLY',
              timezone: 'UTC',
              firstStartsAt: NOW,
              maxOccurrences: 52,
              createdBy: ORGANIZER,
            },
            manager,
          );
          await seriesStore.update(row.id, { status, materialisedThrough: through }, manager);
          return row.id;
        });
      const behind = await make('active', new Date(NOW.getTime() - DAY));
      const never = await make('active', null);
      await make('active', new Date(NOW.getTime() + 90 * DAY));
      const ended = await make('ended', null);
      const draft = await make('draft', null);

      expect((await seriesStore.dueForMaterialisation(NOW, 10)).toSorted()).toEqual(
        [behind, never].toSorted(),
      );

      const later = new Date(NOW.getTime() + DAY);
      await dataSource.transaction(async (manager) => {
        await seriesStore.reanchor(draft, later, 'Asia/Tokyo', manager);
        await seriesStore.reanchor(ended, later, 'Asia/Tokyo', manager);
      });
      expect(await seriesStore.findById(draft)).toMatchObject({
        timezone: 'Asia/Tokyo',
        firstStartsAt: later,
      });
      expect(await seriesStore.findById(ended)).toMatchObject({ timezone: 'UTC' });
    });

    it('upserts a connection, and keeps the refresh token a refresh did not replace', async () => {
      const connections = new IntegrationConnectionStore(dataSource);
      const tokens = {
        accessTokenEncrypted: Buffer.from('a1'),
        refreshTokenEncrypted: Buffer.from('r1'),
        accessExpiresAt: NOW,
        scopes: ['s'],
      };
      await connections.upsert(ORGANIZER, 'zoom', tokens);
      const row = await connections.find(ORGANIZER, 'zoom');
      await connections.markError(row!.id, 'api-http-401');
      await connections.upsert(ORGANIZER, 'zoom', {
        ...tokens,
        accessTokenEncrypted: Buffer.from('a2'),
      });
      expect(await connections.find(ORGANIZER, 'zoom')).toMatchObject({
        status: 'active',
        lastError: null,
      });

      await connections.storeRefreshed(row!.id, {
        accessTokenEncrypted: Buffer.from('a3'),
        refreshTokenEncrypted: null,
        accessExpiresAt: null,
        scopes: [],
      });
      const refreshed = await connections.find(ORGANIZER, 'zoom');
      expect(refreshed?.accessTokenEncrypted.toString()).toBe('a3');
      expect(refreshed?.refreshTokenEncrypted?.toString()).toBe('r1');
      expect(refreshed?.scopes).toEqual(['s']);
      expect(await connections.activeUserIds('zoom', null, 10)).toEqual([ORGANIZER]);
    });
  });

  describe('saving, the feed token and sync records against the real tables (EVT-9)', () => {
    it('saves once, lists the saver, and removes the save', async () => {
      const event = await insertEvent();
      const access = { loadVisible: vi.fn(async () => event) };
      const saved = new SavedEvents(dataSource, access as never);

      await saved.save(RSVPER, event.id);
      await saved.save(RSVPER, event.id);
      expect(await saved.saverIds(event.id, null, 10)).toEqual([RSVPER]);
      expect([...(await saved.savedAmong(RSVPER, [event.id]))]).toEqual([event.id]);

      await saved.unsave(RSVPER, event.id);
      await saved.unsave(RSVPER, event.id);
      expect(await saved.isSaved(RSVPER, event.id)).toBe(false);
    });

    it('stores a feed token as its hash, replaces it on rotation and finds it by the token', async () => {
      const event = await insertEvent();
      const feeds = new CalendarFeeds(
        dataSource,
        store,
        { canView: vi.fn(async () => true), loadVisible: vi.fn(async () => event) } as never,
        { accessFor: vi.fn(async () => null) } as never,
        new EventAttendanceRegistry(),
        fakeConfig(),
      );

      const first = await feeds.rotate(ORGANIZER);
      const [row] = await dataSource.query(
        `SELECT token_hash FROM calendar_feed_tokens WHERE user_id = $1`,
        [ORGANIZER],
      );
      expect(row.token_hash).toBe(hashFeedToken(first.token));

      const text = await feeds.feed(first.token, NOW);
      expect(text).toContain(`UID:${event.id}@jeiger.com`);
      expect((await feeds.status(ORGANIZER)).lastUsedAt).toEqual(NOW);

      const second = await feeds.rotate(ORGANIZER);
      expect(
        Number((await dataSource.query(`SELECT count(*) FROM calendar_feed_tokens`))[0].count),
      ).toBe(1);
      await expect(feeds.feed(first.token)).rejects.toMatchObject({ reason: 'not_found' });
      await expect(feeds.feed(second.token)).resolves.toContain('BEGIN:VCALENDAR');
    });

    it('records, rewrites and forgets a synced event, and finds whose calendars hold it', async () => {
      const event = await insertEvent();
      const items = new CalendarSyncStore(dataSource);
      const connections = new IntegrationConnectionStore(dataSource);
      await connections.upsert(RSVPER, 'google_calendar', {
        accessTokenEncrypted: Buffer.from('a'),
        refreshTokenEncrypted: Buffer.from('r'),
        accessExpiresAt: null,
        scopes: [],
      });

      await items.record(RSVPER, 'google_calendar', event.id, 'jeigerx1', 'h1', NOW);
      await items.record(RSVPER, 'google_calendar', event.id, 'jeigerx1', 'h2', NOW);
      expect((await items.itemsFor(RSVPER, 'google_calendar')).get(event.id)?.contentHash).toBe(
        'h2',
      );
      expect(await items.userIdsHolding(event.id)).toEqual([RSVPER]);
      expect(await items.withActiveGoogleConnection([RSVPER, ORGANIZER])).toEqual([RSVPER]);

      await items.forget(RSVPER, 'google_calendar', event.id);
      expect((await items.itemsFor(RSVPER, 'google_calendar')).size).toBe(0);
    });
  });

  describe('the migration', () => {
    it('holds the occurrence pair, one occurrence per instant, the token hash and the catalogues', async () => {
      const event = await insertEvent();
      const series = await dataSource.transaction((manager) =>
        seriesStore.insert(
          {
            organizerUserId: ORGANIZER,
            rrule: 'FREQ=DAILY',
            timezone: 'UTC',
            firstStartsAt: NOW,
            maxOccurrences: 5,
            createdBy: ORGANIZER,
          },
          manager,
        ),
      );

      expect(await sqlState(async () => store.update(event.id, { seriesId: series.id }))).toBe(
        '23514',
      );
      await store.update(event.id, { seriesId: series.id, occurrenceStartsAt: NOW });
      expect(
        await sqlState(async () => insertEvent({ seriesId: series.id, occurrenceStartsAt: NOW })),
      ).toBe('23505');
      expect(await sqlState(async () => store.update(event.id, { onlineMeetingId: '1' }))).toBe(
        '23514',
      );
      expect(
        await sqlState(async () =>
          dataSource.query(`UPDATE event_series SET status = 'cancelled' WHERE id = $1`, [
            series.id,
          ]),
        ),
      ).toBe('23514');
      expect(
        await sqlState(async () =>
          dataSource.query(
            `INSERT INTO calendar_feed_tokens (user_id, token_hash) VALUES ($1, 'not-a-hash')`,
            [ORGANIZER],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(async () =>
          dataSource.query(
            `INSERT INTO event_integration_connections (user_id, provider, access_token_encrypted) VALUES ($1, 'teams', '\\x00')`,
            [ORGANIZER],
          ),
        ),
      ).toBe('23514');
    });

    it('fills the saved-event template, and goes back down', async () => {
      const [template] = await dataSource.query(
        `SELECT enabled FROM notification_templates WHERE key = 'events.saved_event_updated' AND channel = 'push'`,
      );
      expect(template?.enabled).toBe(true);

      const runner = dataSource.createQueryRunner();
      try {
        await new EventRecurrenceOnlineCalendar1789003100000().down(runner);
        const [{ exists }] = await dataSource.query(
          `SELECT to_regclass('public.event_series') IS NOT NULL AS exists`,
        );
        expect(exists).toBe(false);
        const columns = await dataSource.query(
          `SELECT column_name FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'series_id'`,
        );
        expect(columns).toEqual([]);
        await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
