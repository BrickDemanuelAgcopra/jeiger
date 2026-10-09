/**
 * Saving events, the `.ics` exports and the saved-event notice (`EVT-9`).
 *
 * - **Saving**: only a published event the viewer may see; saving twice is one.
 * - **`.ics` export of one event** parses with `ical.js`, and the joining link in
 *   it follows `EventOnlineAccess`: an anonymous viewer's file says to RSVP, an
 *   attendee's carries the link (the "hidden until RSVP" rule reaches the file).
 * - **The personal feed**: only the SHA-256 of the token is stored, a forged or
 *   revoked token is a 404, rotating revokes the previous URL, and the feed
 *   carries the owner's events with the owner's view of each link.
 * - **The saved-event notice** goes to savers who are not attending and not the
 *   organizer, in batches keyed by the envelope, with `cancelled` set on a
 *   cancellation; a draft change notifies nobody.
 */

import ICAL from 'ical.js';
import { describe, expect, it, vi } from 'vitest';

import { calendarEntryFor } from '../../../src/modules/event/calendar/calendar-entry.js';
import { EventAttendanceRegistry } from '../../../src/modules/event/calendar/event-attendance.registry.js';
import {
  CalendarFeeds,
  hashFeedToken,
} from '../../../src/modules/event/calendar/feed/calendar-feed.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { SavedEventChangeListener } from '../../../src/modules/event/saved/saved-event-change.listener.js';
import { SavedEvents } from '../../../src/modules/event/saved/saved-events.service.js';
import { eventRow, fakeConfig, ORGANIZER, OUTSIDER } from './support/event-fakes.js';

const EVENT_ID = 'e2e2e2e2-0000-4000-8000-000000000001';
const ATTENDEE = 'aaaaaaaa-0000-4000-8000-0000000000b1';
const ZOOM = 'https://us02web.zoom.us/j/81234567890';
const STARTS = new Date('2030-03-01T18:00:00.000Z');

const onlineEvent = eventRow({
  id: EVENT_ID,
  status: 'published',
  title: 'Sourdough, online',
  description: 'Bring a starter.',
  startsAt: STARTS,
  durationMin: 90,
  format: 'online',
  onlineUrl: ZOOM,
  onlinePassword: 'crumb',
  onlineProvider: 'zoom',
  onlineLinkHidden: true,
});

function parseEvents(text: string) {
  return new ICAL.Component(ICAL.parse(text))
    .getAllSubcomponents('vevent')
    .map((vevent) => new ICAL.Event(vevent));
}

/** A tiny in-memory `calendar_feed_tokens` repository. */
function fakeTokenRepository() {
  const rows = new Map<
    string,
    { userId: string; tokenHash: string; createdAt: Date; lastUsedAt: Date | null }
  >();
  return {
    rows,
    manager: {
      query: vi.fn(async (_sql: string, [userId, tokenHash]: [string, string]) => {
        rows.set(userId, { userId, tokenHash, createdAt: new Date(), lastUsedAt: null });
      }),
      getRepository: () => ({
        findOne: async ({ where }: { where: { userId?: string; tokenHash?: string } }) =>
          [...rows.values()].find(
            (row) =>
              (where.userId === undefined || row.userId === where.userId) &&
              (where.tokenHash === undefined || row.tokenHash === where.tokenHash),
          ) ?? null,
        update: async ({ userId }: { userId: string }, patch: { lastUsedAt: Date }) => {
          const row = rows.get(userId);
          if (row !== undefined) row.lastUsedAt = patch.lastUsedAt;
        },
        delete: async ({ userId }: { userId: string }) => {
          rows.delete(userId);
        },
      }),
    },
  };
}

function feeds(options: { visible?: boolean } = {}) {
  const tokens = fakeTokenRepository();
  const store = { calendarEvents: vi.fn(async () => [onlineEvent]) };
  const access = {
    loadVisible: vi.fn(async () => {
      if (options.visible === false) throw new EventRejectedError('not_found', 'No such event.');
      return onlineEvent;
    }),
    canView: vi.fn(async () => options.visible !== false),
  };
  const online = {
    accessFor: vi.fn(async (viewerId: string | null) => ({
      provider: 'zoom',
      linkHidden: true,
      reason: viewerId === ATTENDEE ? 'attendee' : 'rsvp_required',
      url: viewerId === ATTENDEE ? ZOOM : null,
      password: viewerId === ATTENDEE ? 'crumb' : null,
      instructions: null,
    })),
  };
  const attendance = new EventAttendanceRegistry();
  attendance.register({ name: 'rsvp', eventIdsFor: async () => [EVENT_ID] });
  const service = new CalendarFeeds(
    { manager: tokens.manager } as never,
    store as never,
    access as never,
    online as never,
    attendance,
    fakeConfig(),
  );
  return { service, tokens, store, access, online };
}

describe('.ics export of one event (EVT-9)', () => {
  it('parses, and tells an anonymous viewer to RSVP instead of carrying the link', async () => {
    const { service } = feeds();
    const [event] = parseEvents(
      await service.eventIcs(null, EVENT_ID, new Date('2030-01-01T00:00:00Z')),
    );
    expect(event?.uid).toBe(`${EVENT_ID}@jeiger.com`);
    expect(event?.summary).toBe('Sourdough, online');
    expect(event?.startDate.toJSDate().toISOString()).toBe(STARTS.toISOString());
    expect(event?.endDate.toJSDate().toISOString()).toBe('2030-03-01T19:30:00.000Z');
    expect(event?.location).toBe('Online');
    expect(event?.description).toContain('once you RSVP');
    expect(event?.description).not.toContain(ZOOM);
    expect(event?.description).not.toContain('crumb');
  });

  it('carries the link and password for somebody who RSVPed', async () => {
    const { service } = feeds();
    const [event] = parseEvents(await service.eventIcs(ATTENDEE, EVENT_ID));
    expect(event?.description).toContain(`Join online: ${ZOOM}`);
    expect(event?.description).toContain('Password: crumb');
    expect(event?.description).toContain(`https://jeiger.com/events/${EVENT_ID}`);
  });

  it('is a 404 for an event the viewer may not see, and for a draft', async () => {
    await expect(
      feeds({ visible: false }).service.eventIcs(OUTSIDER, EVENT_ID),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
    const { service, access } = feeds();
    access.loadVisible.mockResolvedValueOnce(eventRow({ status: 'draft' }));
    await expect(service.eventIcs(ORGANIZER, EVENT_ID)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('the personal calendar feed (EVT-9)', () => {
  it('stores only the token’s SHA-256, answers the owner’s events, and revokes on rotation', async () => {
    const { service, tokens, store } = feeds();
    const first = await service.rotate(ATTENDEE);

    const stored = tokens.rows.get(ATTENDEE);
    expect(stored?.tokenHash).toBe(hashFeedToken(first.token));
    expect(stored?.tokenHash).not.toContain(first.token);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(new URL(first.url).searchParams.get('t')).toBe(first.token);
    expect(first.url.startsWith('https://api.jeiger.com/api/v1/calendar/feed.ics?')).toBe(true);

    const now = new Date('2030-02-01T00:00:00Z');
    const text = await service.feed(first.token, now);
    const [event] = parseEvents(text);
    expect(event?.description).toContain(ZOOM);
    expect(new ICAL.Component(ICAL.parse(text)).getFirstPropertyValue('x-wr-calname')).toBe(
      'JEIGER',
    );
    expect(store.calendarEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ATTENDEE,
        attendedEventIds: [EVENT_ID],
        limit: 500,
        from: new Date(now.getTime() - 30 * 86_400_000),
      }),
    );
    expect(tokens.rows.get(ATTENDEE)?.lastUsedAt).toEqual(now);

    const second = await service.rotate(ATTENDEE);
    await expect(service.feed(first.token)).rejects.toMatchObject({ reason: 'not_found' });
    await expect(service.feed(second.token)).resolves.toContain('BEGIN:VCALENDAR');

    await service.revoke(ATTENDEE);
    await expect(service.feed(second.token)).rejects.toMatchObject({ reason: 'not_found' });
    expect(await service.status(ATTENDEE)).toEqual({
      active: false,
      createdAt: null,
      lastUsedAt: null,
    });
  });

  it('is a 404 for a forged or malformed token, before any lookup', async () => {
    const { service } = feeds();
    await expect(service.feed('x'.repeat(43))).rejects.toMatchObject({ reason: 'not_found' });
    await expect(service.feed('short')).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('marks a cancelled event cancelled rather than dropping it', async () => {
    const { service, store } = feeds();
    store.calendarEvents.mockResolvedValueOnce([
      eventRow({
        ...onlineEvent,
        status: 'cancelled',
        cancelledAt: STARTS,
        cancelReason: 'Oven broke',
      }),
    ]);
    const { token } = await service.rotate(ATTENDEE);
    const [event] = parseEvents(await service.feed(token));
    expect(event?.component.getFirstPropertyValue('status')).toBe('CANCELLED');
    expect(event?.description).toContain('Cancelled: Oven broke');
  });
});

describe('calendarEntryFor', () => {
  it('uses the address, and the directions when there is no address', () => {
    const placed = eventRow({
      startsAt: STARTS,
      durationMin: 60,
      address: '1 Mill Lane',
      directions: 'Blue door',
    });
    expect(calendarEntryFor(placed as never, null, 'https://jeiger.com').location).toBe(
      '1 Mill Lane',
    );
    const lost = eventRow({ startsAt: STARTS, durationMin: 60, directions: 'Blue door' });
    expect(calendarEntryFor(lost as never, null, 'https://jeiger.com').location).toBe('Blue door');
  });
});

describe('SavedEvents', () => {
  function saved(status: string) {
    const rows = new Map<string, { userId: string; eventId: string; createdAt: Date }>();
    const repository = {
      createQueryBuilder: () => {
        let values: { userId: string; eventId: string } | undefined;
        const builder = {
          insert: () => builder,
          into: () => builder,
          values: (value: { userId: string; eventId: string }) => {
            values = value;
            return builder;
          },
          orIgnore: () => builder,
          execute: async () => {
            if (values !== undefined && !rows.has(`${values.userId}:${values.eventId}`)) {
              rows.set(`${values.userId}:${values.eventId}`, { ...values, createdAt: new Date() });
            }
          },
        };
        return builder;
      },
      findOne: async ({ where }: { where: { userId: string; eventId: string } }) =>
        rows.get(`${where.userId}:${where.eventId}`) ?? null,
      count: async ({ where }: { where: { userId: string; eventId: string } }) =>
        rows.has(`${where.userId}:${where.eventId}`) ? 1 : 0,
      delete: async ({ userId, eventId }: { userId: string; eventId: string }) => {
        rows.delete(`${userId}:${eventId}`);
      },
    };
    const access = {
      loadVisible: vi.fn(async () => eventRow({ id: EVENT_ID, status: status as never })),
    };
    const service = new SavedEvents(
      { manager: { getRepository: () => repository } } as never,
      access as never,
    );
    return { service, rows, access };
  }

  it('saves a published event once, and removes it without complaint', async () => {
    const { service, rows } = saved('published');
    await service.save(ATTENDEE, EVENT_ID);
    await service.save(ATTENDEE, EVENT_ID);
    expect(rows.size).toBe(1);
    expect(await service.isSaved(ATTENDEE, EVENT_ID)).toBe(true);
    await service.unsave(ATTENDEE, EVENT_ID);
    await service.unsave(ATTENDEE, EVENT_ID);
    expect(await service.isSaved(ATTENDEE, EVENT_ID)).toBe(false);
  });

  it('refuses an event that is not published, and passes on a 404', async () => {
    await expect(saved('cancelled').service.save(ATTENDEE, EVENT_ID)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
    const { service, access } = saved('published');
    access.loadVisible.mockRejectedValueOnce(new EventRejectedError('not_found', 'No such event.'));
    await expect(service.save(OUTSIDER, EVENT_ID)).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('SavedEventChangeListener (q265, q277)', () => {
  function listener(options: { status?: string; savers?: readonly string[] } = {}) {
    const savers = [...(options.savers ?? [ATTENDEE, OUTSIDER, ORGANIZER])].toSorted();
    const saved = {
      saverIds: vi.fn(async (_event: string, after: string | null, limit: number) =>
        savers.filter((id) => after === null || id > after).slice(0, limit),
      ),
    };
    const store = {
      findById: vi.fn(async () =>
        eventRow({ ...onlineEvent, status: (options.status ?? 'published') as never }),
      ),
    };
    const attendance = new EventAttendanceRegistry();
    attendance.register({
      name: 'rsvp',
      eventIdsFor: async (userId) => (userId === ATTENDEE ? [EVENT_ID] : []),
    });
    const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
    return {
      subject: new SavedEventChangeListener(
        saved as never,
        store as never,
        attendance,
        notifications as never,
      ),
      notifications,
    };
  }
  const envelope = (name: string, change?: string) =>
    ({
      id: 'env-1',
      name,
      subject: { type: 'event', id: EVENT_ID },
      payload: change === undefined ? {} : { change },
    }) as never;

  it('tells savers who are neither attending nor organizing, keyed by the envelope', async () => {
    const { subject, notifications } = listener();
    await subject.onUpdated(envelope('event.updated', 'schedule'));
    expect(notifications.trigger).toHaveBeenCalledWith({
      templateKey: 'events.saved_event_updated',
      recipients: [{ userId: OUTSIDER }],
      variables: {
        eventTitle: 'Sourdough, online',
        startsAt: STARTS.toISOString(),
        eventUrl: `/events/${EVENT_ID}`,
        cancelled: '',
      },
      idempotencyKey: 'saved-event:env-1:0',
    });
  });

  it('says cancelled on a cancellation, and stays quiet about hosts, themes and drafts', async () => {
    const cancelled = listener({ status: 'cancelled' });
    await cancelled.subject.onCancelled(envelope('event.cancelled'));
    expect(cancelled.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({ variables: expect.objectContaining({ cancelled: 'yes' }) }),
    );

    const quiet = listener();
    await quiet.subject.onUpdated(envelope('event.updated', 'hosts'));
    const draft = listener({ status: 'draft' });
    await draft.subject.onUpdated(envelope('event.updated', 'details'));
    expect(quiet.notifications.trigger).not.toHaveBeenCalled();
    expect(draft.notifications.trigger).not.toHaveBeenCalled();
  });

  it('pages through savers in batches', async () => {
    const many = Array.from(
      { length: 501 },
      (_, index) => `aaaaaaaa-0000-4000-8000-${String(index + 1000).padStart(12, '0')}`,
    );
    const { subject, notifications } = listener({ savers: many });
    await subject.onUpdated(envelope('event.updated', 'details'));
    expect(notifications.trigger.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      expect.objectContaining({ idempotencyKey: 'saved-event:env-1:0' }),
      expect.objectContaining({ idempotencyKey: 'saved-event:env-1:1' }),
    ]);
  });
});
