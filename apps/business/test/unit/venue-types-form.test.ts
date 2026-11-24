/**
 * The venue types form's parser (TASK-240, BIZ-8).
 *
 * The form is a set of checkable cards whose controls are named by type id;
 * the write is an array the API refuses by index. These pin both directions:
 * the cards become the body in `available` order with typed answers, and an
 * indexed refusal comes back to the card it belongs to.
 */

import { VenueOffersWriteSchema, type VenueType } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  parseVenueOffersForm,
  VENUE_TYPE_FIELD,
  venueOfferControlOf,
  venueTypeControl,
} from '@/lib/venue-form';

const COURT = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const ROOM = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6d';

function venueType(id: string, overrides: Partial<VenueType> = {}): VenueType {
  return {
    id,
    key: 'pickleball-court',
    kind: 'sport',
    name: 'Pickleball court',
    description: null,
    unitNoun: 'court',
    status: 'active',
    position: 0,
    categoryIds: [],
    facilityFields: [],
    eventFields: [],
    updatedAt: '2026-11-21T00:00:00.000Z',
    ...overrides,
  };
}

const pickleball = venueType(COURT, {
  facilityFields: [
    {
      key: 'setting',
      label: 'Setting',
      type: 'single_select',
      required: true,
      options: [
        { key: 'indoor', label: 'Indoor' },
        { key: 'outdoor', label: 'Outdoor' },
      ],
    },
    {
      key: 'extras',
      label: 'Extras',
      type: 'multi_select',
      required: false,
      options: [
        { key: 'paddles', label: 'Paddles' },
        { key: 'balls', label: 'Balls' },
      ],
    },
    { key: 'lighting', label: 'Lights', type: 'boolean', required: false },
    { key: 'ceiling_m', label: 'Ceiling', type: 'number', required: false, min: 3, max: 30 },
  ],
});
const functionRoom = venueType(ROOM, {
  key: 'function-room',
  kind: 'hospitality',
  name: 'Function room',
  unitNoun: 'room',
});

function form(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const entry of Array.isArray(value) ? value : [value]) data.append(key, entry);
  }
  return data;
}

describe('parseVenueOffersForm', () => {
  it('sends only the ticked cards, in the order the types are listed', () => {
    const parsed = parseVenueOffersForm(
      form({
        [VENUE_TYPE_FIELD]: [ROOM, COURT],
        [venueTypeControl(COURT, 'units')]: '4',
        [venueTypeControl(COURT, 'detail.setting')]: 'indoor',
        [venueTypeControl(ROOM, 'units')]: '2',
      }),
      [pickleball, functionRoom],
    );

    expect(parsed.order).toEqual([COURT, ROOM]);
    expect(parsed.body.items.map((item) => item.units)).toEqual([4, 2]);
    expect(parsed.problems).toEqual([]);
    expect(VenueOffersWriteSchema.safeParse(parsed.body).success).toBe(true);
  });

  it('sends an empty set when nothing is ticked, which withdraws every type', () => {
    const parsed = parseVenueOffersForm(form({ [venueTypeControl(COURT, 'units')]: '4' }), [
      pickleball,
    ]);
    expect(parsed.body).toEqual({ items: [] });
  });

  it('ignores a ticked id the API did not list as available', () => {
    const parsed = parseVenueOffersForm(form({ [VENUE_TYPE_FIELD]: ROOM }), [pickleball]);
    expect(parsed.body.items).toEqual([]);
  });

  it('types the answers: a list, a yes, a whole number', () => {
    const parsed = parseVenueOffersForm(
      form({
        [VENUE_TYPE_FIELD]: COURT,
        [venueTypeControl(COURT, 'units')]: '1',
        [venueTypeControl(COURT, 'detail.setting')]: 'outdoor',
        [venueTypeControl(COURT, 'detail.extras')]: ['paddles', 'balls'],
        [venueTypeControl(COURT, 'detail.lighting')]: 'yes',
        [venueTypeControl(COURT, 'detail.ceiling_m')]: '8',
      }),
      [pickleball],
    );
    expect(parsed.body.items[0]?.details).toEqual({
      setting: 'outdoor',
      extras: ['paddles', 'balls'],
      lighting: true,
      ceiling_m: 8,
    });
  });

  it('leaves a "not stated" yes/no out of the answers', () => {
    const parsed = parseVenueOffersForm(
      form({
        [VENUE_TYPE_FIELD]: COURT,
        [venueTypeControl(COURT, 'units')]: '1',
        [venueTypeControl(COURT, 'detail.setting')]: 'indoor',
        [venueTypeControl(COURT, 'detail.lighting')]: 'unset',
      }),
      [pickleball],
    );
    expect(parsed.body.items[0]?.details).not.toHaveProperty('lighting');
  });

  it('names a missing required answer and an out-of-range number by their controls', () => {
    const parsed = parseVenueOffersForm(
      form({
        [VENUE_TYPE_FIELD]: COURT,
        [venueTypeControl(COURT, 'units')]: '1',
        [venueTypeControl(COURT, 'detail.ceiling_m')]: '99',
      }),
      [pickleball],
    );
    expect(parsed.problems.map((problem) => problem.path).sort()).toEqual([
      venueTypeControl(COURT, 'detail.ceiling_m'),
      venueTypeControl(COURT, 'detail.setting'),
    ]);
  });

  it('passes a units box that is not a whole number through, for the schema to name', () => {
    const parsed = parseVenueOffersForm(
      form({ [VENUE_TYPE_FIELD]: ROOM, [venueTypeControl(ROOM, 'units')]: 'two' }),
      [functionRoom],
    );
    expect(parsed.body.items[0]?.units).toBe('two');
    const checked = VenueOffersWriteSchema.safeParse(parsed.body);
    expect(checked.success).toBe(false);
    const path = checked.success ? '' : checked.error.issues[0]?.path.join('.');
    expect(venueOfferControlOf(path ?? '', parsed.order)).toBe(venueTypeControl(ROOM, 'units'));
  });
});

describe('external booking on a card (TASK-243g)', () => {
  const SITE = 'https://book.example-lanes.ph/reserve';

  it('sends the page and the outage mark when the boxes are drawn', () => {
    const parsed = parseVenueOffersForm(
      form({
        [VENUE_TYPE_FIELD]: ROOM,
        [venueTypeControl(ROOM, 'units')]: '2',
        [venueTypeControl(ROOM, 'external')]: ` ${SITE} `,
        [venueTypeControl(ROOM, 'integrationDown')]: 'on',
      }),
      [functionRoom],
    );
    expect(parsed.problems).toEqual([]);
    expect(parsed.body.items[0]).toMatchObject({
      externalBookingUrl: SITE,
      integrationUnavailable: true,
    });
    expect(VenueOffersWriteSchema.safeParse(parsed.body).success).toBe(true);
  });

  it('an empty box clears the page; boxes not drawn send neither field', () => {
    const cleared = parseVenueOffersForm(
      form({
        [VENUE_TYPE_FIELD]: ROOM,
        [venueTypeControl(ROOM, 'units')]: '2',
        [venueTypeControl(ROOM, 'external')]: '',
      }),
      [functionRoom],
    );
    expect(cleared.body.items[0]).toMatchObject({
      externalBookingUrl: null,
      integrationUnavailable: false,
    });
    const hidden = parseVenueOffersForm(
      form({ [VENUE_TYPE_FIELD]: ROOM, [venueTypeControl(ROOM, 'units')]: '2' }),
      [functionRoom],
    );
    expect(hidden.body.items[0]).not.toHaveProperty('externalBookingUrl');
    expect(hidden.body.items[0]).not.toHaveProperty('integrationUnavailable');
  });

  it('names a page that is not a vetted https address beside its box', () => {
    for (const bad of ['http://lanes.ph', 'lanes.ph/book', 'https://10.0.0.4/book']) {
      const parsed = parseVenueOffersForm(
        form({
          [VENUE_TYPE_FIELD]: ROOM,
          [venueTypeControl(ROOM, 'units')]: '2',
          [venueTypeControl(ROOM, 'external')]: bad,
        }),
        [functionRoom],
      );
      expect(parsed.problems.map((problem) => problem.path)).toEqual([
        venueTypeControl(ROOM, 'external'),
      ]);
    }
  });

  it('maps the API’s paths back to the two boxes', () => {
    expect(venueOfferControlOf('items.0.externalBookingUrl', [ROOM])).toBe(
      venueTypeControl(ROOM, 'external'),
    );
    expect(venueOfferControlOf('items.0.integrationUnavailable', [ROOM])).toBe(
      venueTypeControl(ROOM, 'integrationDown'),
    );
  });
});

describe('venueOfferControlOf', () => {
  const order = [COURT, ROOM];

  it('turns an indexed detail path into the card’s control', () => {
    expect(venueOfferControlOf('items.1.details.layout', order)).toBe(
      venueTypeControl(ROOM, 'detail.layout'),
    );
  });

  it('maps units, the type id and the item itself', () => {
    expect(venueOfferControlOf('items.0.units', order)).toBe(venueTypeControl(COURT, 'units'));
    expect(venueOfferControlOf('items.0.venueTypeId', order)).toBe(venueTypeControl(COURT));
    expect(venueOfferControlOf('items.1', order)).toBe(venueTypeControl(ROOM));
  });

  it('keeps a path that names no item it knows', () => {
    expect(venueOfferControlOf('items.5.units', order)).toBe('items.5.units');
    expect(venueOfferControlOf('items', order)).toBe('items');
  });
});
