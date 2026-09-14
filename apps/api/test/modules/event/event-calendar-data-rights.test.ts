/**
 * P49's personal data under erasure and export (`AUTH-6` with `EVT-8`, `EVT-9`).
 *
 * Erasure removes saves, the feed token, connections and sync records; removes a
 * draft series after unlinking its event; cancels an active series so no further
 * date is made for an erased organizer; and forgets the meetings the account
 * owned. Export lists the same data without a token.
 */

import { describe, expect, it, vi } from 'vitest';

import { DataRightsRegistry } from '../../../src/infra/data-rights/data-rights.registry.js';
import { EventCalendarDataRightsContributor } from '../../../src/modules/event/calendar/event-calendar-data-rights.contributor.js';

const USER = 'aaaaaaaa-0000-4000-8000-0000000000d1';
const NOW = new Date('2030-01-01T00:00:00.000Z');

function build() {
  const eventUpdates: { where: unknown; patch: unknown }[] = [];
  const feedDeletes: unknown[] = [];
  const manager = {
    getRepository: vi.fn((entity: { name: string }) =>
      entity.name === 'EventRow'
        ? {
            update: vi.fn(async (where: unknown, patch: unknown) => {
              eventUpdates.push({ where, patch });
              return { affected: 2 };
            }),
          }
        : {
            delete: vi.fn(async (where: unknown) => {
              feedDeletes.push(where);
              return { affected: 1 };
            }),
            findOne: vi.fn(async () => ({ userId: USER, createdAt: NOW })),
          },
    ),
  };
  const dataSource = {
    transaction: async <T>(run: (m: unknown) => Promise<T>) => run(manager),
    manager,
  };
  const saved = {
    deleteFor: vi.fn(async () => 3),
    savedBy: vi.fn(async () => [{ eventId: 'e1', createdAt: NOW }]),
  };
  const connections = {
    deleteFor: vi.fn(async () => 2),
    listFor: vi.fn(async () => [
      {
        provider: 'zoom',
        status: 'active',
        createdAt: NOW,
        accessTokenEncrypted: Buffer.from('secret'),
      },
    ]),
  };
  const syncItems = { deleteFor: vi.fn(async () => 7) };
  const series = {
    organizedBy: vi.fn(async () => [
      { id: 's-draft', status: 'draft', rrule: 'FREQ=DAILY', timezone: 'UTC', firstStartsAt: NOW },
      {
        id: 's-active',
        status: 'active',
        rrule: 'FREQ=WEEKLY',
        timezone: 'UTC',
        firstStartsAt: NOW,
      },
      { id: 's-ended', status: 'ended', rrule: 'FREQ=WEEKLY', timezone: 'UTC', firstStartsAt: NOW },
    ]),
    delete: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    anonymiseOrganizer: vi.fn(async () => 2),
  };
  const registry = new DataRightsRegistry();
  const contributor = new EventCalendarDataRightsContributor(
    dataSource as never,
    registry,
    saved as never,
    connections as never,
    syncItems as never,
    series as never,
  );
  contributor.onModuleInit();
  return { registry, series, eventUpdates, feedDeletes };
}

describe('EventCalendarDataRightsContributor', () => {
  it('erases saves, the feed, connections and syncs; removes a draft series and cancels an active one', async () => {
    const { registry, series, eventUpdates, feedDeletes } = build();
    expect(registry.registered()).toEqual(['event-calendar']);
    const [result] = await registry.eraseAll(USER);

    expect(result).toMatchObject({
      ok: true,
      removed: {
        saved_events: 3,
        calendar_feed_tokens: 1,
        event_integration_connections: 2,
        calendar_sync_items: 7,
        event_series: 1,
      },
      retained: { event_series: 2, event_series_cancelled: 1, events_meeting_forgotten: 2 },
    });
    expect(feedDeletes).toEqual([{ userId: USER }]);
    expect(eventUpdates).toContainEqual({
      where: { onlineMeetingOwnerId: USER },
      patch: { onlineMeetingId: null, onlineMeetingOwnerId: null },
    });
    expect(eventUpdates).toContainEqual({
      where: { seriesId: 's-draft' },
      patch: { seriesId: null, occurrenceStartsAt: null, seriesDetached: false },
    });
    expect(series.delete).toHaveBeenCalledWith('s-draft', expect.anything());
    expect(series.update).toHaveBeenCalledWith(
      's-active',
      expect.objectContaining({ status: 'cancelled', cancelledBy: null }),
      expect.anything(),
    );
    expect(series.update).not.toHaveBeenCalledWith('s-ended', expect.anything(), expect.anything());
  });

  it('exports what it holds, and never a token', async () => {
    const { registry } = build();
    const [{ data: section } = { data: undefined }] = await registry.exportAll(USER);
    expect(section).toMatchObject({
      savedEvents: [{ eventId: 'e1', savedAt: NOW.toISOString() }],
      calendarFeed: { active: true },
      integrations: [{ provider: 'zoom', status: 'active' }],
    });
    expect(JSON.stringify(section)).not.toContain('secret');
  });
});
