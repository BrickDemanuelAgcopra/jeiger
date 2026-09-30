/**
 * P43's fifth acceptance criterion — **index update** (`event_index`, PDD §11).
 *
 * Two halves:
 *
 * 1. **What goes in.** `EventSearchContributor.load` answers a document for a
 *    published, upcoming, public event and `null` — delete — for a draft, a
 *    cancelled or archived event, one that has ended, a Date or Elite-only event,
 *    and one whose group is private or no longer approved.
 * 2. **What wakes the indexer.** Publish, a live edit and a cancel each emit the
 *    domain event `SearchCdcConsumer` subscribes to for `event` — asserted both
 *    on `EventEvents` and on the consumer's subscriptions, so a renamed event on
 *    either side fails here.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventEvents } from '../../../src/modules/event/event.events.js';
import {
  EventSearchContributor,
  localMinutes,
} from '../../../src/modules/event/search/event-search.contributor.js';
import { SearchCdcConsumer } from '../../../src/modules/search/cdc/search-cdc.consumer.js';
import { NetworkEventRules } from '../../../src/modules/event/network/network-event-rules.js';
import { EVENT, eventRow, FakeEventStore, GROUP } from './support/event-fakes.js';

const HOUR = 3_600_000;

/** A CDC consumer whose one collaborator is a spy — P87a's two subscriptions. */
function spyingConsumer() {
  const reindex = vi.fn(async (_index: string, _envelope: unknown) => undefined);
  const instance = Object.create(SearchCdcConsumer.prototype) as SearchCdcConsumer;
  (instance as unknown as { reindexSubject: typeof reindex }).reindexSubject = reindex;
  (instance as unknown as { logger: { warn: () => void } }).logger = { warn: vi.fn() };
  return { instance, reindex };
}

function build(
  store: FakeEventStore,
  group?: { status: string; visibility: string },
  promotions?: { promotedIds: (type: string, ids: readonly string[]) => Promise<Set<string>> },
  network?: {
    status: string;
    groups: Record<string, { status: string; visibility: string }>;
  },
) {
  const registry = { register: vi.fn() };
  const topics = { assignedToMany: vi.fn(async () => new Map()) };
  const categories = { get: vi.fn() };
  const locations = { ancestors: vi.fn(async () => []) };
  const groups = {
    contextsFor: vi.fn(
      async (ids: readonly string[]) =>
        new Map(
          ids.flatMap((id) => {
            const context = network?.groups[id] ?? group;
            return context === undefined
              ? []
              : [[id, { ...context, name: 'g', slug: 'g' }] as const];
          }),
        ),
    ),
  };
  // P100b: the real rules, over a network port that knows one network.
  const networks = new NetworkEventRules(
    { can: vi.fn(async () => false) } as never,
    {
      contextsFor: vi.fn(
        async (ids: readonly string[]) =>
          new Map(
            network === undefined
              ? []
              : ids.map((id) => [id, { status: network.status, name: 'n' }]),
          ),
      ),
    } as never,
    groups as never,
  );
  const contributor = new EventSearchContributor(
    registry as never,
    store as never,
    topics as never,
    categories as never,
    locations as never,
    groups as never,
    networks,
    promotions as never,
  );
  return { contributor, registry, groups, topics };
}

const live = (overrides = {}) =>
  eventRow({ status: 'published', publishedAt: new Date(), ...overrides });

describe('what enters event_index', () => {
  it('claims the event index', () => {
    const { contributor, registry } = build(new FakeEventStore());
    contributor.onModuleInit();
    expect(registry.register).toHaveBeenCalledWith(expect.objectContaining({ index: 'event' }));
  });

  it('indexes a published, upcoming, standalone event with its event fields', async () => {
    const store = new FakeEventStore();
    const startsAt = new Date('2030-06-01T17:30:00.000Z');
    store.seed(live({ startsAt, durationMin: 90, timezone: 'Europe/Berlin', format: 'hybrid' }));
    const { contributor } = build(store);

    const [document] = await contributor.load([EVENT], new Date('2030-05-01T00:00:00.000Z'));

    expect(document).toMatchObject({
      id: EVENT,
      entityType: 'event',
      searchable: true,
      name: 'Tuesday bake-off',
      startsAt: '2030-06-01T17:30:00.000Z',
      endsAt: '2030-06-01T19:00:00.000Z',
      // 19:30 in Berlin, summer time.
      startsAtLocalMinutes: 19 * 60 + 30,
      format: 'hybrid',
      groupId: null,
    });
  });

  it.each([
    ['a draft', { status: 'draft', publishedAt: null }],
    ['a cancelled event', { status: 'cancelled', cancelledAt: new Date(), cancelReason: 'x' }],
    ['an archived event', { status: 'archived', archivedFromStatus: 'published' }],
    ['a Date Event', { type: 'date' }],
    ['an Elite-only event', { type: 'elite_only' }],
    ['an event that has ended', { startsAt: new Date(Date.now() - 5 * HOUR), durationMin: 60 }],
  ])('deletes %s', async (_label, overrides) => {
    const store = new FakeEventStore();
    store.seed(live(overrides));
    const { contributor } = build(store);
    expect(await contributor.load([EVENT])).toEqual([null]);
  });

  it('deletes an event in a private group, and in a group that is no longer approved', async () => {
    const privateStore = new FakeEventStore();
    privateStore.seed(live({ groupId: GROUP }));
    expect(
      await build(privateStore, { status: 'approved', visibility: 'private' }).contributor.load([
        EVENT,
      ]),
    ).toEqual([null]);

    const suspendedStore = new FakeEventStore();
    suspendedStore.seed(live({ groupId: GROUP }));
    expect(
      await build(suspendedStore, { status: 'suspended', visibility: 'public' }).contributor.load([
        EVENT,
      ]),
    ).toEqual([null]);
  });

  it('indexes an event in an approved public group', async () => {
    const store = new FakeEventStore();
    store.seed(live({ groupId: GROUP }));
    const [document] = await build(store, {
      status: 'approved',
      visibility: 'public',
    }).contributor.load([EVENT]);
    expect(document).toMatchObject({ groupId: GROUP });
  });

  it('indexes a network event exactly when one of its groups is public and the network approved (P100b)', async () => {
    const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
    const seedNetworkEvent = (store: FakeEventStore) =>
      store.seed(
        eventRow({
          type: 'network',
          status: 'published',
          publishedAt: new Date(),
          groupId: GROUP,
          networkId: 'dddddddd-0000-4000-8000-000000000001',
          networkGroupIds: [GROUP, OTHER],
        }),
      );
    const privateGroup = { status: 'approved', visibility: 'private' };
    const publicGroup = { status: 'approved', visibility: 'public' };

    // The home group is private and the other public: somebody can see it anywhere.
    const oneOpen = new FakeEventStore();
    seedNetworkEvent(oneOpen);
    const opened = build(oneOpen, undefined, undefined, {
      status: 'approved',
      groups: { [GROUP]: privateGroup, [OTHER]: publicGroup },
    });
    expect((await opened.contributor.load([EVENT]))[0]).not.toBeNull();

    // Both private: members only, so never a directory entry.
    const closed = new FakeEventStore();
    seedNetworkEvent(closed);
    const allPrivate = build(closed, undefined, undefined, {
      status: 'approved',
      groups: { [GROUP]: privateGroup, [OTHER]: privateGroup },
    });
    expect(await allPrivate.contributor.load([EVENT])).toEqual([null]);

    // A suspended network hides even an open one.
    const suspended = new FakeEventStore();
    seedNetworkEvent(suspended);
    const off = build(suspended, undefined, undefined, {
      status: 'suspended',
      groups: { [GROUP]: publicGroup, [OTHER]: publicGroup },
    });
    expect(await off.contributor.load([EVENT])).toEqual([null]);
  });

  it('answers in the order asked, with null for an unknown id, and batches the group read', async () => {
    const store = new FakeEventStore();
    store.seed(live({ groupId: GROUP }));
    const { contributor, groups } = build(store, { status: 'approved', visibility: 'public' });

    const documents = await contributor.load(['eeeeeeee-0000-4000-8000-00000000ffff', EVENT]);
    expect(documents[0]).toBeNull();
    expect(documents[1]).toMatchObject({ id: EVENT });
    expect(groups.contextsFor).toHaveBeenCalledTimes(1);
  });

  it('computes the local start in the event’s own zone, and nothing for an unknown zone', () => {
    const instant = new Date('2030-01-15T23:30:00.000Z');
    expect(localMinutes(instant, 'Asia/Tokyo')).toBe(8 * 60 + 30);
    expect(localMinutes(instant, null)).toBeNull();
    expect(localMinutes(instant, 'Nowhere/Else')).toBeNull();
  });
});

describe('what a document carries', () => {
  it('fills place, category and topics, and tolerates a lookup that fails', async () => {
    const store = new FakeEventStore();
    const located = 'eeeeeeee-0000-4000-8000-000000000002';
    store.seed(live({ locationId: 'city-1', categoryId: 'cat-1' }));
    store.seed(live({ id: located, locationId: 'gone', categoryId: 'gone' }));

    const registry = { register: vi.fn() };
    const contributor = new EventSearchContributor(
      registry as never,
      store as never,
      {
        assignedToMany: vi.fn(async () => new Map([[EVENT, [{ id: 't1', name: 'Baking' }]]])),
      } as never,
      {
        get: vi.fn(async (id: string) => {
          if (id === 'gone') throw new Error('no such category');
          return { id, slug: 'bakeries', name: 'Bakeries' };
        }),
      } as never,
      {
        ancestors: vi.fn(async (id: string) => {
          if (id === 'gone') throw new Error('no such place');
          return [
            { id: 'de', kind: 'country', code: 'DE', name: 'Germany' },
            { id, kind: 'city', code: null, name: 'Berlin' },
          ];
        }),
      } as never,
      { contextsFor: vi.fn(async () => new Map()) } as never,
      { audiencesOf: vi.fn(async () => new Map()) } as never,
    );

    const [first, second] = await contributor.load([EVENT, located]);
    expect(first).toMatchObject({
      keywords: ['Baking'],
      topicIds: ['t1'],
      categorySlugs: ['bakeries'],
      locationPath: ['de', 'city-1'],
      region: 'DE',
      city: 'Berlin',
    });
    expect(second).toMatchObject({
      keywords: [],
      categoryIds: [],
      locationPath: ['gone'],
      region: null,
      city: null,
    });
  });

  it('answers nothing for no ids, and walks the table in pages for a full reindex', async () => {
    const store = new FakeEventStore();
    store.seed(live());
    store.seed(live({ id: 'eeeeeeee-0000-4000-8000-000000000002' }));
    const { contributor, registry } = build(store);
    expect(await contributor.load([])).toEqual([]);

    contributor.onModuleInit();
    const claim = registry.register.mock.calls[0]?.[0] as {
      scan: (
        cursor: string | null,
        size: number,
      ) => Promise<{ ids: string[]; cursor: string | null }>;
      load: (ids: string[]) => Promise<unknown[]>;
    };
    const firstPage = await claim.scan(null, 1);
    expect(firstPage.ids).toHaveLength(1);
    expect(firstPage.cursor).toBe(firstPage.ids[0]);
    const lastPage = await claim.scan(firstPage.cursor, 5);
    expect(lastPage).toMatchObject({ cursor: null });
    expect(await claim.load([EVENT])).toHaveLength(1);
  });

  it('deletes an event whose start or duration is missing', async () => {
    const store = new FakeEventStore();
    store.seed(live({ durationMin: null }));
    expect(await build(store).contributor.load([EVENT])).toEqual([null]);
  });
});

describe('what wakes the indexer', () => {
  it('publishes event.published, event.updated and event.cancelled with the event as subject', async () => {
    const publisher = { publish: vi.fn(async (_envelope: unknown) => undefined) };
    const events = new EventEvents(publisher as never);

    await events.published({ eventId: EVENT, actorId: 'u1', groupId: null });
    await events.updated({ eventId: EVENT, actorId: 'u1', change: 'schedule' });
    await events.cancelled({ eventId: EVENT, actorId: null });

    expect(publisher.publish.mock.calls.map(([call]) => (call as { name: string }).name)).toEqual([
      'event.published',
      'event.updated',
      'event.cancelled',
    ]);
    for (const [call] of publisher.publish.mock.calls) {
      expect(call).toMatchObject({ subject: { type: 'event', id: EVENT } });
    }
  });

  it('never throws when the bus is down — the write is already committed', async () => {
    const events = new EventEvents({
      publish: vi.fn(async () => Promise.reject(new Error('redis'))),
    } as never);
    await expect(events.published({ eventId: EVENT, actorId: null })).resolves.toBeUndefined();
  });

  it('is subscribed to all three by the CDC consumer, each reindexing `event`', async () => {
    const reindex = vi.fn(async (_index: string, _envelope: unknown) => undefined);
    const consumer = Object.create(SearchCdcConsumer.prototype) as SearchCdcConsumer;
    (consumer as unknown as { reindexSubject: typeof reindex }).reindexSubject = reindex;

    const envelope = { subject: { type: 'event', id: EVENT } } as never;
    await consumer.onEventPublished(envelope);
    await consumer.onEventUpdated(envelope);
    await consumer.onEventCancelled(envelope);

    expect(reindex.mock.calls.map(([index]) => index)).toEqual(['event', 'event', 'event']);
  });
  /*
   * P87a · `EVT-10`. `featured` is `SRCH-4`'s `sponsorship` signal, and an
   * Event Boost is the second thing that means it. Asked of the ads module,
   * because this one may not read `ad_campaigns`.
   */
  describe('featured — a running Event Boost', () => {
    it('marks a boosted event and leaves every other one alone', async () => {
      const other = '00000000-0000-4000-8000-0000000000ff';
      const store = new FakeEventStore();
      store.seed(live());
      store.seed(live({ id: other }));
      const promotions = {
        promotedIds: vi.fn(async () => new Set([EVENT])),
      };
      const { contributor } = build(store, undefined, promotions);

      const [first, second] = await contributor.load([EVENT, other]);
      expect(first?.featured).toBe(true);
      expect(second?.featured).toBe(false);
      expect(promotions.promotedIds).toHaveBeenCalledWith(
        'event',
        [EVENT, other],
        expect.any(Date),
      );
    });

    /*
     * The port is `@Optional()`: `api-indexer` may be a composition root with
     * no ads module, and an event with no advertising is simply not featured —
     * never a document that fails to build.
     */
    it('indexes the event with no ads module at all', async () => {
      const store = new FakeEventStore();
      store.seed(live());
      const { contributor } = build(store);
      const [document] = await contributor.load([EVENT]);
      expect(document?.featured).toBe(false);
      expect(document?.id).toBe(EVENT);
    });
  });

  /*
   * Both ends of a boost's life reindex the event: `approved` sets `featured`,
   * and `completed`, `cancelled` or `suspended` clear it. An auction campaign
   * is skipped — bidding buys a slot, not a ranking.
   */
  describe('a campaign change reindexes what it promotes', () => {
    it('reindexes the promoted event', async () => {
      const { instance, reindex } = spyingConsumer();
      await instance.onAdCampaignUpdated({
        id: 'e1',
        name: 'ad_campaign.updated',
        subject: { type: 'ad_campaign', id: 'c1' },
        payload: {
          kind: 'event_boost',
          subjectType: 'event',
          subjectId: EVENT,
          change: 'approved',
        },
      } as never);
      expect(reindex).toHaveBeenCalledWith(
        'event',
        expect.objectContaining({ subject: { type: 'event', id: EVENT } }),
      );
    });

    it('skips an auction campaign and a payload naming no subject', async () => {
      const { instance, reindex } = spyingConsumer();
      await instance.onAdCampaignUpdated({
        id: 'e2',
        name: 'ad_campaign.updated',
        subject: { type: 'ad_campaign', id: 'c2' },
        payload: { kind: 'auction', subjectType: 'event', subjectId: EVENT, change: 'paused' },
      } as never);
      await instance.onAdCampaignUpdated({
        id: 'e3',
        name: 'ad_campaign.updated',
        subject: { type: 'ad_campaign', id: 'c3' },
        payload: { kind: 'event_boost', change: 'approved' },
      } as never);
      expect(reindex).not.toHaveBeenCalled();
    });
  });
});
