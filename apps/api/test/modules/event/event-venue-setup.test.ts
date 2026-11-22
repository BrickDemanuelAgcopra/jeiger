/**
 * TASK-240 (`EVT-21`, PRD §12 q1347): an event's venue set-up — the type must
 * be one the venue offers (or any type for an address), the answers fit the
 * type's event fields, and a set-up the venue no longer offers reads as none.
 */

import { describe, expect, it, vi } from 'vitest';
import type { VenueType } from '@jeiger/contracts';

import {
  EventVenueSetupService,
  VenueSetupProblemsError,
} from '../../../src/modules/event/venue-setup/event-venue-setup.service.js';

const EVENT = 'eeeeeeee-0000-4000-8000-000000000001';
const VENUE = 'dddddddd-0000-4000-8000-000000000001';
const PICKLEBALL = '11111111-0000-4000-8000-000000000001';
const HOTEL = '11111111-0000-4000-8000-000000000002';

const type = (id: string, name: string): VenueType => ({
  id,
  key: name.toLowerCase().replaceAll(' ', '-'),
  kind: 'sport',
  name,
  description: null,
  unitNoun: 'court',
  status: 'active',
  position: 0,
  categoryIds: [],
  facilityFields: [],
  eventFields: [
    { key: 'courts', label: 'Courts', type: 'number', required: true, min: 1, max: 8 },
    {
      key: 'play',
      label: 'Play',
      type: 'single_select',
      required: true,
      options: [
        { key: 'singles', label: 'Singles' },
        { key: 'doubles', label: 'Doubles' },
      ],
    },
  ],
  updatedAt: '2026-11-21T00:00:00.000Z',
});

function harness(options: { flag?: boolean; venue?: string | null } = {}) {
  const rows = new Map<string, { eventId: string; venueTypeId: string; details: object }>();
  const repository = {
    findOne: vi.fn(
      async ({ where }: { where: { eventId: string } }) => rows.get(where.eventId) ?? null,
    ),
    delete: vi.fn(async ({ eventId }: { eventId: string }) => rows.delete(eventId)),
    upsert: vi.fn(async (row: { eventId: string; venueTypeId: string; details: object }) => {
      rows.set(row.eventId, row);
    }),
  };
  const event = {
    id: EVENT,
    venueBusinessId: options.venue === undefined ? VENUE : options.venue,
    status: 'draft',
  };
  const types = new Map([
    [PICKLEBALL, type(PICKLEBALL, 'Pickleball court')],
    [HOTEL, type(HOTEL, 'Hotel')],
  ]);
  const service = new EventVenueSetupService(
    { getRepository: () => repository } as never,
    { loadEditable: vi.fn(async () => event), loadVisible: vi.fn(async () => event) } as never,
    {
      get: vi.fn(async (id: string) => types.get(id)),
      listActive: vi.fn(async () => [...types.values()]),
    } as never,
    {
      // The venue offers pickleball only.
      summariesFor: vi.fn(
        async () =>
          new Map([
            [
              VENUE,
              [
                {
                  id: PICKLEBALL,
                  key: 'pickleball-court',
                  kind: 'sport',
                  name: 'Pickleball court',
                  unitNoun: 'court',
                  units: 4,
                },
              ],
            ],
          ]),
      ),
    } as never,
    { isOn: vi.fn(async () => options.flag ?? true) } as never,
  );
  return { service, rows, event };
}

describe('event venue set-up', () => {
  it('saves answers that fit the type the venue offers', async () => {
    const { service, rows } = harness();
    const setup = await service.write('u1', EVENT, {
      venueTypeId: PICKLEBALL,
      details: { courts: 2, play: 'doubles' },
    });
    expect(setup.venueTypeId).toBe(PICKLEBALL);
    expect(setup.details).toEqual({ courts: 2, play: 'doubles' });
    expect(rows.get(EVENT)?.venueTypeId).toBe(PICKLEBALL);
  });

  it('refuses a type the venue does not offer', async () => {
    const { service } = harness();
    await expect(
      service.write('u1', EVENT, { venueTypeId: HOTEL, details: {} }),
    ).rejects.toBeInstanceOf(VenueSetupProblemsError);
  });

  it('offers every active type for an address', async () => {
    const { service } = harness({ venue: null });
    const setup = await service.write('u1', EVENT, {
      venueTypeId: HOTEL,
      details: { courts: 1, play: 'singles' },
    });
    expect(setup.choices.map((choice) => choice.id)).toEqual([PICKLEBALL, HOTEL]);
  });

  it('names each answer that does not fit', async () => {
    const { service } = harness();
    try {
      await service.write('u1', EVENT, { venueTypeId: PICKLEBALL, details: { courts: 20 } });
      expect.unreachable();
    } catch (error) {
      expect((error as VenueSetupProblemsError).fieldErrors.map((problem) => problem.path)).toEqual(
        ['details.courts', 'details.play'],
      );
    }
  });

  it('reads a set-up the venue no longer offers as none', async () => {
    const { service, rows, event } = harness({ venue: null });
    rows.set(EVENT, { eventId: EVENT, venueTypeId: HOTEL, details: { courts: 1 } });
    event.venueBusinessId = VENUE;
    const setup = await service.read('u1', EVENT);
    expect(setup.venueTypeId).toBeNull();
    expect(setup.details).toEqual({});
  });

  it('refuses every write while venue_types is off', async () => {
    const { service } = harness({ flag: false });
    await expect(
      service.write('u1', EVENT, { venueTypeId: null, details: {} }),
    ).rejects.toMatchObject({
      reason: 'invalid',
    });
  });
});
