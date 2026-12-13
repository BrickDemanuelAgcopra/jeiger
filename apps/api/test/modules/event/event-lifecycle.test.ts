/**
 * The event aggregate's lifecycle, and two of P43's acceptance criteria:
 * **theme max** and **a draft from a product carries its theme** (`EVT-1`,
 * `EVT-2`, `EVT-3`, `EVT-5`; PDD §7 step 5, §8.1).
 *
 * Built over the real `EventService` and the real `EventAccess`, with fakes for
 * the stores and the other modules' ports, because every rule here is either a
 * refusal the service makes or a row it writes. What each block pins:
 *
 * - **Draft conversion** writes the draft's themes, venue, currency and product
 *   provenance, stamps the draft, and a lost race makes no second event.
 * - **EVT-2**: a Date Event cannot join a group; a group event needs an approved
 *   group and `permission.event.create` there.
 * - **Themes**: at `event.max_theme_products` one more is refused, a duplicate
 *   is refused, a product that is no longer public is refused.
 * - **Publication**: incompleteness, lead time, the transitions, and the three
 *   domain events.
 * - **Cancel, archive, restore, delete, copy**: each rule the service states.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProductRejectedError } from '../../../src/modules/business/products/product.service.js';
import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { EventOnlineRules } from '../../../src/modules/event/online/event-online-rules.js';
import { NetworkEventRules } from '../../../src/modules/event/network/network-event-rules.js';
import {
  COMMUNITY_MANAGE_PERMISSION,
  OfficialEventRules,
} from '../../../src/modules/event/official/official-event-rules.js';
import {
  assertComplete,
  EventService,
  hasEnded,
  isTimeZone,
  type EventActor,
} from '../../../src/modules/event/lifecycle/event.service.js';
import {
  BUSINESS,
  EVENT,
  eventRow,
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  fakeEvents,
  FakeEventStore,
  GROUP,
  MEMBER,
  ORGANIZER,
  OUTSIDER,
  PRODUCT,
} from './support/event-fakes.js';

const HOUR = 3_600_000;
const DRAFT = 'abababab-0000-4000-8000-000000000001';

const ACTOR: EventActor = {
  userId: ORGANIZER,
  entitlement: { userId: ORGANIZER, audience: 'organizer' },
};

interface Options {
  readonly matchRefusal?: 'not_a_match' | 'no_match_check' | 'not_an_account';
  readonly config?: Record<string, unknown>;
  readonly permissions?: Record<string, boolean>;
  readonly group?: { status: string; visibility: string } | undefined;
  readonly members?: readonly string[];
  readonly unavailableProducts?: readonly string[];
  readonly eligibleVenues?: readonly string[];
  /** P44: when set, `venue.book` is refused with this pipeline reason. */
  readonly venueBookDenied?: string;
  readonly draft?: Record<string, unknown>;
  readonly markConverted?: boolean;
  readonly locations?: { ancestors: unknown; get: unknown };
  /** P88c: the accounts holding `permission.community.manage`. Overrides `permissions` for it. */
  readonly staff?: readonly string[];
  /** P88c: the feature keys whose flags resolve off. */
  readonly flagsOff?: readonly string[];
  /** P100b: the network a network event names, and the groups active in it. */
  readonly network?: { status: string; activeGroupIds: readonly string[] };
  /** P100b: members per group, for a network event's announcement. */
  readonly membersByGroup?: Record<string, readonly string[]>;
}

function build(store: FakeEventStore, options: Options = {}) {
  const audit = fakeAudit();
  const events = fakeEvents();
  const rbac = {
    can: vi.fn(async (user: string, permission: string) =>
      permission === COMMUNITY_MANAGE_PERMISSION && options.staff !== undefined
        ? options.staff.includes(user)
        : (options.permissions?.[permission] ?? false),
    ),
  };
  const flags = {
    allowsFeature: vi.fn(async (featureKey: string) => !options.flagsOff?.includes(featureKey)),
  };
  const groups = {
    contextFor: vi.fn(async () =>
      options.group === undefined
        ? undefined
        : { ...options.group, name: 'Tuesday Bakers', slug: 'bakers' },
    ),
    contextsFor: vi.fn(
      async (ids: readonly string[]) =>
        new Map(
          options.group === undefined
            ? []
            : ids.map((id) => [id, { ...options.group, name: 'Tuesday Bakers', slug: 'bakers' }]),
        ),
    ),
    activeMemberIds: vi.fn(
      async (groupId: string) => options.membersByGroup?.[groupId] ?? options.members ?? [],
    ),
    isActiveMember: vi.fn(async () => false),
  };
  const networks = {
    contextFor: vi.fn(async () =>
      options.network === undefined
        ? undefined
        : { status: options.network.status, name: 'Harbour Clubs' },
    ),
    contextsFor: vi.fn(async () => new Map()),
    activeGroupIds: vi.fn(async () => options.network?.activeGroupIds ?? []),
  };
  const networkRules = new NetworkEventRules(rbac as never, networks as never, groups as never);
  const capabilities = {
    assertAttributes: vi.fn(async () => undefined),
    assertVenueBooking: vi.fn(async () => {
      if (options.venueBookDenied !== undefined) {
        throw new EventRejectedError('capability', 'You do not have access to this capability.', {
          featureKey: 'venue.book',
          reason: options.venueBookDenied,
        });
      }
    }),
  };
  // P69. `date_event.require_match` at conversion, and the invitee's name.
  const matches = {
    decide: vi.fn(async () =>
      options.matchRefusal === undefined
        ? { allowed: true }
        : { allowed: false, reason: options.matchRefusal },
    ),
  };
  const names = { displayNamesOf: vi.fn(async () => new Map([[MEMBER, 'Sam']])) };
  const drafts = {
    openForConversion: vi.fn(async () => {
      if (options.draft === undefined) throw new EventRejectedError('not_found', 'No such draft.');
      return options.draft;
    }),
  };
  const draftStore = {
    markConverted: vi.fn(async () => options.markConverted ?? true),
    // TASK-294: no Create Event press here named a combination.
    fromVariantOf: vi.fn(async () => null),
  };
  const products = {
    getPublic: vi.fn(async (id: string) => {
      if (options.unavailableProducts?.includes(id)) {
        throw new ProductRejectedError('not_found' as never, 'No such product.');
      }
      return { id };
    }),
  };
  const venues = {
    isEligibleVenue: vi.fn(async (id: string) =>
      (options.eligibleVenues ?? [BUSINESS]).includes(id),
    ),
    categoryIdsOf: vi.fn(async () => ['c-venue']),
  };
  const topics = { assign: vi.fn(async () => []), assignedTo: vi.fn(async () => []) };
  const locations = options.locations ?? { ancestors: vi.fn(async () => []), get: vi.fn() };
  const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
  const funnel = { record: vi.fn(async () => undefined) };
  const seriesStore = {
    reanchor: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };

  const access = new EventAccess(
    store as never,
    rbac as never,
    groups as never,
    networkRules,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  const service = new EventService(
    fakeDataSource(),
    store as never,
    access,
    capabilities as never,
    fakeConfig(options.config),
    rbac as never,
    audit as never,
    events as never,
    drafts as never,
    draftStore as never,
    products as never,
    venues as never,
    topics as never,
    locations as never,
    notifications as never,
    groups as never,
    funnel as never,
    new EventOnlineRules(fakeConfig(options.config)),
    seriesStore as never,
    matches as never,
    names as never,
    new OfficialEventRules(flags as never, rbac as never),
    networkRules,
  );

  return {
    service,
    matches,
    seriesStore,
    audit,
    events,
    rbac,
    groups,
    capabilities,
    drafts,
    draftStore,
    products,
    topics,
    notifications,
    funnel,
    flags,
    networks,
  };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof EventRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a rejection');
}

let store: FakeEventStore;
beforeEach(() => {
  store = new FakeEventStore();
});

describe('a Suggest a Date draft seeds the match as the participant (P69, DATE-6)', () => {
  const draft = {
    id: DRAFT,
    type: 'date',
    fromProductId: null,
    themeProductIds: [],
    venueBusinessId: null,
    categoryId: null,
    currency: 'EUR',
    matchId: 'fafafafa-0000-4000-8000-000000000001',
    inviteeUserId: MEMBER,
    convertedEventId: null,
  };

  it('writes the other person as an account participant, named and audited', async () => {
    const { service, audit, matches } = build(store, { draft });

    const created = await service.create(ACTOR, { type: 'date', draftId: DRAFT });

    expect(matches.decide).toHaveBeenCalledWith({
      organizerUserId: ORGANIZER,
      inviteeUserId: MEMBER,
    });
    expect(await store.participantsFor(created.id)).toEqual([
      expect.objectContaining({ userId: MEMBER, name: 'Sam', emailEncrypted: null }),
    ]);
    expect(created.createdFromProductId).toBeNull();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'event.participant.add',
        after: expect.objectContaining({ fromMatch: true, hasAccount: true }),
      }),
      expect.anything(),
    );
  });

  it('refuses the conversion when the match ended and require_match is on', async () => {
    // The acceptance line: a non-matched invitee is denied while the rule is on.
    const { service } = build(store, { draft, matchRefusal: 'not_a_match' });

    await expect(service.create(ACTOR, { type: 'date', draftId: DRAFT })).rejects.toMatchObject({
      reason: 'invitee_not_eligible',
      details: { refusal: 'not_a_match' },
    });
    expect(store.eventRows.size).toBe(0);
  });
});

describe('a draft from a product carries its theme (HOME-4, PDD §7 step 5)', () => {
  const draft = {
    id: DRAFT,
    type: 'meetup',
    fromProductId: PRODUCT,
    themeProductIds: [PRODUCT],
    venueBusinessId: BUSINESS,
    categoryId: 'c1',
    currency: 'GBP',
    convertedEventId: null,
  };

  it('writes the draft’s theme, venue, category, currency and provenance onto the event', async () => {
    const { service, draftStore } = build(store, { draft });

    const created = await service.create(ACTOR, { type: 'meetup', draftId: DRAFT });

    expect(await store.themesFor(created.id)).toEqual([PRODUCT]);
    expect(created).toMatchObject({
      venueBusinessId: BUSINESS,
      categoryId: 'c1',
      currency: 'GBP',
      createdFromProductId: PRODUCT,
      createdFromDraftId: DRAFT,
      status: 'draft',
      state: 'Draft',
    });
    expect(draftStore.markConverted).toHaveBeenCalledWith(DRAFT, created.id, expect.anything());
  });

  it('asks venue.book against the venue’s own categories for a preselected venue (P44)', async () => {
    const { service, capabilities } = build(store, { draft });

    await service.create(ACTOR, { type: 'meetup', draftId: DRAFT });

    expect(capabilities.assertVenueBooking).toHaveBeenCalledWith(ACTOR.entitlement, ['c-venue']);
  });

  it('refuses the event with the pipeline’s reason when the organizer may not book a venue', async () => {
    const { service } = build(store, { draft, venueBookDenied: 'plan' });

    await expect(service.create(ACTOR, { type: 'meetup', draftId: DRAFT })).rejects.toMatchObject({
      reason: 'capability',
      details: { featureKey: 'venue.book', reason: 'plan' },
    });
  });

  it('lets the form add to the theme the draft seeded', async () => {
    const other = 'cccccccc-0000-4000-8000-000000000002';
    const { service } = build(store, { draft });

    const created = await service.create(ACTOR, {
      type: 'meetup',
      draftId: DRAFT,
      themeProductIds: [PRODUCT, other],
    });
    expect(await store.themesFor(created.id)).toEqual([PRODUCT, other]);
  });

  it('makes no second event from a draft a concurrent submit already converted', async () => {
    const { service } = build(store, { draft, markConverted: false });
    expect(await reasonOf(() => service.create(ACTOR, { type: 'meetup', draftId: DRAFT }))).toBe(
      'draft_converted',
    );
  });

  it('refuses to turn a Meetup draft into a Date Event', async () => {
    const { service } = build(store, { draft });
    expect(await reasonOf(() => service.create(ACTOR, { type: 'date', draftId: DRAFT }))).toBe(
      'invalid',
    );
  });

  it('keeps a product-card event standalone (EVT-2)', async () => {
    const { service } = build(store, { draft });
    expect(
      await reasonOf(() =>
        service.create(ACTOR, { type: 'meetup', draftId: DRAFT, groupId: GROUP }),
      ),
    ).toBe('invalid');
  });
});

const products = (n: number) =>
  Array.from(
    { length: n },
    (_, index) => `cccccccc-0000-4000-8000-${String(index + 100).padStart(12, '0')}`,
  );

describe('theme max (EVT-5, `event.max_theme_products`)', () => {
  it('accepts exactly the maximum and refuses one more', async () => {
    const { service } = build(store, { config: { 'event.max_theme_products': 3 } });

    await expect(
      service.create(ACTOR, { type: 'standard', themeProductIds: products(3) }),
    ).resolves.toBeDefined();
    expect(
      await reasonOf(() =>
        service.create(ACTOR, { type: 'standard', themeProductIds: products(4) }),
      ),
    ).toBe('too_many');
  });

  it('applies the same maximum on edit', async () => {
    store.seed(eventRow());
    const { service } = build(store, { config: { 'event.max_theme_products': 2 } });

    expect(
      await reasonOf(() => service.update(ACTOR, EVENT, { themeProductIds: products(3) })),
    ).toBe('too_many');
  });

  it('refuses the same product twice', async () => {
    const { service } = build(store);
    expect(
      await reasonOf(() =>
        service.create(ACTOR, { type: 'standard', themeProductIds: [PRODUCT, PRODUCT] }),
      ),
    ).toBe('invalid');
  });

  it('refuses a product that is no longer public, rather than dropping it', async () => {
    const { service } = build(store, { unavailableProducts: [PRODUCT] });
    expect(
      await reasonOf(() => service.create(ACTOR, { type: 'standard', themeProductIds: [PRODUCT] })),
    ).toBe('invalid');
  });
});

describe('groups and kinds (EVT-2)', () => {
  it('refuses a Date Event in a group', async () => {
    const { service } = build(store);
    expect(await reasonOf(() => service.create(ACTOR, { type: 'date', groupId: GROUP }))).toBe(
      'invalid',
    );
  });

  it('refuses a group that is not approved', async () => {
    const { service } = build(store, {
      group: { status: 'suspended', visibility: 'public' },
      permissions: { 'permission.event.create': true },
    });
    expect(await reasonOf(() => service.create(ACTOR, { type: 'standard', groupId: GROUP }))).toBe(
      'group_unavailable',
    );
  });

  it('refuses somebody without permission.event.create at the group', async () => {
    const { service } = build(store, { group: { status: 'approved', visibility: 'public' } });
    expect(await reasonOf(() => service.create(ACTOR, { type: 'standard', groupId: GROUP }))).toBe(
      'not_permitted',
    );
  });

  it('creates a group event for an organizer of the group', async () => {
    const { service } = build(store, {
      group: { status: 'approved', visibility: 'public' },
      permissions: { 'permission.event.create': true },
    });
    expect((await service.create(ACTOR, { type: 'standard', groupId: GROUP })).groupId).toBe(GROUP);
  });

  it('records the funnel’s first step for the kinds that negotiate a cost, and only those (P47)', async () => {
    const { service, funnel } = build(store);
    const meetup = await service.create(ACTOR, { type: 'meetup' });
    await service.create(ACTOR, { type: 'standard' });

    expect(funnel.record.mock.calls).toEqual([
      ['created', { eventId: meetup.id, eventType: 'meetup' }],
    ]);
  });

  it('asks the secondary capabilities about format and price', async () => {
    const { service, capabilities } = build(store);
    await service.create(ACTOR, { type: 'standard', format: 'online', isPaid: true });
    expect(capabilities.assertAttributes).toHaveBeenCalledWith(ACTOR.entitlement, {
      format: 'online',
      isPaid: true,
    });
  });

  it('requires a host at a group event to hold the Event Host role there', async () => {
    const { service } = build(store, {
      group: { status: 'approved', visibility: 'public' },
      permissions: { 'permission.event.create': true },
    });
    expect(
      await reasonOf(() =>
        service.create(ACTOR, {
          type: 'standard',
          groupId: GROUP,
          hosts: [{ userId: MEMBER, name: 'Ada', role: 'host' }],
        }),
      ),
    ).toBe('not_permitted');
  });

  it('caps hosts and speakers at their configured limits', async () => {
    const { service } = build(store, { config: { 'event.max_speakers': 1 } });
    expect(
      await reasonOf(() =>
        service.create(ACTOR, {
          type: 'standard',
          hosts: [
            { name: 'Ada', role: 'speaker' },
            { name: 'Grace', role: 'speaker' },
          ],
        }),
      ),
    ).toBe('too_many');
  });
});

describe('scheduling and text limits (EVT-3)', () => {
  it('refuses a title over event.title_max_length', async () => {
    const { service } = build(store, { config: { 'event.title_max_length': 10 } });
    expect(
      await reasonOf(() => service.create(ACTOR, { type: 'standard', title: 'x'.repeat(11) })),
    ).toBe('invalid');
  });

  it('refuses a duration over event.max_duration_minutes', async () => {
    const { service } = build(store, { config: { 'event.max_duration_minutes': 60 } });
    expect(await reasonOf(() => service.create(ACTOR, { type: 'standard', durationMin: 61 }))).toBe(
      'invalid',
    );
  });

  it('refuses a start further ahead than event.max_advance_days', async () => {
    const { service } = build(store, { config: { 'event.max_advance_days': 1 } });
    const startsAt = new Date(Date.now() + 49 * HOUR).toISOString();
    expect(await reasonOf(() => service.create(ACTOR, { type: 'standard', startsAt }))).toBe(
      'invalid',
    );
  });

  it('refuses a time zone Intl does not know', async () => {
    const { service } = build(store);
    expect(
      await reasonOf(() => service.create(ACTOR, { type: 'standard', timezone: 'Mars/Olympus' })),
    ).toBe('invalid');
    expect(isTimeZone('Europe/Berlin')).toBe(true);
  });
});

describe('publication (EVT-3)', () => {
  it('publishes a complete draft and emits event.published', async () => {
    store.seed(eventRow());
    const { service, events } = build(store);

    const published = await service.publish(ACTOR, EVENT, false);

    expect(published.status).toBe('published');
    expect(published.publishedAt).toBeInstanceOf(Date);
    expect(events.published).toHaveBeenCalledWith(expect.objectContaining({ eventId: EVENT }));
  });

  it('refuses an incomplete draft and names what is missing', async () => {
    store.seed(eventRow({ title: null, timezone: null }));
    const { service } = build(store);

    try {
      await service.publish(ACTOR, EVENT, false);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({
        reason: 'incomplete',
        details: { missing: ['title', 'timezone'] },
      });
    }
  });

  // TASK-240 (PRD §12 q1347): a Meetup or Date Event is sent with a Theme product.
  it('refuses to publish a Meetup with fewer than event.min_theme_products products', async () => {
    store.seed(eventRow({ type: 'meetup' }));
    const { service } = build(store);
    try {
      await service.publish(ACTOR, EVENT, false);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({
        reason: 'invalid',
        details: { field: 'themeProductIds', min: 1 },
      });
    }

    await store.replaceThemes(EVENT, [PRODUCT]);
    expect((await service.publish(ACTOR, EVENT, false)).status).toBe('published');
  });

  it('asks no product of a standard event, nor of any event when the minimum is 0', async () => {
    store.seed(eventRow());
    expect((await build(store).service.publish(ACTOR, EVENT, false)).status).toBe('published');

    const OTHER_EVENT = 'eeeeeeee-0000-4000-8000-000000000002';
    store.seed(eventRow({ id: OTHER_EVENT, type: 'date' }));
    const { service } = build(store, { config: { 'event.min_theme_products': 0 } });
    expect((await service.publish(ACTOR, OTHER_EVENT, false)).status).toBe('published');
  });

  it('refuses a start inside event.min_lead_minutes, checked again at publish', async () => {
    store.seed(eventRow({ startsAt: new Date(Date.now() + 10 * 60_000) }));
    const { service } = build(store, { config: { 'event.min_lead_minutes': 60 } });
    expect(await reasonOf(() => service.publish(ACTOR, EVENT, false))).toBe('invalid');
  });

  // TASK-170 · `EVT-12` (PRD §12 q1263): the publish a send can take back.
  it('publishes for a send without announcing, and announces only when told', async () => {
    store.seed(eventRow({ groupId: GROUP }));
    const { service, events, audit, notifications } = build(store, {
      group: { status: 'approved', visibility: 'public' },
      permissions: { 'permission.event.create': true },
      members: [MEMBER],
    });

    const held = await service.publishForSend(ACTOR, EVENT);
    expect(held).toMatchObject({ status: 'published', publishedAt: expect.any(Date) });
    expect(events.published).not.toHaveBeenCalled();
    expect(notifications.trigger).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'event.publish', entityId: EVENT }),
      expect.anything(),
    );

    await service.announceHeldPublish(ORGANIZER, held);
    expect(events.published).toHaveBeenCalledWith({
      eventId: EVENT,
      actorId: ORGANIZER,
      groupId: GROUP,
    });
    // A held publish never tells the group: Send is not "publish announcement".
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('reverts a held publish to draft, audited, while the row is still what it wrote', async () => {
    store.seed(eventRow());
    const { service, audit } = build(store);
    const held = await service.publishForSend(ACTOR, EVENT);

    expect(await service.revertHeldPublish(ORGANIZER, EVENT, held.publishedAt as Date)).toBe(true);
    expect(await store.findById(EVENT)).toMatchObject({ status: 'draft', publishedAt: null });
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'event.publish_revert', entityId: EVENT }),
      expect.anything(),
    );
    // And the draft publishes again, as if the refused send never happened.
    expect((await service.publish(ACTOR, EVENT, false)).status).toBe('published');
  });

  it('never reverts an event something else has moved since the held publish', async () => {
    const at = new Date('2026-10-24T09:00:00.000Z');
    const cases = [
      { status: 'published', publishedAt: new Date(at.getTime() + 1), state: 'Draft' },
      { status: 'published', publishedAt: at, state: 'Sent' },
      { status: 'cancelled', publishedAt: at, state: 'Draft' },
    ] as const;
    for (const moved of cases) {
      const fresh = new FakeEventStore();
      fresh.seed(eventRow(moved));
      const { service, audit } = build(fresh);
      // oxlint-disable-next-line no-await-in-loop -- one row per case
      expect(await service.revertHeldPublish(ORGANIZER, EVENT, at)).toBe(false);
      // oxlint-disable-next-line no-await-in-loop -- one row per case
      expect(await fresh.findById(EVENT)).toMatchObject({ status: moved.status });
      expect(audit.record).not.toHaveBeenCalled();
    }
  });

  it('refuses to publish twice', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await reasonOf(() => build(store).service.publish(ACTOR, EVENT, false))).toBe(
      'illegal_transition',
    );
  });

  it('announces a group event to its active members, not to the organizer', async () => {
    store.seed(eventRow({ groupId: GROUP }));
    const { service, notifications } = build(store, {
      group: { status: 'approved', visibility: 'public' },
      permissions: { 'permission.event.create': true },
      members: [ORGANIZER, MEMBER, OUTSIDER],
    });

    await service.publish(ACTOR, EVENT, true);

    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'events.new_event',
        recipients: [{ userId: MEMBER }, { userId: OUTSIDER }],
      }),
    );
  });

  it('does not announce unless asked', async () => {
    store.seed(eventRow({ groupId: GROUP }));
    const { service, notifications } = build(store, {
      group: { status: 'approved', visibility: 'public' },
      permissions: { 'permission.event.create': true },
      members: [MEMBER],
    });
    await service.publish(ACTOR, EVENT, false);
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('emits event.updated for an edit to a live event, and nothing for an edit to a draft', async () => {
    store.seed(eventRow());
    const draftBuild = build(store);
    await draftBuild.service.update(ACTOR, EVENT, { title: 'New title' });
    expect(draftBuild.events.updated).not.toHaveBeenCalled();

    await store.update(EVENT, { status: 'published', publishedAt: new Date() });
    const liveBuild = build(store);
    await liveBuild.service.update(ACTOR, EVENT, { durationMin: 90 });
    expect(liveBuild.events.updated).toHaveBeenCalledWith(
      expect.objectContaining({ change: 'schedule' }),
    );
  });

  it('refuses to edit a published event back into incompleteness', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await reasonOf(() => build(store).service.update(ACTOR, EVENT, { title: '' }))).toBe(
      'invalid',
    );
  });

  it('answers a 404 to somebody who may not change the event', async () => {
    store.seed(eventRow());
    const outsider: EventActor = { userId: OUTSIDER, entitlement: {} };
    expect(
      await reasonOf(() => build(store).service.update(outsider, EVENT, { title: 'Mine now' })),
    ).toBe('not_found');
  });

  it('lets a group organizer with permission.event.edit change a group event', async () => {
    store.seed(eventRow({ groupId: GROUP }));
    const { service } = build(store, { permissions: { 'permission.event.edit': true } });
    const editor: EventActor = { userId: MEMBER, entitlement: {} };
    expect((await service.update(editor, EVENT, { title: 'Edited by a co-organizer' })).title).toBe(
      'Edited by a co-organizer',
    );
  });
});

describe('cancel, archive, restore, delete', () => {
  it('cancels a published event with a reason and emits event.cancelled', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    const { service, events } = build(store);

    const cancelled = await service.cancel(ORGANIZER, EVENT, 'The venue flooded');

    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelReason: 'The venue flooded',
      cancelledBy: ORGANIZER,
    });
    expect(events.cancelled).toHaveBeenCalled();
  });

  it('needs a reason', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await reasonOf(() => build(store).service.cancel(ORGANIZER, EVENT, '   '))).toBe(
      'invalid',
    );
  });

  it('refuses to cancel an event that has started, or is inside the cutoff', async () => {
    store.seed(
      eventRow({
        status: 'published',
        publishedAt: new Date(),
        startsAt: new Date(Date.now() - HOUR),
      }),
    );
    expect(await reasonOf(() => build(store).service.cancel(ORGANIZER, EVENT, 'Too late'))).toBe(
      'not_cancellable',
    );

    store.seed(
      eventRow({
        status: 'published',
        publishedAt: new Date(),
        startsAt: new Date(Date.now() + 30 * 60_000),
      }),
    );
    expect(
      await reasonOf(() =>
        build(store, { config: { 'event.cancel_cutoff_minutes': 60 } }).service.cancel(
          ORGANIZER,
          EVENT,
          'x',
        ),
      ),
    ).toBe('not_cancellable');
  });

  /*
   * TASK-211 · `RPS-5`: "Cancel the date" from the RPS loser's pop-up. The loser
   * may be the invitee, who cannot edit the event, so there is no edit check —
   * cost share proved who was asked. Everything else a cancel does still holds.
   */
  it('TASK-211: the game loser cancels without edit rights, and is the one recorded', async () => {
    const loser = 'a2222222-0000-4000-8000-000000000002';
    store.seed(
      eventRow({ status: 'published', publishedAt: new Date(), state: 'PartiallyAccepted' }),
    );
    const { service, events } = build(store);

    const cancelled = await service.cancelAsGameLoser(loser, EVENT, 'After the match');

    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelReason: 'After the match',
      cancelledBy: loser,
    });
    expect(events.cancelled).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: EVENT, actorId: loser }),
    );
    expect(store.locked).toEqual([EVENT]);
  });

  it('TASK-211: the loser’s Yes came first — the date is Confirmed, so it is not cancelled', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date(), state: 'Confirmed' }));
    const { service, events } = build(store);

    expect(
      await reasonOf(() => service.cancelAsGameLoser(ORGANIZER, EVENT, 'After the match')),
    ).toBe('not_cancellable');
    expect(store.locked).toEqual([EVENT]);
    expect(await store.findById(EVENT)).toMatchObject({ status: 'published', cancelledBy: null });
    expect(events.cancelled).not.toHaveBeenCalled();
  });

  it('TASK-211: the game loser’s cancel keeps the cutoff, and needs an event', async () => {
    store.seed(
      eventRow({
        status: 'published',
        publishedAt: new Date(),
        startsAt: new Date(Date.now() - HOUR),
        state: 'PartiallyAccepted',
      }),
    );
    expect(
      await reasonOf(() => build(store).service.cancelAsGameLoser(ORGANIZER, EVENT, 'Too late')),
    ).toBe('not_cancellable');
    expect(
      await reasonOf(() =>
        build(store).service.cancelAsGameLoser(
          ORGANIZER,
          'eeeeeeee-0000-4000-8000-00000000dead',
          'Gone',
        ),
      ),
    ).toBe('not_found');
  });

  it('refuses to archive an upcoming published event — that is cancel', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await reasonOf(() => build(store).service.archive(ORGANIZER, EVENT))).toBe(
      'illegal_transition',
    );
  });

  it('archives an ended event and restores it to what it was', async () => {
    store.seed(
      eventRow({
        status: 'published',
        publishedAt: new Date(),
        startsAt: new Date(Date.now() - 5 * HOUR),
      }),
    );
    const { service } = build(store);

    const archived = await service.archive(ORGANIZER, EVENT);
    expect(archived).toMatchObject({ status: 'archived', archivedFromStatus: 'published' });

    const restored = await service.restore(ORGANIZER, EVENT);
    expect(restored).toMatchObject({ status: 'published', archivedFromStatus: null });
  });

  it('restores a cancelled event to cancelled, never to published', async () => {
    store.seed(
      eventRow({ status: 'archived', archivedFromStatus: 'cancelled', publishedAt: new Date() }),
    );
    expect((await build(store).service.restore(ORGANIZER, EVENT)).status).toBe('cancelled');
  });

  it('refuses to restore something that is not archived', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await reasonOf(() => build(store).service.restore(ORGANIZER, EVENT))).toBe(
      'illegal_transition',
    );
  });

  it('deletes a draft and refuses to delete anything else', async () => {
    store.seed(eventRow());
    await build(store).service.delete(ORGANIZER, EVENT);
    expect(await store.findById(EVENT)).toBeUndefined();

    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await reasonOf(() => build(store).service.delete(ORGANIZER, EVENT))).toBe(
      'illegal_transition',
    );
  });
});

describe('copy (feature map §11)', () => {
  it('copies kind, place, themes and hosts into a new draft, and not the date or participants', async () => {
    store.seed(
      eventRow({
        status: 'published',
        publishedAt: new Date(),
        format: 'online',
        address: 'Hall 2',
      }),
    );
    await store.replaceThemes(EVENT, [PRODUCT]);
    await store.replaceHosts(EVENT, [{ userId: null, name: 'Ada', role: 'speaker' }]);
    await store.insertParticipant({
      eventId: EVENT,
      userId: MEMBER,
      name: 'Member',
      emailEncrypted: null,
      emailIndex: null,
      phoneEncrypted: null,
      phoneIndex: null,
      createdBy: ORGANIZER,
    });

    const copy = await build(store).service.copy(ACTOR, EVENT, 'standard');

    expect(copy.id).not.toBe(EVENT);
    expect(copy).toMatchObject({
      status: 'draft',
      format: 'online',
      address: 'Hall 2',
      startsAt: null,
    });
    expect(await store.themesFor(copy.id)).toEqual([PRODUCT]);
    expect((await store.hostsFor(copy.id)).map((host) => host.name)).toEqual(['Ada']);
    expect(await store.participantsFor(copy.id)).toEqual([]);
  });

  it('refuses a type that does not match the source', async () => {
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await reasonOf(() => build(store).service.copy(ACTOR, EVENT, 'fundraising'))).toBe(
      'invalid',
    );
  });
});

describe('pure helpers', () => {
  it('reports every missing field at once', () => {
    expect(() =>
      assertComplete({ title: 'x', startsAt: new Date(), durationMin: 60, timezone: 'UTC' }),
    ).not.toThrow();
    expect(() =>
      assertComplete({ title: ' ', startsAt: null, durationMin: null, timezone: null }),
    ).toThrow(EventRejectedError);
  });

  it('says an event with no start has not ended', () => {
    const now = new Date();
    expect(hasEnded({ startsAt: null, durationMin: 60 }, now)).toBe(false);
    expect(hasEnded({ startsAt: new Date(now.getTime() - 2 * HOUR), durationMin: 60 }, now)).toBe(
      true,
    );
    expect(
      hasEnded({ startsAt: new Date(now.getTime() - 30 * 60_000), durationMin: 60 }, now),
    ).toBe(false);
  });
});

describe('edits, copies and the place an event is in', () => {
  const berlin = {
    ancestors: vi.fn(async (id: string) => {
      if (id === 'nowhere') throw new Error('no such place');
      return [
        { id: 'de', kind: 'country', code: 'DE' },
        { id, kind: 'city', code: null },
      ];
    }),
    get: vi.fn(async (id: string) => ({ id, currency: id === 'de' ? 'EUR' : null })),
  };

  it('takes its currency from the nearest place that has one, and falls back when the place is unknown', async () => {
    const { service } = build(store, { locations: berlin });
    const here = await service.create(ACTOR, { type: 'standard', locationId: 'berlin' });
    expect(here.currency).toBe('EUR');
    // Read region-scoped, so a rule can differ by country.
    const unknown = await service.create(ACTOR, { type: 'standard', locationId: 'nowhere' });
    expect(unknown.currency).toMatch(/^[A-Z]{3}$/u);
  });

  it('writes every field an edit names, re-checks format and price, and replaces the child sets', async () => {
    const seeded = store.seed(eventRow());
    const { service, capabilities, topics } = build(store, { locations: berlin });

    const updated = await service.update(ACTOR, seeded.id, {
      title: 'Renamed',
      description: 'Longer',
      startsAt: new Date(Date.now() + 72 * HOUR).toISOString(),
      durationMin: 90,
      timezone: 'Europe/Paris',
      format: 'online',
      isPaid: true,
      // P49: a link on a whitelisted provider's host (`event.online_providers`).
      onlineUrl: 'https://us02web.zoom.us/j/123',
      venueBusinessId: BUSINESS,
      locationId: 'berlin',
      address: '1 Street',
      directions: 'Second door',
      categoryId: 'c2',
      coverMediaId: 'm1',
      currency: 'CHF',
      themeProductIds: [PRODUCT],
      hosts: [
        { userId: MEMBER, name: 'Mo', role: 'host' },
        { name: 'Guest speaker', role: 'speaker' },
      ],
      topicIds: ['t1'],
    });

    expect(updated).toMatchObject({
      title: 'Renamed',
      format: 'online',
      onlineProvider: 'zoom',
      isPaid: true,
      address: '1 Street',
      currency: 'CHF',
      timezone: 'Europe/Paris',
    });
    expect(capabilities.assertAttributes).toHaveBeenCalledWith(ACTOR.entitlement, {
      format: 'online',
      isPaid: true,
    });
    expect(await store.themesFor(seeded.id)).toEqual([PRODUCT]);
    expect((await store.hostsFor(seeded.id)).map((host) => host.userId)).toEqual([MEMBER, null]);
    expect(topics.assign).toHaveBeenCalledWith('event', seeded.id, ['t1']);
  });

  it('asks venue.book when an edit chooses a new venue, and not when it keeps the old one (P44)', async () => {
    const seeded = store.seed(eventRow({ venueBusinessId: BUSINESS }));
    const { service, capabilities } = build(store);

    await service.update(ACTOR, seeded.id, { venueBusinessId: BUSINESS, title: 'Same place' });
    expect(capabilities.assertVenueBooking).not.toHaveBeenCalled();

    const other = 'bbbbbbbb-0000-4000-8000-00000000b002';
    const { service: second, capabilities: gate } = build(store, {
      eligibleVenues: [BUSINESS, other],
    });
    await second.update(ACTOR, seeded.id, { venueBusinessId: other });
    expect(gate.assertVenueBooking).toHaveBeenCalledWith(ACTOR.entitlement, ['c-venue']);
  });

  it('does not ask for format and price again when neither changed', async () => {
    const seeded = store.seed(eventRow());
    const { service, capabilities } = build(store);
    await service.update(ACTOR, seeded.id, { title: 'Same kind of event' });
    expect(capabilities.assertAttributes).not.toHaveBeenCalled();
  });

  it('announces what kind of change a live event had', async () => {
    const { service, events } = build(store);
    const seeded = store.seed(eventRow({ status: 'published', publishedAt: new Date() }));

    await service.update(ACTOR, seeded.id, { durationMin: 30 });
    await service.update(ACTOR, seeded.id, { themeProductIds: [PRODUCT] });
    await service.update(ACTOR, seeded.id, { hosts: [] });
    await service.update(ACTOR, seeded.id, { address: 'Elsewhere' });

    expect(
      events.updated.mock.calls.map((call) => (call as unknown as [{ change: string }])[0].change),
    ).toEqual(['schedule', 'themes', 'hosts', 'details']);
  });

  it('refuses to edit a cancelled event, an ineligible venue, and a published event into incompleteness', async () => {
    const { service } = build(store, { eligibleVenues: [] });
    const cancelled = store.seed(
      eventRow({
        id: 'eeeeeeee-0000-4000-8000-0000000000c1',
        status: 'cancelled',
        publishedAt: new Date(),
        cancelledAt: new Date(),
        cancelReason: 'x',
      }),
    );
    expect(await reasonOf(() => service.update(ACTOR, cancelled.id, { title: 'x' }))).toBe(
      'illegal_transition',
    );

    const draft = store.seed(eventRow());
    expect(
      await reasonOf(() => service.update(ACTOR, draft.id, { venueBusinessId: BUSINESS })),
    ).toBe('invalid');
    expect(await reasonOf(() => service.update(ACTOR, draft.id, { startsAt: 'not a date' }))).toBe(
      'invalid',
    );

    const live = store.seed(
      eventRow({
        id: 'eeeeeeee-0000-4000-8000-0000000000c2',
        status: 'published',
        publishedAt: new Date(),
        // Only a fake can hold this row; the CHECK refuses it. The service must too.
        timezone: null,
      }),
    );
    expect(await reasonOf(() => service.update(ACTOR, live.id, { address: 'Elsewhere' }))).toBe(
      'incomplete',
    );
  });

  it('copies every field that is set, keeps a name-only speaker, and reads back the parts', async () => {
    const source = store.seed(
      eventRow({
        description: 'Bring an apron',
        venueBusinessId: BUSINESS,
        locationId: 'berlin',
        address: '1 Street',
        directions: 'Round the back',
        categoryId: 'c1',
      }),
    );
    await store.replaceThemes(source.id, [PRODUCT]);
    await store.replaceHosts(source.id, [
      { userId: ORGANIZER, name: 'Ada', role: 'host' },
      { userId: null, name: 'Guest', role: 'speaker' },
    ]);
    const { service, topics } = build(store, { locations: berlin });
    topics.assignedTo.mockResolvedValue([{ id: 't1' }] as never);

    const copy = await service.copy(ACTOR, source.id, 'standard');
    expect(copy).toMatchObject({
      description: 'Bring an apron',
      directions: 'Round the back',
      status: 'draft',
    });
    expect(await service.themesOf(copy.id)).toEqual([PRODUCT]);
    expect((await service.hostsOf(copy.id)).map((host) => host.name)).toEqual(['Ada', 'Guest']);
    expect(await service.topicIdsOf(copy.id)).toEqual(['t1']);
  });
});

describe('P49: online fields and series links (EVT-8)', () => {
  const ZOOM = 'https://us02web.zoom.us/j/81234567890';

  it('stores an online bundle with its provider, hidden until RSVP by default', async () => {
    const { service } = build(store);
    const created = await service.create(ACTOR, {
      type: 'standard',
      format: 'online',
      onlineUrl: ZOOM,
      onlinePassword: 'bake42',
      onlineInstructions: 'Cameras on.',
    });
    expect(created).toMatchObject({
      onlineUrl: ZOOM,
      onlinePassword: 'bake42',
      onlineInstructions: 'Cameras on.',
      onlineProvider: 'zoom',
      onlineLinkHidden: true,
    });
  });

  it('refuses a link off the whitelist and a bundle on an in-person event', async () => {
    const { service } = build(store);
    expect(
      await reasonOf(async () =>
        service.create(ACTOR, {
          type: 'standard',
          format: 'online',
          onlineUrl: 'https://evil.example/j',
        }),
      ),
    ).toBe('invalid');
    expect(
      await reasonOf(async () => service.create(ACTOR, { type: 'standard', onlinePassword: 'x' })),
    ).toBe('invalid');
  });

  it('refuses to publish an online event without a link', async () => {
    const draft = store.seed(eventRow({ format: 'online' }));
    const { service } = build(store);
    expect(await reasonOf(async () => service.publish(ACTOR, draft.id, false))).toBe('incomplete');
  });

  it('forgets a created meeting when a different link is typed over it', async () => {
    const seeded = store.seed(
      eventRow({
        format: 'online',
        onlineUrl: ZOOM,
        onlineProvider: 'zoom',
        onlineMeetingId: '812',
        onlineMeetingOwnerId: ORGANIZER,
      }),
    );
    const { service } = build(store);
    const updated = await service.update(ACTOR, seeded.id, {
      onlineUrl: 'https://meet.google.com/abc-defg-hij',
    });
    expect(updated).toMatchObject({
      onlineProvider: 'google_meet',
      onlineMeetingId: null,
      onlineMeetingOwnerId: null,
    });
  });

  it('detaches a published occurrence edited on its own, and not one edited series-wide', async () => {
    const series = 'abababab-0000-4000-8000-00000000f001';
    const occurrence = store.seed(
      eventRow({
        status: 'published',
        publishedAt: new Date(),
        seriesId: series,
        occurrenceStartsAt: new Date(Date.now() + 48 * HOUR),
      }),
    );
    const { service } = build(store);
    expect(
      (await service.update(ACTOR, occurrence.id, { title: 'Wider' }, { fromSeries: true }))
        .seriesDetached,
    ).toBe(false);
    expect(
      (await service.update(ACTOR, occurrence.id, { title: 'Just this one' })).seriesDetached,
    ).toBe(true);
  });

  it('moves a draft series with its first occurrence, and deletes it with the draft', async () => {
    const series = 'abababab-0000-4000-8000-00000000f002';
    const draft = store.seed(
      eventRow({ seriesId: series, occurrenceStartsAt: new Date(Date.now() + 48 * HOUR) }),
    );
    const { service, seriesStore } = build(store);
    const startsAt = new Date(Date.now() + 96 * HOUR);

    const moved = await service.update(ACTOR, draft.id, { startsAt: startsAt.toISOString() });
    expect(moved.occurrenceStartsAt?.toISOString()).toBe(startsAt.toISOString());
    expect(seriesStore.reanchor).toHaveBeenCalledWith(
      series,
      startsAt,
      'Europe/Berlin',
      expect.anything(),
    );

    await service.delete(ORGANIZER, draft.id);
    expect(seriesStore.delete).toHaveBeenCalledWith(series, expect.anything());
  });
});

/*
 * P88c · `SOC-4` · official community events (ADR-114). The staff member who
 * created the event is `ORGANIZER`; `MEMBER` is a colleague on the community
 * team; `OUTSIDER` holds nothing.
 */
describe('official community events (P88c, SOC-4)', () => {
  const STAFF: EventActor = { ...ACTOR, staff: true };
  const COLLEAGUE: EventActor = {
    userId: MEMBER,
    entitlement: { userId: MEMBER, audience: 'consumer' },
    staff: true,
  };
  const team = { staff: [ORGANIZER, MEMBER] };
  const official = (overrides: Parameters<typeof eventRow>[0] = {}) =>
    store.seed(eventRow({ type: 'community', ...overrides }));

  describe('who may make one', () => {
    it('makes one from the console for a Community Manager, and names them as its organizer', async () => {
      const { service, audit } = build(store, team);
      const created = await service.create(STAFF, { type: 'community', title: 'City clean-up' });

      expect(created).toMatchObject({
        type: 'community',
        status: 'draft',
        organizerUserId: ORGANIZER,
        isPaid: false,
        groupId: null,
      });
      expect(audit.record).toHaveBeenCalled();
    });

    it('refuses a non-Community-Manager, even through the console', async () => {
      const { service } = build(store, team);
      const outsider: EventActor = {
        userId: OUTSIDER,
        entitlement: { userId: OUTSIDER },
        staff: true,
      };
      expect(await reasonOf(() => service.create(outsider, { type: 'community' }))).toBe(
        'not_permitted',
      );
      expect(store.eventRows.size).toBe(0);
    });

    it('refuses an official event through any other door — a create, a copy — even for the team', async () => {
      const { service } = build(store, team);
      expect(await reasonOf(() => service.create(ACTOR, { type: 'community' }))).toBe(
        'not_permitted',
      );

      official({ status: 'published', publishedAt: new Date() });
      expect(await reasonOf(() => service.copy(ACTOR, EVENT, 'community'))).toBe('not_permitted');
    });

    it('refuses the console anything but an official event', async () => {
      const { service } = build(store, team);
      expect(await reasonOf(() => service.create(STAFF, { type: 'standard' }))).toBe('invalid');
    });
  });

  describe('what one may be (rules 3 and 4)', () => {
    it.each([
      ['paid', { isPaid: true }],
      ['in a group', { groupId: 'a1a1a1a1-0000-4000-8000-000000000001' }],
      ['at a booked venue', { venueBusinessId: BUSINESS }],
      ['made from a draft', { draftId: DRAFT }],
    ])('refuses one that is %s', async (_label, field) => {
      const { service } = build(store, team);
      expect(await reasonOf(() => service.create(STAFF, { type: 'community', ...field }))).toBe(
        'invalid',
      );
    });

    it('refuses the same on an edit, through the ordinary route as well', async () => {
      official();
      const { service } = build(store, team);
      expect(await reasonOf(() => service.update(ACTOR, EVENT, { isPaid: true }))).toBe('invalid');
      expect(
        await reasonOf(() => service.update(ACTOR, EVENT, { venueBusinessId: BUSINESS })),
      ).toBe('invalid');
    });
  });

  describe('the switch, never the plan (rule 2)', () => {
    it('refuses a create while community_events is off, with the flag reason can() gives', async () => {
      const { service } = build(store, { ...team, flagsOff: ['event.create.community'] });
      const error = await service.create(STAFF, { type: 'community' }).catch((e: unknown) => e);
      expect(error).toMatchObject({
        reason: 'capability',
        details: { featureKey: 'event.create.community', reason: 'flag' },
      });
    });

    it('asks an online event’s switch and never the staff member’s plan', async () => {
      const { service, capabilities, flags } = build(store, {
        ...team,
        flagsOff: ['event.online'],
      });
      const error = await service
        .create(STAFF, { type: 'community', format: 'online' })
        .catch((e: unknown) => e);

      expect(error).toMatchObject({ details: { featureKey: 'event.online', reason: 'flag' } });
      expect(flags.allowsFeature).toHaveBeenCalledWith('event.online', { userId: ORGANIZER });
      expect(capabilities.assertAttributes).not.toHaveBeenCalled();
    });

    it('asks the flags for the event’s own country', async () => {
      const berlin = {
        ancestors: vi.fn(async () => [{ id: 'de', kind: 'country', code: 'DE' }]),
        get: vi.fn(async () => ({ currency: 'EUR' })),
      };
      const { service, flags } = build(store, { ...team, locations: berlin });
      await service.create(STAFF, { type: 'community', locationId: 'berlin' });
      expect(flags.allowsFeature).toHaveBeenCalledWith('event.create.community', {
        userId: ORGANIZER,
        country: 'DE',
      });
    });
  });

  describe('the team runs it (rule 1)', () => {
    it('lets a colleague edit, cancel and archive what another Community Manager made', async () => {
      official({ status: 'published', publishedAt: new Date() });
      const { service } = build(store, team);

      const edited = await service.update(COLLEAGUE, EVENT, { title: 'City clean-up, part 2' });
      expect(edited.title).toBe('City clean-up, part 2');
      const cancelled = await service.cancel(MEMBER, EVENT, 'Storm warning');
      expect(cancelled.status).toBe('cancelled');
      expect((await service.archive(MEMBER, EVENT)).status).toBe('archived');
    });

    it('answers a 404 to its creator once they have left the team, and to anybody else', async () => {
      official();
      const { service } = build(store, { staff: [MEMBER] });
      expect(await reasonOf(() => service.update(ACTOR, EVENT, { title: 'Mine' }))).toBe(
        'not_found',
      );
      expect(await reasonOf(() => service.cancel(OUTSIDER, EVENT, 'Because'))).toBe('not_found');
      expect(await reasonOf(() => service.delete(OUTSIDER, EVENT))).toBe('not_found');
    });

    it('makes a Community Manager an editor, which is what the RSVP consoles and broadcasts ask', async () => {
      const row = official();
      const { rbac, groups } = build(store, team);
      const access = new EventAccess(
        store as never,
        rbac as never,
        groups as never,
        {} as never,
        { isAccepted: async () => false, isLive: async () => false } as never,
        { isOn: async () => false } as never,
      );
      expect(await access.canEdit(MEMBER, row)).toBe(true);
      expect(await access.canEdit(OUTSIDER, row)).toBe(false);
      expect(rbac.can).toHaveBeenCalledWith(MEMBER, COMMUNITY_MANAGE_PERMISSION);
    });
  });

  describe('publication', () => {
    it('publishes from the console, spending nothing and announcing to nobody', async () => {
      official();
      const { service, events, notifications } = build(store, team);
      const published = await service.publish(COLLEAGUE, EVENT, true);

      expect(published.status).toBe('published');
      expect(events.published).toHaveBeenCalledWith(expect.objectContaining({ eventId: EVENT }));
      expect(notifications.trigger).not.toHaveBeenCalled();
    });

    it('refuses the ordinary publish route, whose quota is a staff member’s own', async () => {
      official();
      const { service } = build(store, team);
      expect(await reasonOf(() => service.publish(ACTOR, EVENT, false))).toBe('not_permitted');
      expect(store.eventRows.get(EVENT)?.status).toBe('draft');
    });

    it('refuses to publish while the switch is off, and still lets the team cancel', async () => {
      official();
      const { service } = build(store, { ...team, flagsOff: ['event.create.community'] });
      expect(await reasonOf(() => service.publish(STAFF, EVENT, false))).toBe('capability');

      store.seed(eventRow({ type: 'community', status: 'published', publishedAt: new Date() }));
      expect((await service.cancel(ORGANIZER, EVENT, 'Paused')).status).toBe('cancelled');
    });

    it('refuses the console publishing an ordinary event', async () => {
      store.seed(eventRow());
      const { service } = build(store, team);
      expect(await reasonOf(() => service.publish(STAFF, EVENT, false))).toBe('invalid');
    });
  });
});

describe('network events (P100b · NET-1, ADR-136)', () => {
  const NETWORK_ID = 'dddddddd-5555-4000-8000-000000000001';
  const GROUP_A = 'bbbbbbbb-5555-4000-8000-00000000000a';
  const GROUP_B = 'bbbbbbbb-5555-4000-8000-00000000000b';
  const GROUP_OUT = 'bbbbbbbb-5555-4000-8000-00000000000c';
  const approvedGroup = { status: 'approved', visibility: 'private' };
  const running = {
    group: approvedGroup,
    network: { status: 'approved', activeGroupIds: [GROUP_A, GROUP_B] },
    permissions: { 'permission.event.create': true },
  } as const;
  const placed = { type: 'network', networkId: NETWORK_ID, networkGroupIds: [GROUP_A, GROUP_B] };

  it('creates one in its network, the first group its home, asking the network’s admin verb', async () => {
    const { service, rbac } = build(store, running);
    const created = await service.create(ACTOR, placed as never);

    expect(created).toMatchObject({
      type: 'network',
      groupId: GROUP_A,
      networkId: NETWORK_ID,
      networkGroupIds: [GROUP_A, GROUP_B],
    });
    expect(rbac.can).toHaveBeenCalledWith(ORGANIZER, 'permission.event.create', NETWORK_ID);
    // Never the home group's own verb: the event is the network's.
    expect(rbac.can).not.toHaveBeenCalledWith(ORGANIZER, 'permission.event.create', GROUP_A);
  });

  it.each([
    ['names no network', { type: 'network', networkGroupIds: [GROUP_A, GROUP_B] }, 'invalid'],
    ['names one group', { ...placed, networkGroupIds: [GROUP_A] }, 'invalid'],
    ['lists a group twice', { ...placed, networkGroupIds: [GROUP_A, GROUP_A] }, 'invalid'],
    ['sends a groupId beside its list', { ...placed, groupId: GROUP_A }, 'invalid'],
    [
      'names a group outside the network',
      { ...placed, networkGroupIds: [GROUP_A, GROUP_OUT] },
      'invalid',
    ],
    ['is another kind naming a network', { type: 'standard', networkId: NETWORK_ID }, 'invalid'],
  ])('refuses one that %s', async (_label, input, reason) => {
    const { service } = build(store, running);
    expect(await reasonOf(() => service.create(ACTOR, input as never))).toBe(reason);
    expect(store.eventRows.size).toBe(0);
  });

  it('refuses a network that is not approved, a group that is not, and a caller who is not its admin', async () => {
    expect(
      await reasonOf(() =>
        build(store, {
          ...running,
          network: { status: 'suspended', activeGroupIds: [GROUP_A, GROUP_B] },
        }).service.create(ACTOR, placed as never),
      ),
    ).toBe('group_unavailable');
    expect(
      await reasonOf(() =>
        build(store, {
          ...running,
          group: { status: 'suspended', visibility: 'private' },
        }).service.create(ACTOR, placed as never),
      ),
    ).toBe('group_unavailable');
    expect(
      await reasonOf(() =>
        build(store, { ...running, permissions: {} }).service.create(ACTOR, placed as never),
      ),
    ).toBe('not_permitted');
  });

  it('re-checks at publish: a group that left the network in between stops it', async () => {
    const created = await build(store, running).service.create(ACTOR, {
      ...placed,
      title: 'Harbour clean-up',
      startsAt: new Date(Date.now() + 72 * HOUR).toISOString(),
      durationMin: 120,
      timezone: 'Europe/Berlin',
    } as never);
    const left = build(store, {
      ...running,
      permissions: { 'permission.event.create': true, 'permission.event.edit': true },
      network: { status: 'approved', activeGroupIds: [GROUP_A] },
    });
    expect(await reasonOf(() => left.service.publish(ACTOR, created.id, true))).toBe('invalid');
    expect(store.eventRows.get(created.id)?.status).toBe('draft');
  });

  it('announces once to each member of its groups, under the network’s name', async () => {
    const BOTH = 'aaaaaaaa-5555-4000-8000-000000000001';
    const ONLY_A = 'aaaaaaaa-5555-4000-8000-000000000002';
    const ONLY_B = 'aaaaaaaa-5555-4000-8000-000000000003';
    const created = await build(store, running).service.create(ACTOR, {
      ...placed,
      title: 'Harbour clean-up',
      startsAt: new Date(Date.now() + 72 * HOUR).toISOString(),
      durationMin: 120,
      timezone: 'Europe/Berlin',
    } as never);
    const { service, notifications } = build(store, {
      ...running,
      membersByGroup: { [GROUP_A]: [BOTH, ONLY_A, ORGANIZER], [GROUP_B]: [BOTH, ONLY_B] },
    });
    await service.publish(ACTOR, created.id, true);

    const calls = notifications.trigger.mock.calls as unknown as [
      { recipients: { userId: string }[] },
    ][];
    const told = calls.flatMap(([call]) => call.recipients.map((r) => r.userId));
    expect(told.toSorted()).toEqual([BOTH, ONLY_A, ONLY_B].toSorted());
    expect(calls[0]?.[0]).toMatchObject({
      variables: { groupName: 'Harbour Clubs' },
    });
  });

  it('copies into the same network and groups, re-checked as a create', async () => {
    store.seed(
      eventRow({
        type: 'network',
        status: 'published',
        publishedAt: new Date(),
        groupId: GROUP_A,
        networkId: NETWORK_ID,
        networkGroupIds: [GROUP_A, GROUP_B],
      }),
    );
    const { service } = build(store, {
      ...running,
      permissions: { 'permission.event.create': true, 'permission.event.edit': true },
    });
    const copy = await service.copy(ACTOR, EVENT, 'network');
    expect(copy).toMatchObject({
      groupId: GROUP_A,
      networkId: NETWORK_ID,
      networkGroupIds: [GROUP_A, GROUP_B],
    });
  });

  it('takes a host holding the Event Host verb at the network or one of its groups', async () => {
    const HOST = 'aaaaaaaa-5555-4000-8000-000000000009';
    const { service, rbac } = build(store, {
      ...running,
      permissions: { 'permission.event.create': true, 'permission.event.host': true },
    });
    await service.create(ACTOR, {
      ...placed,
      hosts: [{ userId: HOST, name: 'Hana', role: 'host' }],
    } as never);
    expect(rbac.can).toHaveBeenCalledWith(HOST, 'permission.event.host', NETWORK_ID);

    const refused = build(store, running);
    expect(
      await reasonOf(() =>
        refused.service.create(ACTOR, {
          ...placed,
          hosts: [{ userId: HOST, name: 'Hana', role: 'host' }],
        } as never),
      ),
    ).toBe('not_permitted');
  });
});
