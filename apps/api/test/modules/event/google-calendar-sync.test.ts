/**
 * Google Calendar push (`EVT-9`): reconciliation, what triggers it, and the
 * workers that run it.
 *
 * - **Reconcile**: insert what is missing (with the deterministic id), update what
 *   changed, skip what is unchanged by hash, delete what left the calendar, and
 *   only forget — never delete — an entry for an event that is over. A 409 on
 *   insert becomes an update; a 404 on update becomes an insert; a 401 marks the
 *   connection and stops; anything else is thrown for the job's retries.
 * - **Triggers**: an RSVP syncs its author, an event change syncs everyone
 *   holding it plus its organizer, hosts and participants — only those connected.
 * - **Workers**: an unknown job name fails; the nightly job enqueues one sync per
 *   active connection, keyed by date; the series job runs the materialiser.
 */

import { UnrecoverableError } from 'bullmq';
import { googleCalendarEventIdFor } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { CalendarEntry } from '../../../src/modules/event/calendar/calendar-entry.js';
import { CalendarSyncJobs } from '../../../src/modules/event/calendar/google/calendar-sync.jobs.js';
import { CalendarSyncListener } from '../../../src/modules/event/calendar/google/calendar-sync.listener.js';
import { CalendarSyncProcessor } from '../../../src/modules/event/calendar/google/calendar-sync.processor.js';
import {
  contentHashOf,
  googleEventBody,
  GoogleCalendarSync,
} from '../../../src/modules/event/calendar/google/google-calendar-sync.service.js';
import { IntegrationUnavailableError } from '../../../src/modules/event/integrations/integration-connections.service.js';
import { IntegrationHttpError } from '../../../src/modules/event/integrations/integration-http.js';
import { SeriesMaterialiseProcessor } from '../../../src/modules/event/recurrence/series-materialise.processor.js';
import { eventRow, fakeConfig, ORGANIZER } from './support/event-fakes.js';

const USER = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const NOW = new Date('2030-05-01T00:00:00.000Z');
const id = (n: number) => `e3e3e3e3-0000-4000-8000-${String(n).padStart(12, '0')}`;

const entry = (n: number, overrides: Partial<CalendarEntry> = {}): CalendarEntry => ({
  eventId: id(n),
  title: `Event ${n}`,
  description: 'desc',
  location: undefined,
  startsAt: new Date(NOW.getTime() + n * 86_400_000),
  endsAt: new Date(NOW.getTime() + n * 86_400_000 + 3_600_000),
  timezone: 'Europe/Berlin',
  url: `https://jeiger.app/events/${id(n)}`,
  cancelled: false,
  updatedAt: NOW,
  ...overrides,
});

function world(
  options: {
    entries?: CalendarEntry[];
    recorded?: { eventId: string; contentHash: string }[];
    events?: ReturnType<typeof eventRow>[];
    api?: ReturnType<typeof vi.fn>;
    tokenError?: Error;
  } = {},
) {
  const connections = {
    accessToken: vi.fn(async () => {
      if (options.tokenError !== undefined) throw options.tokenError;
      return { token: 'tok', provider: { provider: 'google_calendar' } };
    }),
    markRefused: vi.fn(async () => undefined),
  };
  const http = { api: options.api ?? vi.fn(async () => ({})) };
  const feeds = {
    eventsFor: vi.fn(async () => []),
    entriesFor: vi.fn(async () => options.entries ?? []),
  };
  const recorded = new Map(
    (options.recorded ?? []).map((item) => [
      item.eventId,
      {
        ...item,
        userId: USER,
        provider: 'google_calendar',
        externalEventId: googleCalendarEventIdFor(item.eventId),
      },
    ]),
  );
  const items = {
    itemsFor: vi.fn(async () => recorded),
    record: vi.fn(async () => undefined),
    forget: vi.fn(async () => undefined),
  };
  const events = {
    findMany: vi.fn(async () => new Map((options.events ?? []).map((row) => [row.id, row]))),
  };
  const sync = new GoogleCalendarSync(
    connections as never,
    http as never,
    feeds as never,
    items as never,
    events as never,
    fakeConfig(),
  );
  return { sync, connections, http, feeds, items };
}

describe('GoogleCalendarSync.syncUser (EVT-9)', () => {
  it('inserts the missing, updates the changed, skips the unchanged, deletes the departed and forgets the past', async () => {
    const unchanged = entry(2);
    const changed = entry(3, { title: 'Renamed' });
    const { sync, http, items } = world({
      entries: [entry(1), unchanged, changed, entry(9, { cancelled: true })],
      recorded: [
        { eventId: unchanged.eventId, contentHash: contentHashOf(googleEventBody(unchanged)) },
        { eventId: changed.eventId, contentHash: 'stale' },
        { eventId: id(4), contentHash: 'x' }, // no longer attending, still ahead
        { eventId: id(5), contentHash: 'x' }, // over
        { eventId: id(9), contentHash: 'x' }, // cancelled
      ],
      events: [
        eventRow({ id: id(4), startsAt: new Date(NOW.getTime() + 86_400_000), durationMin: 60 }),
        eventRow({ id: id(5), startsAt: new Date(NOW.getTime() - 86_400_000), durationMin: 60 }),
        eventRow({
          id: id(9),
          status: 'cancelled',
          startsAt: new Date(NOW.getTime() + 9 * 86_400_000),
          durationMin: 60,
        }),
      ],
    });

    const result = await sync.syncUser(USER, NOW);
    expect(result).toEqual({ inserted: 1, updated: 1, deleted: 2, skipped: null });

    const calls = http.api.mock.calls.map((call) => `${String(call[2])} ${String(call[3])}`);
    expect(calls).toEqual([
      'POST /calendars/primary/events',
      `PUT /calendars/primary/events/${googleCalendarEventIdFor(changed.eventId)}`,
      `DELETE /calendars/primary/events/${googleCalendarEventIdFor(id(4))}`,
      `DELETE /calendars/primary/events/${googleCalendarEventIdFor(id(9))}`,
    ]);
    const inserted = http.api.mock.calls[0]?.[5] as Record<string, unknown>;
    expect(inserted).toMatchObject({
      id: googleCalendarEventIdFor(id(1)),
      summary: 'Event 1',
      start: { dateTime: entry(1).startsAt.toISOString(), timeZone: 'Europe/Berlin' },
      source: { title: 'JEIGER', url: entry(1).url },
    });
    expect(items.forget.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      id(4),
      id(5),
      id(9),
    ]);
    expect(items.record).toHaveBeenCalledTimes(2);
  });

  it('turns a 409 insert into an update, and a 404 update into an insert', async () => {
    const conflict = world({
      entries: [entry(1)],
      api: vi.fn(async (_p: unknown, _t: string, method: string) => {
        if (method === 'POST') throw new IntegrationHttpError(409, 'insert');
        return {};
      }),
    });
    expect(await conflict.sync.syncUser(USER, NOW)).toMatchObject({ inserted: 0, updated: 1 });

    const vanished = world({
      entries: [entry(1)],
      recorded: [{ eventId: id(1), contentHash: 'stale' }],
      api: vi.fn(async (_p: unknown, _t: string, method: string) => {
        if (method === 'PUT') throw new IntegrationHttpError(404, 'update');
        return {};
      }),
    });
    expect(await vanished.sync.syncUser(USER, NOW)).toMatchObject({ inserted: 1, updated: 0 });
  });

  it('treats a delete that finds nothing as done', async () => {
    const { sync, items } = world({
      recorded: [{ eventId: id(4), contentHash: 'x' }],
      events: [
        eventRow({ id: id(4), startsAt: new Date(NOW.getTime() + 86_400_000), durationMin: 60 }),
      ],
      api: vi.fn(async () => Promise.reject(new IntegrationHttpError(410, 'delete'))),
    });
    expect(await sync.syncUser(USER, NOW)).toMatchObject({ deleted: 1 });
    expect(items.forget).toHaveBeenCalled();
  });

  it('marks the connection on a 401 and stops, and throws anything else for a retry', async () => {
    const refused = world({
      entries: [entry(1)],
      api: vi.fn(async () => Promise.reject(new IntegrationHttpError(401, 'x'))),
    });
    expect(await refused.sync.syncUser(USER, NOW)).toMatchObject({ skipped: 'reconnect' });
    expect(refused.connections.markRefused).toHaveBeenCalledWith(USER, 'google_calendar', 401);

    const outage = world({
      entries: [entry(1)],
      api: vi.fn(async () => Promise.reject(new IntegrationHttpError(503, 'x'))),
    });
    await expect(outage.sync.syncUser(USER, NOW)).rejects.toBeInstanceOf(IntegrationHttpError);
  });

  it('does nothing for a person with no usable connection', async () => {
    const { sync, http } = world({
      tokenError: new IntegrationUnavailableError('google_calendar', 'not_connected'),
    });
    expect(await sync.syncUser(USER, NOW)).toEqual({
      inserted: 0,
      updated: 0,
      deleted: 0,
      skipped: 'not_connected',
    });
    expect(http.api).not.toHaveBeenCalled();
  });

  it('asks the feed for the sync window, upcoming only', async () => {
    const { sync, feeds } = world();
    await sync.syncUser(USER, NOW);
    expect(feeds.eventsFor).toHaveBeenCalledWith(
      USER,
      NOW,
      500,
      new Date(NOW.getTime() + 365 * 86_400_000),
    );
  });
});

describe('CalendarSyncListener', () => {
  function listener(connected: readonly string[]) {
    const events = {
      findById: vi.fn(async () => eventRow({ organizerUserId: ORGANIZER })),
      hostsFor: vi.fn(async () => [{ userId: 'host-1' }, { userId: null }]),
      participantsFor: vi.fn(async () => [{ userId: USER }, { userId: null }]),
    };
    const items = {
      userIdsHolding: vi.fn(async () => ['holder-1']),
      withActiveGoogleConnection: vi.fn(async (ids: string[]) =>
        ids.filter((candidate) => connected.includes(candidate)),
      ),
    };
    const jobs = { enqueue: vi.fn(async () => undefined) };
    return {
      subject: new CalendarSyncListener(events as never, items as never, jobs as never),
      items,
      jobs,
    };
  }

  it('syncs the RSVP’s author when connected', async () => {
    const { subject, jobs } = listener([USER]);
    await subject.onRsvp({
      id: 'env',
      name: 'rsvp.updated',
      subject: { type: 'rsvp', id: 'r' },
      payload: { userId: USER },
    } as never);
    expect(jobs.enqueue).toHaveBeenCalledWith([USER], 'env');
  });

  it('syncs everyone an event change concerns who is connected', async () => {
    const { subject, items, jobs } = listener([USER, ORGANIZER, 'holder-1']);
    await subject.onUpdated({
      id: 'env2',
      name: 'event.updated',
      subject: { type: 'event', id: 'e' },
      payload: {},
    } as never);
    expect(items.withActiveGoogleConnection).toHaveBeenCalledWith([
      'holder-1',
      ORGANIZER,
      'host-1',
      USER,
    ]);
    expect(jobs.enqueue).toHaveBeenCalledWith(['holder-1', ORGANIZER, USER], 'env2');
  });

  it('never throws', async () => {
    const { subject, items } = listener([]);
    items.userIdsHolding.mockRejectedValueOnce(new Error('down'));
    await expect(
      subject.onCancelled({
        id: 'e',
        name: 'event.cancelled',
        subject: { type: 'event', id: 'e' },
        payload: {},
      } as never),
    ).resolves.toBeUndefined();
  });
});

describe('the P49 workers', () => {
  const queues = { add: vi.fn(async () => ({})), deadLetter: vi.fn(async () => undefined) };

  it('keys an enqueued sync by person and reason, once per person', async () => {
    const jobs = new CalendarSyncJobs(queues as never);
    await jobs.enqueue([USER, USER], 'env');
    expect(queues.add).toHaveBeenCalledTimes(1);
    expect(queues.add).toHaveBeenCalledWith(
      'calendar-sync',
      'sync-user',
      { userId: USER },
      {
        idempotencyKey: `calendar-sync:${USER}:env`,
        delay: 5_000,
      },
    );
  });

  it('runs a person’s sync, fans the nightly job out by date, and fails an unknown job', async () => {
    const sync = { syncUser: vi.fn(async () => ({})) };
    const connections = {
      activeUserIds: vi
        .fn()
        .mockResolvedValueOnce(Array.from({ length: 500 }, (_, n) => `u${n}`))
        .mockResolvedValueOnce(['u500']),
    };
    const jobs = { enqueue: vi.fn(async () => undefined) };
    const processor = new CalendarSyncProcessor(
      queues as never,
      sync as never,
      connections as never,
      jobs as never,
    );
    const run = (name: string, data: unknown = {}) =>
      (processor as unknown as { handle(job: unknown): Promise<void> }).handle({
        name,
        data,
        opts: {},
        attemptsMade: 0,
      });

    await run('sync-user', { userId: USER });
    expect(sync.syncUser).toHaveBeenCalledWith(USER);

    await run('reconcile-all');
    expect(jobs.enqueue).toHaveBeenCalledTimes(2);
    expect(String((jobs.enqueue.mock.calls[0] as unknown[] | undefined)?.[1])).toMatch(
      /^nightly:\d{4}-\d{2}-\d{2}$/u,
    );
    expect(connections.activeUserIds).toHaveBeenLastCalledWith('google_calendar', 'u499', 500);

    await expect(run('mystery')).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('runs the materialiser, and fails an unknown series job', async () => {
    const series = { materialiseDue: vi.fn(async () => 3) };
    const processor = new SeriesMaterialiseProcessor(queues as never, series as never);
    const run = (name: string) =>
      (processor as unknown as { handle(job: unknown): Promise<number> }).handle({
        name,
        data: {},
      });
    expect(await run('materialise-due')).toBe(3);
    await expect(run('other')).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
