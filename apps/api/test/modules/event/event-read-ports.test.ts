/**
 * The event module's read ports for other modules: the public Events API
 * source, the group-signal contributor, the venue-booking facts, the
 * share-a-date facts, the config context resolved from a location, and the
 * search affinity contributor. Each is a narrow projection; what is asserted
 * is what it hides, what it counts and how it fails.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventBookingsProvider } from '../../../src/modules/event/bookings/event-bookings.provider.js';
import { EventConfigContext } from '../../../src/modules/event/lifecycle/event-config-context.js';
import { PublicEventsSource } from '../../../src/modules/event/public-api/public-events.source.js';
import { EventAffinityContributor } from '../../../src/modules/event/search/event-affinity.contributor.js';
import { EventDateFactsProvider } from '../../../src/modules/event/share/event-date-facts.provider.js';
import { EventGroupSignalContributor } from '../../../src/modules/event/signals/event-group-signal.contributor.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000e501';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000e501';
const NOW = new Date('2026-09-20T12:00:00.000Z');

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: EVENT,
    type: 'meetup',
    status: 'published',
    state: null,
    title: 'Pottery evening',
    description: 'Clay.',
    startsAt: NOW,
    durationMin: 120,
    timezone: 'Europe/London',
    format: 'in_person',
    isPaid: false,
    venueBusinessId: null,
    locationId: null,
    address: '1 High St',
    categoryId: null,
    groupId: null,
    seriesId: null,
    currency: 'GBP',
    estimatedCostMinor: null,
    publishedAt: NOW,
    updatedAt: NOW,
    organizerUserId: ORGANIZER,
    ...overrides,
  };
}

function publicSource(
  rows: Record<string, unknown>[],
  visible: (id: string) => boolean = () => true,
) {
  const store = {
    findById: vi.fn(async (id: string) => rows.find((row) => row['id'] === id)),
    publicPage: vi.fn(async () => rows),
  };
  const access = {
    canView: vi.fn(async (_viewer: unknown, row: { id: string }) => visible(row.id)),
  };
  return { subject: new PublicEventsSource(store as never, access as never), store };
}

describe('PublicEventsSource', () => {
  it('answers a published or cancelled event anybody may see, and null otherwise', async () => {
    const paid = eventRow({ estimatedCostMinor: '1500', startsAt: null, publishedAt: null });
    expect(await publicSource([paid]).subject.get(EVENT)).toMatchObject({
      id: EVENT,
      estimatedCostMinor: 1_500,
      startsAt: null,
      publishedAt: null,
    });
    expect(await publicSource([eventRow({ status: 'draft' })]).subject.get(EVENT)).toBeNull();
    expect(await publicSource([]).subject.get(EVENT)).toBeNull();
    expect(await publicSource([eventRow()], () => false).subject.get(EVENT)).toBeNull();
  });

  it('pages one past the limit, hides what a stranger may not see, and ends the cursor', async () => {
    const rows = [eventRow({ id: 'a' }), eventRow({ id: 'b' }), eventRow({ id: 'c' })];
    const h = publicSource(rows, (id) => id !== 'b');
    const page = await h.subject.list({ after: null, limit: 2 } as never);
    expect(page.items.map((e) => e.id)).toEqual(['a']);
    expect(page.nextAfter).toBe('b');
    expect(h.store.publicPage).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 3, statuses: ['published', 'cancelled'] }),
    );
    const last = await publicSource([eventRow({ id: 'a' })]).subject.list({
      after: 'x',
      limit: 2,
    } as never);
    expect(last.nextAfter).toBeNull();
  });
});

function signalContributor(queries: unknown[][], aggregates = new Map<string, unknown>()) {
  const dataSource = { query: vi.fn() };
  for (const rows of queries) dataSource.query.mockResolvedValueOnce(rows);
  const registry = { register: vi.fn() };
  const config = { get: vi.fn(async () => 5) };
  const lookup = { aggregatesFor: vi.fn(async () => aggregates) };
  const subject = new EventGroupSignalContributor(
    registry as never,
    dataSource as never,
    config as never,
    lookup as never,
  );
  return { subject, registry, dataSource, lookup };
}

describe('EventGroupSignalContributor', () => {
  it('registers and counts a group’s events, zero when nothing comes back', async () => {
    const h = signalContributor([[{ upcoming: 2, past: 3, cancelled: 1 }], []]);
    h.subject.onModuleInit();
    expect(h.registry.register).toHaveBeenCalledWith(h.subject);
    expect(await h.subject.groupSignals('g', NOW)).toEqual({
      eventsUpcoming: 2,
      eventsPast: 3,
      eventsCancelled: 1,
    });
    expect(await h.subject.groupSignals('g', NOW)).toEqual({
      eventsUpcoming: 0,
      eventsPast: 0,
      eventsCancelled: 0,
    });
  });

  it('weights displayed ratings by review count and skips hidden or unrated ones', async () => {
    const h = signalContributor(
      [[{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }], [{ count: 1 }]],
      new Map([
        ['e1', { displayed: true, rating: 4, reviewCount: 10 }],
        ['e2', { displayed: false, rating: 5, reviewCount: 3 }],
        ['e3', { displayed: true, rating: null, reviewCount: 0 }],
      ]),
    );
    expect(await h.subject.organizerSignals(ORGANIZER, NOW, NOW)).toEqual({
      eventsHeld: 3,
      eventsCancelled: 1,
      ratingFractionSum: 8,
      ratingCount: 10,
    });
  });

  it('asks for no ratings when nothing was held', async () => {
    const h = signalContributor([[], []]);
    expect(await h.subject.organizerSignals(ORGANIZER, NOW, NOW)).toEqual({
      eventsHeld: 0,
      eventsCancelled: 0,
      ratingFractionSum: 0,
      ratingCount: 0,
    });
    expect(h.lookup.aggregatesFor).not.toHaveBeenCalled();
  });

  it('lists organizers', async () => {
    const h = signalContributor([[{ organizer_user_id: 'o1' }, { organizer_user_id: 'o2' }]]);
    expect(await h.subject.organizerIds()).toEqual(['o1', 'o2']);
  });
});

function bookingsProvider(row: Record<string, unknown> | undefined, participants: unknown[] = []) {
  const store = {
    findById: vi.fn(async () => row),
    participantsFor: vi.fn(async () => participants),
    themesFor: vi.fn(async () => ['p1']),
    findMany: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, { title: `T-${id}` }]))),
  };
  return new EventBookingsProvider(store as never);
}

describe('EventBookingsProvider', () => {
  it('counts the party without the organizer twice or anybody who said no', async () => {
    const facts = await bookingsProvider(eventRow(), [
      { userId: ORGANIZER, status: 'Accepted' },
      { userId: 'guest', status: 'Accepted' },
      { userId: null, status: 'Invited' },
      { userId: 'no', status: 'Rejected' },
    ]).factsFor(EVENT);
    expect(facts).toMatchObject({ partySize: 3, themeProductIds: ['p1'] });
    expect(await bookingsProvider(undefined).factsFor(EVENT)).toBeUndefined();
  });

  it('reads titles for unique ids, and nothing for none', async () => {
    expect((await bookingsProvider(eventRow()).titlesFor([])).size).toBe(0);
    expect(await bookingsProvider(eventRow()).titlesFor(['a', 'a', 'b'])).toEqual(
      new Map([
        ['a', 'T-a'],
        ['b', 'T-b'],
      ]),
    );
  });
});

function dateFactsProvider(row: Record<string, unknown> | undefined) {
  const store = {
    findById: vi.fn(async () => row),
    participantsFor: vi.fn(async () => [
      { userId: 'u1', name: 'Ann', status: 'Accepted' },
      { userId: null, name: 'Guest', status: 'Invited' },
    ]),
  };
  const venues = { placeOf: vi.fn(async () => ({ name: 'Cafe' })) };
  return { subject: new EventDateFactsProvider(store as never, venues as never), venues };
}

describe('EventDateFactsProvider', () => {
  it('shares only account holders, and the venue when there is one', async () => {
    const plain = dateFactsProvider(eventRow());
    const facts = await plain.subject.factsFor(EVENT);
    expect(facts).toMatchObject({
      participants: [{ userId: 'u1', name: 'Ann', status: 'Accepted' }],
      online: false,
      venue: null,
    });
    expect(plain.venues.placeOf).not.toHaveBeenCalled();

    const atVenue = dateFactsProvider(eventRow({ venueBusinessId: 'b', format: 'online' }));
    expect(await atVenue.subject.factsFor(EVENT)).toMatchObject({
      online: true,
      venue: { name: 'Cafe' },
    });
    expect(await dateFactsProvider(undefined).subject.factsFor(EVENT)).toBeUndefined();
  });

  it('reads a venue that answers nothing as none', async () => {
    const h = dateFactsProvider(eventRow({ venueBusinessId: 'b' }));
    h.venues.placeOf.mockResolvedValueOnce(undefined as never);
    expect((await h.subject.factsFor(EVENT))?.venue).toBeNull();
  });
});

function configContext(ancestors: unknown) {
  const locations = {
    ancestors: vi.fn(async () => {
      if (ancestors instanceof Error) throw ancestors;
      return ancestors;
    }),
  };
  return new EventConfigContext(locations as never);
}

describe('EventConfigContext', () => {
  it('resolves the country of a location, or nothing', async () => {
    expect(await configContext([]).forLocation(null)).toEqual({});
    expect(
      await configContext([
        { kind: 'city', code: null },
        { kind: 'country', code: 'GB' },
      ]).forLocation('l'),
    ).toEqual({ region: 'GB' });
    expect(await configContext([{ kind: 'country', code: null }]).forLocation('l')).toEqual({});
    expect(await configContext([{ kind: 'city', code: 'X' }]).forLocation('l')).toEqual({});
    expect(await configContext(new Error('geo down')).forLocation('l')).toEqual({});
  });
});

function affinityContributor(participated: string[], attending: string[]) {
  const affinity = { register: vi.fn() };
  const attendance = { eventIdsFor: vi.fn(async () => attending) };
  const store = { participatedEventIds: vi.fn(async () => participated) };
  const topics = {
    assignedToMany: vi.fn(
      async (_type: string, ids: string[]) =>
        new Map(ids.map((id) => [id, [{ id: `topic-${id === 'b' ? 'a' : id}` }]])),
    ),
  };
  const subject = new EventAffinityContributor(
    affinity as never,
    attendance as never,
    store as never,
    topics as never,
  );
  return { subject, affinity, topics };
}

describe('EventAffinityContributor', () => {
  it('registers a contributor that answers topics and never categories', async () => {
    const h = affinityContributor(['a', 'b'], ['b', 'c']);
    h.subject.onModuleInit();
    const registered = h.affinity.register.mock.calls[0]?.[0] as {
      name: string;
      affinityOf: (userId: string) => Promise<unknown>;
    };
    expect(registered.name).toBe('event');
    expect(await registered.affinityOf('u')).toEqual({
      categoryIds: [],
      topicIds: ['topic-a', 'topic-c'],
    });
  });

  it('asks nothing of topics for somebody with no events', async () => {
    const h = affinityContributor([], []);
    expect(await h.subject.affinityOf('u')).toEqual({ categoryIds: [], topicIds: [] });
    expect(h.topics.assignedToMany).not.toHaveBeenCalled();
  });
});
