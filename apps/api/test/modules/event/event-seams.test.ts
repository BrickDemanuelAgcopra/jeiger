/**
 * The seams around the event aggregate: who may see and change an event, the
 * two content registrations, the calendar, the AI stub, error mapping, erasure,
 * the contact vault, the group port and the draft options P43 added.
 *
 * Each block pins one decision a later prompt could quietly undo:
 *
 * - **EventAccess** answers every "no" as a 404, hides a draft from everyone but
 *   its editors and hosts, a Date Event from everyone but its people, and a
 *   private group's event from non-members.
 * - **The contact vault** is closed over its columns and its index equals the
 *   one `users.email_index` uses, which is what lets P46 recognise an account.
 * - **Erasure releases** an organizer's events rather than deleting other
 *   people's evening, and cancels an upcoming one nobody can run.
 * - **The AI drafter throws**, so the quota comes back.
 * - **`matchId` waits on the `suggest_a_date` flag (P69) and a preselected venue is checked.**
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { UnavailableEventAiDrafter } from '../../../src/modules/event/ai/event-ai-drafter.js';
import { EventAttendanceRegistry } from '../../../src/modules/event/calendar/event-attendance.registry.js';
import { EventRsvpsProvider } from '../../../src/modules/event/rsvps/event-rsvps.provider.js';
import { EventCalendarService } from '../../../src/modules/event/calendar/event-calendar.service.js';
import {
  ERASURE_CANCEL_REASON,
  EventDraftDataRightsContributor,
} from '../../../src/modules/event/drafts/event-draft-data-rights.contributor.js';
import {
  EventDraftRejectedError,
  EventDraftService,
} from '../../../src/modules/event/drafts/event-draft.service.js';
import {
  EventRejectedError,
  translateEventError,
} from '../../../src/modules/event/event-errors.js';
import {
  EventMediaOwnerContributor,
  EventSubjectContributor,
} from '../../../src/modules/event/registrations/event-registrations.js';
import { upsertEventTypeRules } from '../../../src/modules/event/seed/event-type-rule-defaults.js';
import { GroupEventsProvider } from '../../../src/modules/group/group-events.provider.js';
import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import { ContactVaultService } from '../../../src/modules/identity/crypto/contact-vault.service.js';
import { PiiCipher } from '../../../src/modules/identity/crypto/pii-cipher.js';
import { realKeyMaterial } from '../identity/support/fakes.js';
import {
  BUSINESS,
  EVENT,
  eventRow,
  fakeDataSource,
  FakeEventStore,
  GROUP,
  MEMBER,
  ORGANIZER,
  OUTSIDER,
  PRODUCT,
} from './support/event-fakes.js';

const HOUR = 3_600_000;

function accessFor(
  store: FakeEventStore,
  options: {
    edit?: boolean;
    group?: { status: string; visibility: string };
    member?: boolean;
  } = {},
) {
  const rbac = { can: vi.fn(async () => options.edit ?? false) };
  const groups = {
    contextFor: vi.fn(async () =>
      options.group === undefined ? undefined : { ...options.group, name: 'g', slug: 'g' },
    ),
    contextsFor: vi.fn(),
    activeMemberIds: vi.fn(),
    isActiveMember: vi.fn(async () => options.member ?? false),
  };
  return new EventAccess(
    store as never,
    rbac as never,
    groups as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
}

describe('EventAccess', () => {
  it('lets the organizer edit and nobody else, standalone', async () => {
    const store = new FakeEventStore();
    const event = store.seed(eventRow());
    const access = accessFor(store);
    expect(await access.canEdit(ORGANIZER, event)).toBe(true);
    expect(await access.canEdit(OUTSIDER, event)).toBe(false);
  });

  it('lets a group organizer holding permission.event.edit edit a group event', async () => {
    const store = new FakeEventStore();
    const event = store.seed(eventRow({ groupId: GROUP, organizerUserId: MEMBER }));
    expect(await accessFor(store, { edit: true }).canEdit(OUTSIDER, event)).toBe(true);
  });

  it('shows a draft to its hosts and editors, and to nobody else', async () => {
    const store = new FakeEventStore();
    const event = store.seed(eventRow());
    await store.replaceHosts(EVENT, [{ userId: MEMBER, name: 'Host', role: 'host' }]);
    const access = accessFor(store);

    expect(await access.canView(ORGANIZER, event)).toBe(true);
    expect(await access.canView(MEMBER, event)).toBe(true);
    expect(await access.canView(OUTSIDER, event)).toBe(false);
    expect(await access.canView(null, event)).toBe(false);
  });

  it('shows a published standalone event to anybody, signed in or not', async () => {
    const store = new FakeEventStore();
    const event = store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    expect(await accessFor(store).canView(null, event)).toBe(true);
  });

  it('shows a Date Event only to its people', async () => {
    const store = new FakeEventStore();
    const event = store.seed(
      eventRow({ type: 'date', status: 'published', publishedAt: new Date() }),
    );
    await store.insertParticipant({
      eventId: EVENT,
      userId: MEMBER,
      name: 'Date',
      emailEncrypted: null,
      emailIndex: null,
      phoneEncrypted: null,
      phoneIndex: null,
      createdBy: ORGANIZER,
    });
    const access = accessFor(store);

    expect(await access.canView(MEMBER, event)).toBe(true);
    expect(await access.canView(OUTSIDER, event)).toBe(false);
    expect(await access.canView(null, event)).toBe(false);
  });

  it('shows a private group’s event to its members only, and a suspended group’s to nobody', async () => {
    const store = new FakeEventStore();
    const event = store.seed(
      eventRow({ groupId: GROUP, status: 'published', publishedAt: new Date() }),
    );

    expect(
      await accessFor(store, {
        group: { status: 'approved', visibility: 'private' },
        member: true,
      }).canView(MEMBER, event),
    ).toBe(true);
    expect(
      await accessFor(store, { group: { status: 'approved', visibility: 'private' } }).canView(
        OUTSIDER,
        event,
      ),
    ).toBe(false);
    expect(
      await accessFor(store, { group: { status: 'approved', visibility: 'public' } }).canView(
        null,
        event,
      ),
    ).toBe(true);
    expect(
      await accessFor(store, { group: { status: 'suspended', visibility: 'public' } }).canView(
        null,
        event,
      ),
    ).toBe(false);
  });

  it('answers every refusal as not_found', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const access = accessFor(store);
    await expect(access.loadEditable(OUTSIDER, EVENT)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(access.loadVisible(null, EVENT)).rejects.toMatchObject({ reason: 'not_found' });
    await expect(access.load('eeeeeeee-0000-4000-8000-00000000ffff')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('the content registrations', () => {
  it('claims the event media owner and content subject, answering through EventAccess', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ status: 'published', publishedAt: new Date(), title: 'Bake-off' }));
    const access = accessFor(store);

    const mediaRegistry = { register: vi.fn() };
    const media = new EventMediaOwnerContributor(
      mediaRegistry as never,
      access,
      store as never,
      {} as never,
    );
    media.onModuleInit();
    expect(mediaRegistry.register).toHaveBeenCalledWith(media);
    expect(await media.canManage({ id: ORGANIZER } as never, EVENT)).toBe(true);
    expect(await media.canManage({ id: OUTSIDER } as never, EVENT)).toBe(false);
    expect(await media.isVisible(null, EVENT)).toBe(true);
    expect(
      await media.canManage({ id: ORGANIZER } as never, 'eeeeeeee-0000-4000-8000-00000000ffff'),
    ).toBe(false);

    const subjectRegistry = { register: vi.fn() };
    const subject = new EventSubjectContributor(
      subjectRegistry as never,
      access,
      store as never,
      {} as never,
    );
    subject.onModuleInit();
    expect(subjectRegistry.register).toHaveBeenCalledWith(subject);
    expect(await subject.isVisible(null, EVENT)).toBe(true);
    expect(await subject.isVisible(null, 'eeeeeeee-0000-4000-8000-00000000ffff')).toBe(false);
    expect(await subject.canActAsOwner({ id: ORGANIZER } as never, EVENT)).toBe(true);
    expect(await subject.displayName(EVENT)).toBe('Bake-off');
  });
});

describe('EventCalendarService', () => {
  it('routes each list to its query, and leaves a saved event the viewer can no longer see off the page (P49)', async () => {
    const page = { items: [], total: 0 };
    const visible = eventRow({ id: EVENT, status: 'published' });
    const hidden = eventRow({ id: 'eeeeeeee-0000-4000-8000-000000000999', status: 'published' });
    const store = {
      hosting: vi.fn(async () => page),
      attending: vi.fn(async () => page),
      past: vi.fn(async () => page),
      saved: vi.fn(async () => ({ items: [visible, hidden], total: 2 })),
    };
    const attendance = new EventAttendanceRegistry();
    const access = {
      canView: vi.fn(async (_user: string, row: { id: string }) => row.id === EVENT),
    };
    const calendar = new EventCalendarService(store as never, attendance, access as never);
    const now = new Date();

    await calendar.list(ORGANIZER, 'hosting', 10, 0, now);
    await calendar.list(ORGANIZER, 'attending', 10, 5, now);
    await calendar.list(ORGANIZER, 'past', 10, 0, now);

    expect(store.hosting).toHaveBeenCalledWith({ userId: ORGANIZER, now, limit: 10, offset: 0 });
    expect(store.attending).toHaveBeenCalledWith({
      userId: ORGANIZER,
      now,
      limit: 10,
      offset: 5,
      attendedEventIds: [],
    });
    expect(store.past).toHaveBeenCalled();
    expect(await calendar.list(ORGANIZER, 'saved', 10, 0, now)).toEqual({
      items: [visible],
      total: 2,
    });
    expect(store.saved).toHaveBeenCalledWith({ userId: ORGANIZER, now, limit: 10, offset: 0 });
  });
});

describe('EventAttendanceRegistry (P48)', () => {
  it('passes contributed event ids to attending and past, and survives a failing source', async () => {
    const page = { items: [], total: 0 };
    const store = {
      hosting: vi.fn(async () => page),
      attending: vi.fn(async () => page),
      past: vi.fn(async () => page),
    };
    const attendance = new EventAttendanceRegistry();
    attendance.register({ name: 'rsvp', eventIdsFor: async () => [EVENT, EVENT] });
    attendance.register({
      name: 'broken',
      eventIdsFor: async () => {
        throw new Error('down');
      },
    });
    expect(() => attendance.register({ name: 'rsvp', eventIdsFor: async () => [] })).toThrow(
      /already registered/u,
    );

    const calendar = new EventCalendarService(store as never, attendance, {} as never);
    const now = new Date();
    await calendar.list(ORGANIZER, 'attending', 10, 0, now);
    await calendar.list(ORGANIZER, 'past', 10, 0, now);

    expect(store.attending).toHaveBeenCalledWith(
      expect.objectContaining({ attendedEventIds: [EVENT] }),
    );
    expect(store.past).toHaveBeenCalledWith(expect.objectContaining({ attendedEventIds: [EVENT] }));
  });
});

describe('EventRsvpsProvider (P48)', () => {
  it('answers facts, visibility and role from the store and EventAccess', async () => {
    const row = {
      id: EVENT,
      type: 'standard',
      status: 'published',
      groupId: null,
      organizerUserId: ORGANIZER,
      title: 'Bake-off',
      startsAt: new Date('2026-10-01T18:00:00.000Z'),
      durationMin: 90,
      timezone: 'Europe/Berlin',
      cancelReason: null,
    };
    const store = {
      findById: vi.fn(async (id: string) => (id === EVENT ? row : undefined)),
      isHost: vi.fn(async (_eventId: string, userId: string) => userId === MEMBER),
    };
    const access = {
      canEdit: vi.fn(async (userId: string) => userId === ORGANIZER),
      canView: vi.fn(async (userId: string | null) => userId !== OUTSIDER),
    };
    const provider = new EventRsvpsProvider(store as never, access as never);
    const missing = 'eeeeeeee-0000-4000-8000-00000000ffff';

    expect(await provider.factsFor(EVENT)).toMatchObject({ eventId: EVENT, type: 'standard' });
    expect(await provider.factsFor(missing)).toBeUndefined();
    expect(await provider.visibleTo(null, EVENT)).toMatchObject({ title: 'Bake-off' });
    expect(await provider.visibleTo(OUTSIDER, EVENT)).toBeUndefined();
    expect(await provider.visibleTo(null, missing)).toBeUndefined();
    expect(await provider.roleOf(ORGANIZER, EVENT)).toBe('editor');
    expect(await provider.roleOf(MEMBER, EVENT)).toBe('host');
    expect(await provider.roleOf(OUTSIDER, EVENT)).toBe('none');
    expect(await provider.roleOf(ORGANIZER, missing)).toBe('none');
  });
});

describe('the AI drafter stub (EVT-3)', () => {
  it('throws not_implemented, so the consumed quota is released', async () => {
    await expect(new UnavailableEventAiDrafter().draft()).rejects.toMatchObject({
      reason: 'not_implemented',
      details: { pending: 'P84' },
    });
  });
});

const thrown = (error: unknown) => async () => {
  throw error;
};

describe('translateEventError', () => {
  it.each([
    ['not_found', NotFoundException, 404],
    ['illegal_transition', ConflictException, 409],
    ['duplicate_participant', ConflictException, 409],
    ['capability', ForbiddenException, 403],
    ['not_permitted', ForbiddenException, 403],
    ['throttled', HttpException, 429],
    ['not_implemented', HttpException, 501],
    ['too_many', BadRequestException, 400],
    ['incomplete', BadRequestException, 400],
  ] as const)('maps %s to %i', async (reason, type, status) => {
    try {
      await translateEventError(thrown(new EventRejectedError(reason, 'x', { reason: 'plan' })));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(type);
      expect((error as HttpException).getStatus()).toBe(status);
    }
  });

  it('keeps the pipeline’s reason on a capability refusal, in RequiresGuard’s shape', async () => {
    try {
      await translateEventError(
        thrown(
          new EventRejectedError('capability', 'no', {
            featureKey: 'event.online',
            reason: 'plan',
            upgradePath: '/plans',
          }),
        ),
      );
      expect.unreachable();
    } catch (error) {
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        reason: 'plan',
        upgradePath: '/plans',
      });
    }
  });

  it('maps the draft module’s refusals too, and passes anything else through', async () => {
    await expect(
      translateEventError(thrown(new EventDraftRejectedError('not_found', 'x'))),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      translateEventError(thrown(new EventDraftRejectedError('not_supported', 'x'))),
    ).rejects.toBeInstanceOf(BadRequestException);
    const boom = new TypeError('other');
    await expect(translateEventError(thrown(boom))).rejects.toBe(boom);
    expect(await translateEventError(async () => 'ok')).toBe('ok');
  });
});

function buildErasure(store: FakeEventStore) {
  const drafts = { deleteForUser: vi.fn(async () => 1), allForUser: vi.fn(async () => []) };
  const registry = { register: vi.fn() };
  const events = Object.assign(store, {
    deleteParticipationsFor: vi.fn(async () => 2),
    deleteHostingsFor: vi.fn(async () => 1),
    organizedBy: vi.fn(async (userId: string) =>
      [...store.eventRows.values()].filter((row) => row.organizerUserId === userId),
    ),
    participationsOf: vi.fn(async () => []),
  });
  const contributor = new EventDraftDataRightsContributor(
    drafts as never,
    registry as never,
    events as never,
    { deleteForOwner: async () => 0, listFor: async () => ({ rows: [], total: 0 }) } as never,
    { eraseUser: async () => 0, forUser: async () => [] } as never,
    fakeDataSource(),
  );
  contributor.onModuleInit();
  const contract = registry.register.mock.calls[0]?.[0] as {
    erase: (id: string) => Promise<unknown>;
    exportFor: (id: string) => Promise<unknown>;
  };
  return { contract, store };
}

describe('erasure and export (AUTH-6)', () => {
  it('deletes an organizer’s drafts, cancels an upcoming event and releases the rest', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ id: 'e1', status: 'draft' }));
    store.seed(
      eventRow({
        id: 'e2',
        status: 'published',
        publishedAt: new Date(),
        startsAt: new Date(Date.now() + 24 * HOUR),
      }),
    );
    store.seed(
      eventRow({
        id: 'e3',
        status: 'published',
        publishedAt: new Date(),
        startsAt: new Date(Date.now() - 24 * HOUR),
      }),
    );
    const { contract } = buildErasure(store);

    expect(await contract.erase(ORGANIZER)).toEqual({
      removed: {
        event_drafts: 1,
        event_participants: 2,
        event_hosts: 1,
        event_cohosts: 0,
        // P87b · `EVT-10`.
        event_templates: 0,
        events: 1,
      },
      retained: { events: 2 },
    });
    expect(store.eventRows.has('e1')).toBe(false);
    expect(store.eventRows.get('e2')).toMatchObject({
      status: 'cancelled',
      cancelReason: ERASURE_CANCEL_REASON,
      organizerUserId: null,
    });
    // An event that already happened stays the record it is.
    expect(store.eventRows.get('e3')).toMatchObject({ status: 'published', organizerUserId: null });
  });

  it('exports the events a person organized', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    const { contract } = buildErasure(store);
    expect(await contract.exportFor(ORGANIZER)).toMatchObject({
      organizedEvents: [{ id: EVENT, type: 'standard', status: 'published' }],
      participations: [],
    });
  });
});

describe('CONTACT_VAULT', () => {
  const { keys: material, ready } = realKeyMaterial();
  const vault = new ContactVaultService(new PiiCipher(material), new BlindIndex(material));

  beforeAll(async () => {
    // The key file is read in `onModuleInit`, exactly as it is at boot.
    await ready;
  });

  it('seals and opens a contact, and never stores it in the clear', () => {
    const sealed = vault.seal('event_participants.email', ' ada@example.test ');
    expect(sealed.envelope.toString('utf8')).not.toContain('ada@example.test');
    expect(vault.open('event_participants.email', sealed.envelope)).toBe('ada@example.test');
  });

  it('indexes an address exactly as users.email_index does, so P46 can find the account', () => {
    const blind = new BlindIndex(material);
    expect(vault.seal('event_participants.email', 'Ada@Example.test').index).toBe(
      blind.forEmail('ada@example.test'),
    );
    expect(vault.seal('event_participants.phone', '+44 20 7946 0958').index).toBe(
      blind.forPhone('+442079460958'),
    );
  });

  it('refuses to open a value under the other column’s AAD', () => {
    const sealed = vault.seal('event_participants.email', 'ada@example.test');
    expect(() => vault.open('event_participants.phone', sealed.envelope)).toThrow();
  });
});

describe('GROUP_EVENTS', () => {
  it('answers a group’s state, a batch of them, its members and one membership', async () => {
    const row = {
      id: GROUP,
      status: 'approved',
      visibility: 'private',
      name: 'Bakers',
      slug: 'bakers',
    };
    const store = {
      findById: vi.fn(async (id: string) => (id === GROUP ? row : undefined)),
      findMany: vi.fn(async () => new Map([[GROUP, row]])),
      activeMemberIds: vi.fn(async () => [MEMBER]),
      member: vi.fn(async (_group: string, user: string) =>
        user === MEMBER ? { status: 'active' } : { status: 'banned' },
      ),
    };
    const provider = new GroupEventsProvider(store as never);

    expect(await provider.contextFor(GROUP)).toEqual({
      status: 'approved',
      visibility: 'private',
      name: 'Bakers',
      slug: 'bakers',
    });
    expect(await provider.contextFor('nope')).toBeUndefined();
    expect((await provider.contextsFor([GROUP, GROUP])).size).toBe(1);
    expect(await provider.activeMemberIds(GROUP)).toEqual([MEMBER]);
    expect(await provider.isActiveMember(GROUP, MEMBER)).toBe(true);
    // A banned member is not a member.
    expect(await provider.isActiveMember(GROUP, OUTSIDER)).toBe(false);
  });
});

function buildDrafts(eligible: readonly string[]) {
  const store = {
    findOpen: vi.fn(async () => undefined),
    insert: vi.fn(async (draft: Record<string, unknown>) => ({
      id: 'd1',
      createdAt: new Date(),
      convertedEventId: null,
      matchId: null,
      inviteeUserId: null,
      ...draft,
    })),
    setVenue: vi.fn(async () => undefined),
    findById: vi.fn(),
  };
  const products = {
    getPublic: vi.fn(async () => ({ businessId: BUSINESS, categoryId: null, currency: 'EUR' })),
  };
  const venues = { isEligibleVenue: vi.fn(async (id: string) => eligible.includes(id)) };
  return {
    service: new EventDraftService(
      {} as never,
      store as never,
      products as never,
      venues as never,
      { isOn: vi.fn(async () => false) } as never,
      { get: vi.fn(async () => 'EUR') } as never,
      { counterpartOf: vi.fn(async () => null) } as never,
      { displayNamesOf: vi.fn(async () => new Map()) } as never,
    ),
    store,
  };
}

const ACTOR = { userId: ORGANIZER, entitlement: { userId: ORGANIZER } };

describe('EventDraftService — P43 options', () => {
  const OTHER_VENUE = 'dddddddd-0000-4000-8000-000000000002';

  it('asks the suggest_a_date flag before anything about a matchId (P69)', async () => {
    await expect(
      buildDrafts([BUSINESS]).service.create(ACTOR, {
        type: 'date',
        fromProductId: PRODUCT,
        matchId: MEMBER,
      }),
    ).rejects.toMatchObject({ reason: 'flag' });
  });

  it('uses a preselected venue when it is bookable, and refuses one that is not', async () => {
    const { service, store } = buildDrafts([BUSINESS, OTHER_VENUE]);
    const draft = await service.create(ACTOR, {
      type: 'meetup',
      fromProductId: PRODUCT,
      venueBusinessId: OTHER_VENUE,
    });
    expect(draft.venueBusinessId).toBe(OTHER_VENUE);
    expect(store.insert).toHaveBeenCalledWith(
      expect.objectContaining({ venueBusinessId: OTHER_VENUE, themeProductIds: [PRODUCT] }),
    );

    await expect(
      buildDrafts([BUSINESS]).service.create(ACTOR, {
        type: 'meetup',
        fromProductId: PRODUCT,
        venueBusinessId: OTHER_VENUE,
      }),
    ).rejects.toMatchObject({ reason: 'venue_ineligible' });
  });

  it('points an existing open draft at the newly preselected venue', async () => {
    const { service, store } = buildDrafts([BUSINESS, OTHER_VENUE]);
    store.findOpen.mockResolvedValueOnce({
      id: 'd1',
      type: 'meetup',
      fromProductId: PRODUCT,
      themeProductIds: [PRODUCT],
      venueBusinessId: BUSINESS,
      categoryId: null,
      currency: 'EUR',
      createdAt: new Date(),
    } as never);

    const draft = await service.create(ACTOR, {
      type: 'meetup',
      fromProductId: PRODUCT,
      venueBusinessId: OTHER_VENUE,
    });
    expect(store.setVenue).toHaveBeenCalledWith('d1', OTHER_VENUE);
    expect(draft.venueBusinessId).toBe(OTHER_VENUE);
  });

  it('opens a draft for conversion only for its owner and only while unconverted', async () => {
    const { service, store } = buildDrafts([]);
    store.findById.mockResolvedValueOnce({
      id: 'd1',
      createdBy: ORGANIZER,
      convertedEventId: null,
    });
    await expect(service.openForConversion(ORGANIZER, 'd1')).resolves.toMatchObject({ id: 'd1' });

    store.findById.mockResolvedValueOnce({
      id: 'd1',
      createdBy: ORGANIZER,
      convertedEventId: EVENT,
    });
    await expect(service.openForConversion(ORGANIZER, 'd1')).rejects.toMatchObject({
      reason: 'not_found',
    });

    store.findById.mockResolvedValueOnce({ id: 'd1', createdBy: MEMBER, convertedEventId: null });
    await expect(service.openForConversion(ORGANIZER, 'd1')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('the event_type_rules upsert', () => {
  it('writes every catalogued kind and removes any the catalogue dropped', async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    await upsertEventTypeRules({
      query: async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      },
    });

    expect(queries).toHaveLength(2);
    expect(queries[0]?.sql).toContain('ON CONFLICT (type) DO UPDATE');
    expect((queries[0]?.params[0] as string[] | undefined)?.toSorted()).toEqual([
      'community',
      'date',
      'elite_only',
      'fundraising',
      'meetup',
      'network',
      'standard',
      'template',
    ]);
    // A kind with no flag is sent as '' and stored as NULL by NULLIF.
    expect(queries[0]?.params[2]).toContain('');
    expect(queries[1]?.sql).toContain('DELETE FROM event_type_rules');
  });
});
