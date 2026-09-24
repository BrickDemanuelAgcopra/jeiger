/**
 * `/admin/events` — §40's Events console (P55 · TASK-055).
 *
 * Three things are worth asserting about a console that is six screens over one
 * route:
 *
 * 1. **each screen's filter reaches the store unchanged**, because a filter
 *    that silently does not arrive is a screen showing every event while
 *    claiming to show one kind;
 * 2. **`/rules` reads the flag rather than the catalogue**, or an operator is
 *    told a kind is available when the switch is off;
 * 3. **`GET rules` is declared before `GET :eventId`**, or Nest parses the
 *    literal as a uuid and the page 400s — the defect P54 hit with `/routing`.
 */

import { describe, expect, it, vi } from 'vitest';
import { EVENT_TYPE_RULES } from '@jeiger/contracts';

import { AdminEventsController } from '../../../src/modules/event/admin-events.controller.js';

const NOW = new Date('2026-09-15T10:00:00.000Z');

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'e1',
    type: 'meetup',
    status: 'published',
    state: 'Draft',
    groupId: null,
    organizerUserId: 'u1',
    title: 'Run',
    startsAt: NOW,
    durationMin: 60,
    timezone: 'Europe/Berlin',
    format: 'in_person',
    isPaid: false,
    venueBusinessId: null,
    currency: 'EUR',
    createdFromProductId: null,
    costSchemeId: null,
    seriesId: null,
    occurrenceStartsAt: null,
    publishedAt: NOW,
    cancelledAt: null,
    cancelReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function build(
  over: {
    adminList?: unknown;
    findById?: unknown;
    isOn?: unknown;
    listForAdmin?: unknown;
    templateFindById?: unknown;
  } = {},
) {
  const adminList = over.adminList ?? vi.fn(async () => ({ items: [row()], total: 1 }));
  const findById = over.findById ?? vi.fn(async () => row());
  const isOn = over.isOn ?? vi.fn(async () => true);
  const get = vi.fn(async (key: string) =>
    key === 'event.title_max_length' ? 120 : key === 'event.description_max_length' ? 5_000 : 5,
  );
  // P87b · the templates half of the console. Empty unless a test says otherwise.
  const listForAdmin = over.listForAdmin ?? vi.fn(async () => ({ rows: [], total: 0 }));
  const templateFindById = over.templateFindById ?? vi.fn(async () => undefined);
  const versionsOf = vi.fn(async () => []);
  const appliedCounts = vi.fn(async () => new Map<string, number>());
  const maxTemplates = vi.fn(async () => 50);
  const controller = new AdminEventsController(
    { adminList, findById } as never,
    { isOn } as never,
    { get } as never,
    { listForAdmin, findById: templateFindById, versionsOf, appliedCounts } as never,
    { maxTemplates } as never,
  );
  return {
    controller,
    adminList,
    findById,
    isOn,
    get,
    listForAdmin,
    templateFindById,
    appliedCounts,
    maxTemplates,
  };
}

describe('the events list', () => {
  it('passes each §40 screen’s filter through to the store', async () => {
    const { controller, adminList } = build();

    await controller.list({
      type: ['community', 'elite_only'],
      format: ['online', 'hybrid'],
      status: ['published'],
      state: 'Sent',
      isPaid: true,
      recurring: true,
      groupId: 'g1',
      organizerUserId: 'u1',
      q: 'run',
      limit: 10,
      offset: 20,
    } as never);

    expect(adminList).toHaveBeenCalledWith({
      types: ['community', 'elite_only'],
      formats: ['online', 'hybrid'],
      statuses: ['published'],
      state: 'Sent',
      isPaid: true,
      recurring: true,
      groupId: 'g1',
      organizerUserId: 'u1',
      query: 'run',
      limit: 10,
      offset: 20,
    });
  });

  it('sends no filter at all for the All screen, and pages by default', async () => {
    const { controller, adminList } = build();
    await controller.list({} as never);
    // Not `{types: undefined, …}`: an absent key and a key holding `undefined`
    // read the same in JavaScript and differently in a query builder that
    // checks `!== undefined`, and this is the shape the store expects.
    expect(adminList).toHaveBeenCalledWith({ limit: 25, offset: 0 });
  });

  it('distinguishes recurring=false from an absent filter', async () => {
    const { controller, adminList } = build();
    await controller.list({ recurring: false } as never);
    expect(adminList).toHaveBeenCalledWith({ recurring: false, limit: 25, offset: 0 });
  });

  it('carries both state columns and no online bundle', async () => {
    const { controller } = build({
      adminList: vi.fn(async () => ({ items: [row({ state: 'Confirmed' })], total: 1 })),
    });
    const page = await controller.list({} as never);
    const [item] = page.items;
    expect(item?.status).toBe('published');
    expect(item?.state).toBe('Confirmed');
    expect(item).not.toHaveProperty('onlineUrl');
    expect(item).not.toHaveProperty('online');
    expect(item).not.toHaveProperty('description');
  });

  it('answers 404 for an id that names no event', async () => {
    const { controller } = build({ findById: vi.fn(async () => undefined) });
    await expect(controller.read({ eventId: 'nope' } as never)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('the event-type rules', () => {
  it('describes every kind in the catalogue', async () => {
    const { controller } = build();
    const rules = await controller.rules();
    expect(rules.types.map((entry) => entry.type)).toEqual(
      EVENT_TYPE_RULES.map((entry) => entry.type),
    );
  });

  it('reports a gated kind as off when its flag is off, and asks only for gated kinds', async () => {
    const isOn = vi.fn(async (key: string) => key !== 'date_events');
    const { controller } = build({ isOn });
    const rules = await controller.rules();

    expect(rules.types.find((entry) => entry.type === 'date')?.flagOn).toBe(false);
    expect(rules.types.find((entry) => entry.type === 'meetup')?.flagOn).toBe(true);
    // `standard` and `meetup` have no flag; nothing gates them, so nothing is
    // asked about them — an `isOn(null)` would be a lookup that cannot answer.
    expect(isOn).toHaveBeenCalledTimes(
      EVENT_TYPE_RULES.filter((entry) => entry.flagKey !== null).length,
    );
  });

  it('marks the kinds that may not belong to a group and the ones never indexed', async () => {
    const { controller } = build();
    const rules = await controller.rules();
    const date = rules.types.find((entry) => entry.type === 'date');
    const elite = rules.types.find((entry) => entry.type === 'elite_only');
    expect(date?.standaloneOnly).toBe(true);
    expect(date?.unindexed).toBe(true);
    expect(elite?.standaloneOnly).toBe(false);
    expect(elite?.unindexed).toBe(true);
  });

  it('states the limits the consumer form states, from config and not a constant', async () => {
    const { controller, get } = build();
    const rules = await controller.rules();
    expect(rules.limits.titleMaxLength).toBe(120);
    expect(rules.limits.descriptionMaxLength).toBe(5_000);
    expect(get).toHaveBeenCalledWith('event.max_participants', {});
  });

  it('names the capabilities an online, hybrid or paid event needs on top of its kind', async () => {
    const { controller } = build();
    const rules = await controller.rules();
    expect(rules.attributeFeatureKeys).toEqual({
      online: 'event.online',
      hybrid: 'event.hybrid',
      paid: 'event.ticketing',
    });
  });
});

describe('route order', () => {
  it('declares GET rules before GET :eventId', () => {
    /*
     * P54's defect, asserted rather than remembered: Nest registers routes in
     * declaration order, so a literal segment beside a parameterised one is
     * only reachable if it comes first. The source order is the contract.
     */
    const methods = Object.getOwnPropertyNames(AdminEventsController.prototype);
    expect(methods.indexOf('rules')).toBeLessThan(methods.indexOf('read'));
  });
});
