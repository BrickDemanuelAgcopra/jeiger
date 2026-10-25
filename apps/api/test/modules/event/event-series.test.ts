/**
 * Repeating events end to end over the real `EventSeriesService` (`EVT-8`;
 * feature map §11 "Recurring: daily/weekly/monthly/custom; edit one vs series;
 * cancel occurrence/series; max repeats"), with an in-memory series store over
 * the P43 event fake.
 *
 * - **The rule**: only on a draft of a kind that repeats, with a start and a zone;
 *   `COUNT` above `event.recurrence_max_occurrences` refused; a rule that never
 *   repeats refused; a draft series' rule replaced rather than duplicated.
 * - **Materialising**: publish creates every date inside
 *   `event.recurrence_horizon_days` and no further, a second run creates nothing, a
 *   date already past is skipped, a cancelled date is never recreated, the series
 *   ends when the rule does, and each new date is announced with the occurrence it
 *   was copied from. **Across a DST change** the copies keep the wall-clock time.
 * - **Edit series**: every upcoming, non-detached occurrence through the one write
 *   path with `fromSeries`; start and zone refused.
 * - **Cancel series**: the rule stops, upcoming dates are cancelled, one inside
 *   the cutoff is kept and reported.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import type { EventSeriesRow } from '../../../src/modules/event/entities/event-calendar.entity.js';
import type { EventRow } from '../../../src/modules/event/entities/event.entity.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import type { EventActor } from '../../../src/modules/event/lifecycle/event.service.js';
import {
  copySourceOf,
  EventSeriesService,
} from '../../../src/modules/event/recurrence/event-series.service.js';
import {
  eventRow,
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  fakeEvents,
  FakeEventStore,
  ORGANIZER,
  OUTSIDER,
} from './support/event-fakes.js';

const DAY = 86_400_000;
const NOW = new Date('2026-10-01T08:00:00.000Z');
/** Saturday 3 October 2026, 19:00 in Berlin (CEST, +02:00). */
const FIRST = new Date('2026-10-03T17:00:00.000Z');

const ACTOR: EventActor = {
  userId: ORGANIZER,
  entitlement: { userId: ORGANIZER, audience: 'organizer' },
};

class FakeSeriesStore {
  readonly rows = new Map<string, EventSeriesRow>();
  private sequence = 0;

  constructor(private readonly events: FakeEventStore) {}

  async findById(id: string) {
    return this.rows.get(id);
  }
  async findForUpdate(id: string) {
    return this.rows.get(id);
  }
  async insert(row: Partial<EventSeriesRow>) {
    this.sequence += 1;
    const created = {
      id: `5e5e5e5e-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`,
      status: 'draft',
      materialisedThrough: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...row,
    } as EventSeriesRow;
    this.rows.set(created.id, created);
    return created;
  }
  async update(id: string, patch: Partial<EventSeriesRow>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }
  async delete(id: string) {
    if (this.rows.get(id)?.status === 'draft') this.rows.delete(id);
  }
  async occurrencesOf(seriesId: string): Promise<EventRow[]> {
    return [...this.events.eventRows.values()]
      .filter((row) => row.seriesId === seriesId)
      .toSorted(
        (a, b) => (a.occurrenceStartsAt?.getTime() ?? 0) - (b.occurrenceStartsAt?.getTime() ?? 0),
      );
  }
  async dueForMaterialisation(before: Date) {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.status === 'active' &&
          (row.materialisedThrough === null || row.materialisedThrough < before),
      )
      .map((row) => row.id);
  }
}

function build(
  options: { config?: Record<string, unknown>; cutoffKeeps?: readonly string[] } = {},
) {
  const store = new FakeEventStore();
  const seriesStore = new FakeSeriesStore(store);
  const rbac = { can: vi.fn(async () => false) };
  const groups = {
    contextFor: vi.fn(async () => ({ status: 'approved', visibility: 'public' })),
    isActiveMember: vi.fn(async () => false),
  };
  const access = new EventAccess(
    store as never,
    rbac as never,
    groups as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  const publisher = fakeEvents();
  const audit = fakeAudit();
  const topics = { assign: vi.fn(async () => []), assignedTo: vi.fn(async () => [{ id: 't1' }]) };
  const events = {
    update: vi.fn(async (_actor: EventActor, id: string, patch: Record<string, unknown>) => {
      const row = await store.update(id, patch as Partial<EventRow>);
      return row as EventRow;
    }),
    cancel: vi.fn(async (_user: string, id: string, reason: string) => {
      if (options.cutoffKeeps?.includes(id)) {
        throw new EventRejectedError('not_cancellable', 'Too close to the start.');
      }
      return (await store.update(id, { status: 'cancelled', cancelReason: reason })) as EventRow;
    }),
  };
  const service = new EventSeriesService(
    fakeDataSource(),
    store as never,
    seriesStore as never,
    access,
    events as never,
    fakeConfig(options.config),
    { forLocation: vi.fn(async () => ({})) } as never,
    audit as never,
    publisher as never,
    topics as never,
    groups as never,
  );
  return { service, store, seriesStore, events, publisher, audit, topics, groups };
}

const draft = (store: FakeEventStore, overrides: Partial<EventRow> = {}) =>
  store.seed(
    eventRow({
      // Not the fakes' `EVENT` id, which `FakeEventStore.insert`'s sequence can reach.
      id: 'e1e1e1e1-0000-4000-8000-000000000001',
      startsAt: FIRST,
      timezone: 'Europe/Berlin',
      durationMin: 120,
      ...overrides,
    }),
  );

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof EventRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a rejection');
}

let world: ReturnType<typeof build>;
beforeEach(() => {
  world = build();
});

describe('setting the rule', () => {
  it('makes a draft the first occurrence, and previews the dates', async () => {
    const event = draft(world.store);
    const view = await world.service.setRule(ACTOR, event.id, {
      frequency: 'weekly',
      interval: 1,
      count: 4,
    });

    expect(view).toMatchObject({
      rrule: 'FREQ=WEEKLY;COUNT=4',
      status: 'draft',
      maxOccurrences: 4,
    });
    expect(view.preview.map((instant) => instant.toISOString())).toEqual([
      '2026-10-03T17:00:00.000Z',
      '2026-10-10T17:00:00.000Z',
      '2026-10-17T17:00:00.000Z',
      '2026-10-24T17:00:00.000Z',
    ]);
    expect(world.store.eventRows.get(event.id)).toMatchObject({
      seriesId: view.id,
      occurrenceStartsAt: FIRST,
    });
    expect(world.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'event.recurrence.set', entityType: 'event_series' }),
      expect.anything(),
    );
  });

  it('replaces a draft series’ rule rather than making a second series', async () => {
    const event = draft(world.store);
    const first = await world.service.setRule(ACTOR, event.id, {
      frequency: 'daily',
      interval: 1,
      count: 3,
    });
    world.store.eventRows.set(event.id, {
      ...world.store.eventRows.get(event.id)!,
      seriesId: first.id,
    });
    const second = await world.service.setRule(ACTOR, event.id, {
      frequency: 'custom',
      rrule: 'FREQ=MONTHLY;BYDAY=1SA;COUNT=6',
    });
    expect(second.id).toBe(first.id);
    expect(world.seriesStore.rows.size).toBe(1);
    expect(second.rrule).toBe('FREQ=MONTHLY;BYDAY=1SA;COUNT=6');
  });

  it('caps a rule with no end at event.recurrence_max_occurrences, and refuses a COUNT above it', async () => {
    const local = build({ config: { 'event.recurrence_max_occurrences': 10 } });
    const event = draft(local.store);
    expect(
      (await local.service.setRule(ACTOR, event.id, { frequency: 'daily', interval: 1 }))
        .maxOccurrences,
    ).toBe(10);
    expect(
      await reasonOf(async () =>
        local.service.setRule(ACTOR, event.id, { frequency: 'daily', interval: 1, count: 11 }),
      ),
    ).toBe('too_many');
  });

  it.each([
    ['a published event', { status: 'published' as const }, 'illegal_transition'],
    ['a Date Event', { type: 'date' as const }, 'invalid'],
    ['a Meetup Event', { type: 'meetup' as const }, 'invalid'],
    ['an event without a start', { startsAt: null }, 'incomplete'],
    ['an event without a zone', { timezone: null }, 'incomplete'],
  ])('refuses %s', async (_label, overrides, reason) => {
    const event = draft(world.store, overrides as Partial<EventRow>);
    expect(
      await reasonOf(async () =>
        world.service.setRule(ACTOR, event.id, { frequency: 'daily', interval: 1 }),
      ),
    ).toBe(reason);
  });

  it('refuses a rule that ends before it repeats, and one that is not a rule', async () => {
    const event = draft(world.store);
    expect(
      await reasonOf(async () =>
        world.service.setRule(ACTOR, event.id, { frequency: 'daily', interval: 1, count: 1 }),
      ),
    ).toBe('invalid');
    expect(
      await reasonOf(async () =>
        world.service.setRule(ACTOR, event.id, {
          frequency: 'daily',
          interval: 1,
          until: '2026-09-01T00:00:00Z',
        }),
      ),
    ).toBe('invalid');
    expect(
      await reasonOf(async () =>
        world.service.setRule(ACTOR, event.id, { frequency: 'custom', rrule: 'FREQ=MINUTELY' }),
      ),
    ).toBe('invalid');
  });

  it('answers a 404 to somebody who may not change the event', async () => {
    const event = draft(world.store);
    expect(
      await reasonOf(async () =>
        world.service.setRule({ ...ACTOR, userId: OUTSIDER }, event.id, {
          frequency: 'daily',
          interval: 1,
        }),
      ),
    ).toBe('not_found');
  });

  it('turns a draft series back into one event', async () => {
    const event = draft(world.store);
    const view = await world.service.setRule(ACTOR, event.id, {
      frequency: 'daily',
      interval: 1,
      count: 3,
    });
    await world.service.clearRule(ACTOR, event.id);
    expect(world.store.eventRows.get(event.id)).toMatchObject({
      seriesId: null,
      occurrenceStartsAt: null,
    });
    expect(world.seriesStore.rows.has(view.id)).toBe(false);
  });
});

async function publishedSeries(rule: Parameters<EventSeriesService['setRule']>[2], config = {}) {
  const local = build({ config });
  const event = draft(local.store);
  const view = await local.service.setRule(ACTOR, event.id, rule);
  const published = (await local.store.update(event.id, {
    status: 'published',
    publishedAt: NOW,
  }))!;
  await local.service.afterPublish(published, NOW);
  return { ...local, first: published, seriesId: view.id };
}

describe('materialising occurrences', () => {
  it('creates every date inside the horizon on publish, and nothing on a second run', async () => {
    const world2 = await publishedSeries(
      { frequency: 'weekly', interval: 1 },
      { 'event.recurrence_horizon_days': 30 },
    );
    const occurrences = await world2.seriesStore.occurrencesOf(world2.seriesId);
    // 3 Oct (the first) + 10, 17, 24 Oct; 31 Oct 19:00 CET is after NOW + 30 days (31 Oct 08:00Z).
    expect(occurrences.map((row) => row.occurrenceStartsAt?.toISOString())).toEqual([
      '2026-10-03T17:00:00.000Z',
      '2026-10-10T17:00:00.000Z',
      '2026-10-17T17:00:00.000Z',
      '2026-10-24T17:00:00.000Z',
    ]);
    expect(world2.seriesStore.rows.get(world2.seriesId)?.materialisedThrough?.toISOString()).toBe(
      '2026-10-31T08:00:00.000Z',
    );
    expect(world2.seriesStore.rows.get(world2.seriesId)).toMatchObject({ status: 'active' });

    expect(await world2.service.materialise(world2.seriesId, NOW)).toEqual([]);
    expect((await world2.seriesStore.occurrencesOf(world2.seriesId)).length).toBe(4);
    // A day later the window has moved past 31 October, and that date is created.
    expect(
      await world2.service.materialise(world2.seriesId, new Date(NOW.getTime() + DAY)),
    ).toHaveLength(1);
  });

  it('keeps the wall-clock time across the October DST change (EVT-8 acceptance)', async () => {
    const world2 = await publishedSeries(
      { frequency: 'weekly', interval: 1, count: 6 },
      { 'event.recurrence_horizon_days': 60 },
    );
    const occurrences = await world2.seriesStore.occurrencesOf(world2.seriesId);
    const berlin = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(occurrences.map((row) => berlin.format(row.startsAt!))).toEqual([
      '19:00',
      '19:00',
      '19:00',
      '19:00',
      '19:00',
      '19:00',
    ]);
    expect(occurrences.map((row) => row.startsAt!.getUTCHours())).toEqual([17, 17, 17, 17, 18, 18]);
  });

  it('copies the source’s fields, themes and hosts, publishes each date with its source, and carries topics', async () => {
    const world2 = await publishedSeries({ frequency: 'daily', interval: 1, count: 3 });
    const [, second] = await world2.seriesStore.occurrencesOf(world2.seriesId);
    expect(second).toMatchObject({
      status: 'published',
      title: world2.first.title,
      seriesId: world2.seriesId,
      seriesDetached: false,
      onlineMeetingId: null,
    });
    expect(world2.publisher.published).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: second!.id,
        seriesId: world2.seriesId,
        copiedFromEventId: world2.first.id,
      }),
    );
    expect(world2.topics.assign).toHaveBeenCalledWith('event', second!.id, ['t1']);
  });

  it('ends the series when the rule has nothing left', async () => {
    const world2 = await publishedSeries({ frequency: 'daily', interval: 1, count: 3 });
    expect(world2.seriesStore.rows.get(world2.seriesId)?.status).toBe('ended');
    expect(await world2.service.materialiseDue(NOW)).toBe(0);
  });

  it('never recreates a cancelled date, and skips a date already past', async () => {
    const world2 = await publishedSeries(
      { frequency: 'daily', interval: 1 },
      { 'event.recurrence_horizon_days': 5 },
    );
    const [, second] = await world2.seriesStore.occurrencesOf(world2.seriesId);
    await world2.store.update(second!.id, { status: 'cancelled' });
    await world2.store.delete((await world2.seriesStore.occurrencesOf(world2.seriesId))[2]!.id);

    // Ten days later: the deleted date (5 Oct) is past; nothing before today is created.
    const later = new Date(NOW.getTime() + 10 * DAY);
    const created = await world2.service.materialise(world2.seriesId, later);
    const starts = (await world2.seriesStore.occurrencesOf(world2.seriesId)).map((row) =>
      row.occurrenceStartsAt!.getTime(),
    );
    expect(created.length).toBeGreaterThan(0);
    expect(starts.filter((start) => start === second!.occurrenceStartsAt!.getTime())).toHaveLength(
      1,
    );
    expect(starts.some((start) => start === new Date('2026-10-05T17:00:00.000Z').getTime())).toBe(
      false,
    );
  });

  it('copies from the latest occurrence not edited on its own', () => {
    const at = (day: number) => new Date(FIRST.getTime() + day * DAY);
    const rows = [
      eventRow({ id: 'a', status: 'published', occurrenceStartsAt: at(0), title: 'Series v2' }),
      eventRow({
        id: 'b',
        status: 'published',
        occurrenceStartsAt: at(7),
        title: 'Special',
        seriesDetached: true,
      }),
      eventRow({ id: 'c', status: 'cancelled', occurrenceStartsAt: at(14), title: 'Off' }),
    ];
    expect(copySourceOf(rows)?.id).toBe('a');
    expect(copySourceOf([rows[1]!])?.id).toBe('b');
    expect(copySourceOf([rows[2]!])).toBeUndefined();
  });

  it('creates nothing while the group is not approved', async () => {
    const local = build();
    const event = draft(local.store, { groupId: 'bbbbbbbb-0000-4000-8000-000000000001' });
    local.groups.contextFor.mockResolvedValue({ status: 'approved', visibility: 'public' });
    const view = await local.service.setRule(ACTOR, event.id, {
      frequency: 'daily',
      interval: 1,
      count: 5,
    });
    local.groups.contextFor.mockResolvedValue({ status: 'suspended', visibility: 'public' });
    const published = (await local.store.update(event.id, { status: 'published' }))!;
    await local.service.afterPublish(published, NOW);
    expect((await local.seriesStore.occurrencesOf(view.id)).length).toBe(1);
  });
});

describe('edit series and cancel series', () => {
  it('edits every upcoming, non-detached occurrence with fromSeries, and refuses the rule’s fields', async () => {
    const world2 = await publishedSeries({ frequency: 'daily', interval: 1, count: 4 });
    const [first, second, third, fourth] = await world2.seriesStore.occurrencesOf(world2.seriesId);
    await world2.store.update(third!.id, { seriesDetached: true });
    const later = new Date(FIRST.getTime() + 60_000);

    await world2.service.updateSeries(ACTOR, second!.id, { title: 'Now with cake' }, later);
    const edited = world2.events.update.mock.calls.map((call) => call[1]);
    expect(edited).toEqual([second!.id, fourth!.id]);
    expect(edited).not.toContain(first!.id);
    expect(
      world2.events.update.mock.calls.every(
        (call) => ((call as unknown[])[3] as { fromSeries?: boolean }).fromSeries,
      ),
    ).toBe(true);

    const refusals = await Promise.all(
      [{ startsAt: NOW.toISOString() }, { timezone: 'UTC' }].map(async (patch) =>
        reasonOf(async () => world2.service.updateSeries(ACTOR, second!.id, patch)),
      ),
    );
    expect(refusals).toEqual(['invalid', 'invalid']);
  });

  it('stops the rule, cancels upcoming dates, and keeps and reports one inside the cutoff', async () => {
    const local = build();
    const event = draft(local.store);
    const view = await local.service.setRule(ACTOR, event.id, {
      frequency: 'daily',
      interval: 1,
      count: 4,
    });
    const published = (await local.store.update(event.id, { status: 'published' }))!;
    await local.service.afterPublish(published, NOW);
    const [first, second, third, fourth] = await local.seriesStore.occurrencesOf(view.id);
    const keeping = build({ cutoffKeeps: [first!.id] });
    // Reuse the populated stores with a service whose cancel keeps the first date.
    const service = new EventSeriesService(
      fakeDataSource(),
      local.store as never,
      local.seriesStore as never,
      new EventAccess(
        local.store as never,
        { can: vi.fn(async () => false) } as never,
        local.groups as never,
        {} as never,
        { isAccepted: async () => false, isLive: async () => false } as never,
        { isOn: async () => false } as never,
      ),
      keeping.events as never,
      fakeConfig(),
      { forLocation: vi.fn(async () => ({})) } as never,
      fakeAudit() as never,
      fakeEvents() as never,
      local.topics as never,
      local.groups as never,
    );
    keeping.events.cancel.mockImplementation(async (_user: string, id: string, reason: string) => {
      if (id === first!.id) throw new EventRejectedError('not_cancellable', 'Too close.');
      return (await local.store.update(id, { status: 'cancelled', cancelReason: reason }))!;
    });

    const result = await service.cancelSeries(ORGANIZER, second!.id, 'Venue closed', NOW);
    expect(result).toEqual({ cancelled: [second!.id, third!.id, fourth!.id], kept: [first!.id] });
    expect(local.seriesStore.rows.get(view.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Venue closed',
    });
    expect(await service.materialise(view.id, NOW)).toEqual([]);
  });

  it('refuses to cancel a draft series or an event that does not repeat', async () => {
    const event = draft(world.store);
    expect(await reasonOf(async () => world.service.cancelSeries(ORGANIZER, event.id, 'x'))).toBe(
      'invalid',
    );
    await world.service.setRule(ACTOR, event.id, { frequency: 'daily', interval: 1, count: 3 });
    expect(await reasonOf(async () => world.service.cancelSeries(ORGANIZER, event.id, 'x'))).toBe(
      'illegal_transition',
    );
    expect(await reasonOf(async () => world.service.cancelSeries(ORGANIZER, event.id, '  '))).toBe(
      'invalid',
    );
  });

  it('shows a viewer who may not edit only the published dates', async () => {
    const world2 = await publishedSeries({ frequency: 'daily', interval: 1, count: 3 });
    const view = await world2.service.viewFor(null, world2.first.id);
    expect(view.occurrences).toHaveLength(3);
    expect(view.preview).toEqual([]);
  });
});
