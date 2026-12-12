import { describe, expect, it } from 'vitest';

import {
  compactVenueDetails,
  defaultVenueCancellationPolicy,
  sendReadiness,
  VENUE_COURT_DETAIL_FIELDS,
  VENUE_TYPE_SEED,
  venueDetailLabel,
  venueDetailsFromForm,
  venueDetailsProblems,
  VenueFieldDefSchema,
  VenueFieldListSchema,
  VenueOffersWriteSchema,
  venueTypeOpenTo,
  type VenueFieldDef,
} from '../src/index.js';

const FIELDS: VenueFieldDef[] = [
  {
    key: 'courts',
    label: 'Courts',
    type: 'number',
    required: true,
    min: 1,
    max: 4,
    unit: 'courts',
  },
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
  {
    key: 'extras',
    label: 'Extras',
    type: 'multi_select',
    required: false,
    options: [
      { key: 'balls', label: 'Balls' },
      { key: 'paddles', label: 'Paddles' },
    ],
  },
  { key: 'lights', label: 'Lights', type: 'boolean', required: true },
  { key: 'notes', label: 'Notes', type: 'text', required: false, maxLength: 5 },
];

describe('venue type seed', () => {
  it.each(VENUE_TYPE_SEED.map((seed) => [seed.key, seed] as const))(
    '%s has valid field lists',
    (_, seed) => {
      expect(VenueFieldListSchema.safeParse(seed.facilityFields).success).toBe(true);
      expect(VenueFieldListSchema.safeParse(seed.eventFields).success).toBe(true);
      expect(seed.eventFields.some((field) => field.required)).toBe(true);
    },
  );

  it('names the facilities the owner asked for', () => {
    const keys = VENUE_TYPE_SEED.map((seed) => seed.key);
    for (const key of [
      'volleyball-court',
      'basketball-court',
      'pickleball-court',
      'table-tennis',
      'soccer-field',
      'futsal-court',
      'billiards-table',
      'function-room',
      'restaurant',
      'hotel',
      'beach-resort',
    ]) {
      expect(keys).toContain(key);
    }
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('VenueFieldDefSchema', () => {
  it('refuses a choice with one option and a range on text', () => {
    expect(
      VenueFieldDefSchema.safeParse({
        key: 'a',
        label: 'A',
        type: 'single_select',
        required: false,
        options: [{ key: 'x', label: 'X' }],
      }).success,
    ).toBe(false);
    expect(
      VenueFieldDefSchema.safeParse({ key: 'a', label: 'A', type: 'text', required: false, min: 1 })
        .success,
    ).toBe(false);
  });

  it('refuses a repeated key in a list', () => {
    const field = { key: 'a', label: 'A', type: 'boolean', required: false } as const;
    expect(VenueFieldListSchema.safeParse([field, field]).success).toBe(false);
  });
});

describe('venueDetailsProblems', () => {
  it('accepts a complete answer, a false boolean included', () => {
    expect(
      venueDetailsProblems(FIELDS, {
        courts: 2,
        play: 'doubles',
        lights: false,
        extras: ['balls'],
      }),
    ).toEqual([]);
  });

  it('names every problem by its field', () => {
    const problems = venueDetailsProblems(FIELDS, {
      courts: 9,
      play: 'triples',
      extras: ['balls', 'balls'],
      notes: 'too long',
      surprise: true,
    });
    expect(problems.map((problem) => [problem.path, problem.code])).toEqual([
      ['details.surprise', 'unknown'],
      ['details.courts', 'range'],
      ['details.play', 'option'],
      ['details.extras', 'option'],
      ['details.lights', 'required'],
      ['details.notes', 'length'],
    ]);
  });

  it('refuses a fraction where a whole number is asked', () => {
    expect(
      venueDetailsProblems(FIELDS, { courts: 1.5, play: 'singles', lights: true })[0]?.code,
    ).toBe('type');
  });
});

describe('form helpers', () => {
  it('reads typed answers from form strings', () => {
    const form: Record<string, string[]> = {
      'detail.courts': ['3'],
      'detail.play': ['singles'],
      'detail.extras': ['balls', 'paddles'],
      'detail.lights': ['yes'],
      'detail.notes': ['  '],
    };
    const details = venueDetailsFromForm(FIELDS, (name) => form[name] ?? []);
    expect(details).toEqual({
      courts: 3,
      play: 'singles',
      extras: ['balls', 'paddles'],
      lights: true,
    });
    expect(venueDetailsProblems(FIELDS, details)).toEqual([]);
  });

  it('labels and compacts answers', () => {
    expect(venueDetailLabel(FIELDS[0]!, 2)).toBe('2 courts');
    expect(venueDetailLabel(FIELDS[0]!, 1)).toBe('1 court');
    expect(venueDetailLabel(FIELDS[1]!, 'doubles')).toBe('Doubles');
    expect(venueDetailLabel(FIELDS[2]!, ['balls', 'paddles'])).toBe('Balls, Paddles');
    expect(compactVenueDetails({ a: '', b: [], c: false })).toEqual({ c: false });
  });
});

describe('venueTypeOpenTo', () => {
  it('opens a type with no category to every venue, and a disabled type to none', () => {
    expect(venueTypeOpenTo({ categoryIds: [], status: 'active' }, [])).toBe(true);
    expect(venueTypeOpenTo({ categoryIds: ['c1'], status: 'active' }, ['root', 'c1'])).toBe(true);
    expect(venueTypeOpenTo({ categoryIds: ['c1'], status: 'active' }, ['c2'])).toBe(false);
    expect(venueTypeOpenTo({ categoryIds: [], status: 'disabled' }, [])).toBe(false);
  });
});

describe('VenueOffersWriteSchema', () => {
  it('refuses a type listed twice', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(
      VenueOffersWriteSchema.safeParse({
        items: [
          { venueTypeId: id, units: 1, details: {} },
          { venueTypeId: id, units: 2, details: {} },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('sendReadiness and the Theme minimum', () => {
  const event = {
    type: 'meetup' as const,
    title: 'Pickleball',
    startsAt: '2026-12-01T10:00:00.000Z',
    durationMin: 60,
    timezone: 'Asia/Manila',
  };
  const costShare = { scheme: 'EQUAL' as const, errors: [] };

  it('asks for a product while there are fewer than the minimum', () => {
    expect(sendReadiness({ ...event, themeProductIds: [] }, [{ id: 'p' }], costShare, 1)).toEqual([
      'themes',
    ]);
    expect(
      sendReadiness({ ...event, themeProductIds: ['x'] }, [{ id: 'p' }], costShare, 1),
    ).toEqual([]);
    expect(sendReadiness({ ...event, themeProductIds: [] }, [{ id: 'p' }], costShare, 0)).toEqual(
      [],
    );
  });
});

describe('court details and the cancellation policy (TASK-279, q1497)', () => {
  it('adds only valid fields to seeded types, never a key the type already has', () => {
    for (const [key, fields] of Object.entries(VENUE_COURT_DETAIL_FIELDS)) {
      const seeded = VENUE_TYPE_SEED.find((type) => type.key === key);
      expect(seeded, key).toBeDefined();
      const merged = [
        ...(seeded?.facilityFields ?? []),
        ...fields.filter(
          (field) => !(seeded?.facilityFields ?? []).some((own) => own.key === field.key),
        ),
      ];
      expect(VenueFieldListSchema.safeParse(merged).success, key).toBe(true);
      for (const field of fields) expect(VenueFieldDefSchema.parse(field)).toEqual(field);
    }
  });

  it('proposes final, with resale for courts and the cut-off elsewhere', () => {
    expect(defaultVenueCancellationPolicy('sport')).toBe('final_resale');
    expect(defaultVenueCancellationPolicy('hospitality')).toBe('cutoff');
  });

  it('accepts the policy on an offer and refuses an unknown one', () => {
    const offer = { venueTypeId: '00000000-0000-4000-8000-000000000001', units: 2, details: {} };
    expect(
      VenueOffersWriteSchema.safeParse({
        items: [{ ...offer, cancellationPolicy: 'final_resale' }],
      }).success,
    ).toBe(true);
    expect(
      VenueOffersWriteSchema.safeParse({ items: [{ ...offer, cancellationPolicy: 'never' }] })
        .success,
    ).toBe(false);
  });
});
