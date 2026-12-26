/**
 * TASK-241a/b acceptance (`RST-5`; PRD §12 q1348, ADR-180 §1): units follow the
 * offer until the venue lays its space out; a layout is replaced whole, its offers'
 * counts follow it, and a unit is retired, never deleted.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VenueLayoutWrite, VenueUnitStatus } from '@jeiger/contracts';
import { FindOperator } from 'typeorm';

import { BusinessVenueTypeRow } from '../../../src/modules/business/venue/business-venue-type.entity.js';
import { VenueSpaceRow } from '../../../src/modules/business/venue/venue-unit.entity.js';
import {
  DEFAULT_VENUE_LANE_RULES,
  VenueUnitsService,
} from '../../../src/modules/business/venue/venue-units.service.js';

const VENUE = '10000000-0000-4000-8000-000000000001';
const PICKLE = '20000000-0000-4000-8000-000000000001';
const GOLF = '20000000-0000-4000-8000-000000000002';
const GYM = '30000000-0000-4000-8000-000000000001';
const UNKNOWN = '90000000-0000-4000-8000-000000000009';
const unitId = (n: number) => `40000000-0000-4000-8000-00000000000${String(n)}`;

type Row = Record<string, unknown>;

const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([key, wanted]) =>
    wanted instanceof FindOperator
      ? (wanted.value as unknown as unknown[]).includes(row[key])
      : row[key] === wanted,
  );

/** An in-memory repository of the calls the service makes. */
function table(rows: Row[], prefix: string) {
  let next = 0;
  const add = (row: Row) => {
    next += 1;
    const saved = { id: `${prefix}-${String(next)}`, ...row };
    rows.push(saved);
    return saved;
  };
  return {
    find: async ({ where }: { where: Row }) =>
      rows.filter((row) => matches(row, where)).map((row) => structuredClone(row)),
    create: (row: Row) => row,
    save: async (row: Row) => add(row),
    insert: async (row: Row) => add(row),
    update: async (where: Row, patch: Row) => {
      for (const row of rows) if (matches(row, where)) Object.assign(row, patch);
    },
  };
}

const unit = (n: number, over: Row = {}): Row => ({
  id: unitId(n),
  businessId: VENUE,
  venueTypeId: PICKLE,
  spaceId: GYM,
  label: `Court ${String(n)}`,
  cells: [n],
  status: 'active' satisfies VenueUnitStatus,
  position: n - 1,
  ...over,
});

function setup() {
  const state = {
    flags: { venue_units: true, venue_shared_space: true } as Record<string, boolean>,
    offers: [{ businessId: VENUE, venueTypeId: PICKLE, units: 2 }] as Row[],
    spaces: [{ id: GYM, businessId: VENUE, name: 'Gym', cells: 4, position: 0 }] as Row[],
    units: [unit(1), unit(2)],
    details: [] as Row[],
    lanes: [] as Row[],
    facts: [] as Row[],
    owned: [{ id: unitId(1) }] as Row[],
    types: new Map<string, { unitNoun: string; bookingModel?: string }>([
      [PICKLE, { unitNoun: 'court' }],
      [GOLF, { unitNoun: 'tee', bookingModel: 'places' }],
    ]),
  };
  const query = vi.fn(async (sql: string, _params?: readonly unknown[]): Promise<Row[]> => {
    if (sql.includes('FROM venue_unit_details')) return state.details;
    if (sql.includes('SELECT id FROM venue_units')) return state.owned;
    if (sql.includes('JOIN venue_spaces')) return state.facts;
    if (sql.includes('SELECT turnaround_minutes')) return state.lanes;
    return [];
  });
  const offers = table(state.offers, 'offer');
  const spaces = table(state.spaces, 'space');
  const units = table(state.units, 'unit');
  const getRepository = (entity: unknown) =>
    entity === BusinessVenueTypeRow ? offers : entity === VenueSpaceRow ? spaces : units;
  const transaction = vi.fn(async (run: (m: unknown) => unknown) => run({ getRepository, query }));
  const audit = { record: vi.fn(async (_entry: unknown, _manager: unknown) => undefined) };
  const events = { updated: vi.fn(async (_event: unknown) => undefined) };
  const service = new VenueUnitsService(
    { getRepository, query, transaction } as never,
    {
      get: async (id: string) => state.types.get(id),
      getMany: async () => state.types,
    } as never,
    { isOn: async (key: string) => state.flags[key] === true } as never,
    audit as never,
    events as never,
  );
  return { service, state, query, transaction, audit, events };
}

let h: ReturnType<typeof setup>;
beforeEach(() => {
  h = setup();
});

const active = () =>
  h.state.units.filter((row) => row['status'] === 'active').map((row) => row['label']);

describe('units follow the offer', () => {
  it('writes nothing when they already agree', async () => {
    await h.service.ensure(VENUE);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('writes nothing while the flag is off', async () => {
    h.state.flags['venue_units'] = false;
    h.state.units.length = 0;
    await h.service.ensure(VENUE);
    expect(h.state.units).toEqual([]);
  });

  it('adds the missing units, each on its own space, skipping a label in use', async () => {
    h.state.units[1] = unit(2, { label: 'Court 3', status: 'retired' });
    Object.assign(h.state.offers[0] ?? {}, { units: 3 });
    await h.service.ensure(VENUE);
    expect(active()).toEqual(['Court 1', 'Court 2', 'Court 4']);
    expect(h.state.spaces.map((space) => space['name'])).toEqual(['Gym', 'Court 2', 'Court 4']);
    expect(h.state.units.at(-1)).toMatchObject({ cells: [1], position: 3 });
  });

  it('retires the last units when the offer shrinks, and all of a type dropped', async () => {
    h.state.units.push(unit(3, { venueTypeId: GOLF, label: 'Tee 1' }));
    Object.assign(h.state.offers[0] ?? {}, { units: 1 });
    await h.service.ensure(VENUE);
    expect(active()).toEqual(['Court 1']);
    expect(h.state.units).toHaveLength(3);
  });

  it('names a unit of an unknown type plainly', async () => {
    h.state.types.clear();
    h.state.units.length = 0;
    Object.assign(h.state.offers[0] ?? {}, { units: 1 });
    await h.service.ensure(VENUE);
    expect(active()).toEqual(['Unit 1']);
  });
});

describe('reading the venue’s space', () => {
  it('lists active units first, and details only on a described one', async () => {
    h.state.units[0] = unit(1, { status: 'retired' });
    h.state.units.push(unit(3, { position: 1 }), unit(4, { position: 0 }));
    Object.assign(h.state.offers[0] ?? {}, { units: 3 });
    h.state.details = [
      { unit_id: unitId(2), sports: ['pickleball'], indoor: true, tier: 'vip', surface: 'wood' },
    ];
    const layout = await h.service.layout(VENUE);
    expect(layout.spaces).toEqual([{ id: GYM, name: 'Gym', cells: 4, position: 0 }]);
    expect(layout.units[0]?.id).toBe(unitId(4));
    expect(layout.units.at(-1)).toMatchObject({ id: unitId(1), status: 'retired' });
    expect(layout.units.find((row) => row.id === unitId(2))).toMatchObject({
      details: { sports: ['pickleball'], indoor: true, surface: 'wood' },
    });
    expect(layout.units[0]).not.toHaveProperty('details');
  });

  it('gives the booking side numbers, for one type or all', async () => {
    h.state.facts = [
      {
        id: unitId(1),
        venue_type_id: PICKLE,
        space_id: GYM,
        cell_base: '3',
        label: 'Court 1',
        cells: ['1', '2'],
        status: 'active',
        position: '0',
      },
    ];
    expect(await h.service.unitsOf(VENUE)).toEqual([
      expect.objectContaining({ cellBase: 3, cells: [1, 2], position: 0 }),
    ]);
    expect(h.query).toHaveBeenLastCalledWith(expect.any(String), [VENUE, null]);
    await h.service.unitsOf(VENUE, PICKLE);
    expect(h.query).toHaveBeenLastCalledWith(expect.any(String), [VENUE, PICKLE]);
  });

  it('reads a type’s allocation rules, and the old behaviour where none are stated', async () => {
    expect(await h.service.laneRules(VENUE, UNKNOWN)).toEqual(DEFAULT_VENUE_LANE_RULES);
    h.state.lanes = [{ turnaround_minutes: 15, max_per_unit: 6, adjacency: 'required' }];
    expect(await h.service.laneRules(VENUE, GOLF)).toEqual({
      turnaroundMinutes: 15,
      maxPerUnit: 6,
      adjacency: 'required',
      bookingModel: 'places',
    });
    h.state.lanes = [{ turnaround_minutes: 0, max_per_unit: null, adjacency: 'sideways' }];
    expect(await h.service.laneRules(VENUE, PICKLE)).toEqual(DEFAULT_VENUE_LANE_RULES);
  });
});

describe('describing a unit', () => {
  const described = {
    sports: [' tennis ', 'tennis', ' '],
    indoor: false,
    tier: 'regular' as const,
  };

  it('keeps each sport once and a trimmed surface, audited and announced', async () => {
    expect(
      await h.service.setDetails(VENUE, unitId(1), { ...described, surface: ' clay ' }, 'owner-1'),
    ).toEqual({ sports: ['tennis'], indoor: false, tier: 'regular', surface: 'clay' });
    expect(h.audit.record).toHaveBeenCalledOnce();
    expect(h.events.updated).toHaveBeenCalledWith({
      businessId: VENUE,
      change: 'venue',
      actorId: 'owner-1',
    });
  });

  it('reads an empty surface as none', async () => {
    for (const surface of [null, '  ']) {
      // oxlint-disable-next-line no-await-in-loop -- two short writes
      const saved = await h.service.setDetails(VENUE, unitId(1), { ...described, surface }, null);
      expect(saved?.surface).toBeNull();
    }
  });

  it('writes nothing for a unit that is not the venue’s', async () => {
    h.state.owned = [];
    expect(
      await h.service.setDetails(VENUE, UNKNOWN, { ...described, surface: null }, null),
    ).toBeUndefined();
    expect(h.transaction).not.toHaveBeenCalled();
  });
});

describe('replacing the layout', () => {
  const layout: VenueLayoutWrite = {
    spaces: [
      { id: GYM, ref: 'gym', name: 'Main gym', cells: 4 },
      { id: null, ref: 'annex', name: 'Annex', cells: 2 },
    ],
    units: [
      { id: unitId(1), venueTypeId: PICKLE, spaceRef: 'gym', label: 'Full court', cells: [2, 1] },
      { id: null, venueTypeId: PICKLE, spaceRef: 'annex', label: 'Annex A', cells: [1] },
      { id: null, venueTypeId: PICKLE, spaceRef: 'annex', label: 'Annex B', cells: [2] },
    ],
  };

  it('writes spaces and units whole, retires the rest and moves the offer’s count', async () => {
    const saved = await h.service.replaceLayout(VENUE, layout, 'owner-1');
    expect(saved.spaces.map((space) => space.name)).toEqual(['Main gym', 'Annex']);
    expect(active()).toEqual(['Full court', 'Annex A', 'Annex B']);
    expect(h.state.units.find((row) => row['id'] === unitId(1))).toMatchObject({
      cells: [1, 2],
      spaceId: GYM,
    });
    expect(h.state.units.find((row) => row['id'] === unitId(2))).toMatchObject({
      status: 'retired',
    });
    expect(h.state.offers[0]).toMatchObject({ units: 3 });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        before: { spaces: 1, units: 2 },
        after: { spaces: 2, units: 3 },
      }),
      expect.anything(),
    );
    expect(h.events.updated).toHaveBeenCalledOnce();
  });

  it('leaves a count that already matches', async () => {
    await h.service.replaceLayout(
      VENUE,
      {
        spaces: [{ id: GYM, ref: 'gym', name: 'Gym', cells: 4 }],
        units: [1, 2].map((n) => ({
          id: unitId(n),
          venueTypeId: PICKLE,
          spaceRef: 'gym',
          label: `Court ${String(n)}`,
          cells: [n],
        })),
      },
      null,
    );
    expect(h.state.offers[0]).toMatchObject({ units: 2 });
    expect(active()).toEqual(['Court 1', 'Court 2']);
  });

  it('refuses rows that are not the venue’s and a type it does not offer', async () => {
    const refused = await h.service
      .replaceLayout(
        VENUE,
        {
          spaces: [{ id: UNKNOWN, ref: 'x', name: 'X', cells: 1 }],
          units: [{ id: unitId(9), venueTypeId: GOLF, spaceRef: 'x', label: 'Tee', cells: [1] }],
        },
        null,
      )
      .catch((error: unknown) => error);
    expect(
      (refused as { fieldErrors: { path: string; code: string }[] }).fieldErrors.map(
        ({ path, code }) => [path, code],
      ),
    ).toEqual([
      ['spaces.0.id', 'not_found'],
      ['units.0.id', 'not_found'],
      ['units.0.venueTypeId', 'not_offered'],
      ['units', 'required'],
    ]);
    expect(active()).toEqual(['Court 1', 'Court 2']);
  });

  it('refuses a malformed layout, and any while the flag is off', async () => {
    await expect(
      h.service.replaceLayout(
        VENUE,
        { ...layout, spaces: [{ id: null, ref: '', name: 'X', cells: 0 }] },
        null,
      ),
    ).rejects.toMatchObject({ name: 'VenueLayoutProblemsError' });
    h.state.flags['venue_shared_space'] = false;
    await expect(h.service.replaceLayout(VENUE, layout, null)).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(h.transaction).not.toHaveBeenCalled();
  });
});
