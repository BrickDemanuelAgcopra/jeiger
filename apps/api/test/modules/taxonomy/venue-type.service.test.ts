/**
 * TASK-240 acceptance (`TAX-5`, PRD §12 q1347, ADR-179): the administrator writes
 * venue types, audited and announced; a disabled type is still read but offered to
 * nobody new; a type is open to the businesses under its categories.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VenueTypeWrite } from '@jeiger/contracts';

import { TAXONOMY_AUDIT_ACTIONS } from '../../../src/modules/taxonomy/taxonomy.constants.js';
import type { VenueTypeRow } from '../../../src/modules/taxonomy/venue-types/venue-type.entity.js';
import { VenueTypeService } from '../../../src/modules/taxonomy/venue-types/venue-type.service.js';

const SPORT = 'cat-sport';
const COURTS = 'cat-courts';
const TOPIC = 'cat-topic';

function row(over: Partial<VenueTypeRow> = {}): VenueTypeRow {
  return {
    id: 'type-1',
    key: 'pickleball',
    kind: 'sport',
    name: 'Pickleball court',
    description: null,
    unitNoun: 'court',
    bookingModel: 'exclusive',
    status: 'active',
    position: 1,
    categoryIds: [],
    facilityFields: [],
    eventFields: [],
    updatedAt: new Date('2027-01-01T00:00:00.000Z'),
    ...over,
  } as VenueTypeRow;
}

const WRITE = {
  key: 'padel',
  kind: 'sport',
  name: 'Padel court',
  unitNoun: 'court',
} as VenueTypeWrite;

function setup(rows: VenueTypeRow[]) {
  const builder = { where: vi.fn(() => builder), getMany: async () => rows };
  const repository = {
    find: async () => rows,
    findOne: async ({ where }: { where: { id: string } }) =>
      rows.find((entry) => entry.id === where.id) ?? null,
    count: async ({ where }: { where: { key: string } }) =>
      rows.filter((entry) => entry.key === where.key).length,
    create: (entry: object) => entry,
    save: async (entry: object) => ({ id: 'type-new', updatedAt: new Date(0), ...entry }),
    createQueryBuilder: () => builder,
  };
  const manager = { getRepository: () => repository };
  const kinds: Record<string, string> = { [SPORT]: 'business', [COURTS]: 'business', [TOPIC]: 'x' };
  const audit = { record: vi.fn(async (_entry: unknown, _manager: unknown) => undefined) };
  const events = { publish: vi.fn(async (_event: unknown) => undefined) };
  const service = new VenueTypeService(
    {
      getRepository: () => repository,
      transaction: async (run: (m: unknown) => unknown) => run(manager),
    } as never,
    {
      findById: async (id: string) => (kinds[id] === undefined ? undefined : { kind: kinds[id] }),
      ancestors: async (id: string) => (id === COURTS ? [{ id: COURTS }, { id: SPORT }] : [{ id }]),
    } as never,
    audit as never,
    events as never,
  );
  return { service, audit, events, builder };
}

let h: ReturnType<typeof setup>;
beforeEach(() => {
  h = setup([
    row(),
    row({ id: 'type-2', key: 'golf', categoryIds: [SPORT] }),
    row({ id: 'type-3', key: 'squash', status: 'disabled' }),
  ]);
});

describe('reading venue types', () => {
  it('lists every type for the console and only active ones for a venue', async () => {
    expect((await h.service.listAll()).map((type) => type.id)).toEqual([
      'type-1',
      'type-2',
      'type-3',
    ]);
    expect((await h.service.listActive()).map((type) => type.id)).toEqual(['type-1', 'type-2']);
  });

  it('still reads a disabled type by id, and nothing for an unknown one', async () => {
    expect(await h.service.get('type-3')).toMatchObject({
      status: 'disabled',
      updatedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(await h.service.get('type-9')).toBeUndefined();
  });

  it('reads many at once, each id asked for once', async () => {
    expect(await h.service.getMany([])).toEqual(new Map());
    expect(h.builder.where).not.toHaveBeenCalled();
    const many = await h.service.getMany(['type-1', 'type-1']);
    expect(many.get('type-1')?.key).toBe('pickleball');
    expect(h.builder.where).toHaveBeenCalledWith(expect.any(String), { ids: ['type-1'] });
  });

  it('opens a type to a business beneath its category, and an uncategorised one to all', async () => {
    expect((await h.service.openTo([COURTS])).map((type) => type.id)).toEqual(['type-1', 'type-2']);
    expect((await h.service.openTo([])).map((type) => type.id)).toEqual(['type-1']);
  });
});

describe('writing venue types', () => {
  it('creates one with its defaults, audited and announced', async () => {
    expect(await h.service.create(WRITE, 'admin-1')).toMatchObject({
      id: 'type-new',
      key: 'padel',
      description: null,
      bookingModel: 'exclusive',
      status: 'active',
      position: 0,
      categoryIds: [],
      facilityFields: [],
      eventFields: [],
    });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin-1',
        action: TAXONOMY_AUDIT_ACTIONS.venueTypeCreate,
        before: null,
      }),
      expect.anything(),
    );
    expect(h.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'type-new', actorId: 'admin-1' }),
    );
  });

  it('creates one as stated', async () => {
    const stated = {
      ...WRITE,
      description: 'Glass walls',
      bookingModel: 'places' as const,
      status: 'disabled' as const,
      position: 7,
      categoryIds: [SPORT],
      facilityFields: [],
      eventFields: [],
    };
    expect(await h.service.create(stated, null)).toMatchObject(stated);
  });

  it('refuses a key in use and a category no business is filed under', async () => {
    await expect(h.service.create({ ...WRITE, key: 'golf' }, null)).rejects.toMatchObject({
      field: 'key',
    });
    await expect(h.service.create({ ...WRITE, categoryIds: [TOPIC] }, null)).rejects.toMatchObject({
      field: 'categoryIds',
    });
    await expect(
      h.service.update('type-1', { categoryIds: ['cat-unknown'] }, null),
    ).rejects.toMatchObject({ field: 'categoryIds' });
    expect(h.events.publish).not.toHaveBeenCalled();
  });

  it('changes only what the patch names, and audits both sides', async () => {
    expect(await h.service.update('type-1', { name: 'Pickle' }, 'admin-1')).toMatchObject({
      key: 'pickleball',
      name: 'Pickle',
      position: 1,
    });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: TAXONOMY_AUDIT_ACTIONS.venueTypeUpdate,
        before: expect.objectContaining({ name: 'Pickleball court' }),
        after: expect.objectContaining({ name: 'Pickle' }),
      }),
      expect.anything(),
    );
  });

  it('takes a patch of everything', async () => {
    const patch = {
      key: 'pickle',
      kind: 'sport' as const,
      description: 'Indoor',
      unitNoun: 'lane',
      bookingModel: 'places' as const,
      status: 'disabled' as const,
      position: 9,
      categoryIds: [COURTS],
      facilityFields: [],
      eventFields: [],
    };
    expect(await h.service.update('type-1', patch, null)).toMatchObject({
      ...patch,
      name: 'Pickleball court',
    });
  });

  it('keeps its own key, refuses another’s, and finds no unknown type', async () => {
    expect(await h.service.update('type-1', { key: 'pickleball' }, null)).toMatchObject({
      key: 'pickleball',
    });
    await expect(h.service.update('type-1', { key: 'golf' }, null)).rejects.toMatchObject({
      field: 'key',
    });
    await expect(h.service.update('type-9', { name: 'X' }, null)).rejects.toThrow('type-9');
  });
});
