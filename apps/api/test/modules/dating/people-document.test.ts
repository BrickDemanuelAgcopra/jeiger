/**
 * `toPeopleDocument` (P65 · `DATE-2`; ADR-073 §3): what enters the candidate
 * index, under which leaf, and when a document is deleted rather than hidden.
 */

import { describe, expect, it } from 'vitest';
import { birthDaysOf, PEOPLE_FIELDS, type DatingModeOffEffects } from '@jeiger/contracts';

import { toPeopleDocument } from '../../../src/modules/dating/index/people-document.builder.js';
import { ALICE, candidateFacts } from './support/dating-fakes.js';

const OFF_EFFECTS: DatingModeOffEffects = {
  hiddenFromCandidates: true,
  pauseMatchTimers: true,
  chatsReadable: true,
  chatsWritable: false,
};

const input = (
  overrides: Partial<Parameters<typeof toPeopleDocument>[0]> = {},
): Parameters<typeof toPeopleDocument>[0] => ({
  facts: candidateFacts({
    userId: ALICE,
    displayName: 'Alice',
    verified: true,
    answers: [
      { key: 'birthdate', type: 'date', value: '1996-05-04' },
      { key: 'gender', type: 'single_select', value: 'woman' },
      { key: 'who_i_want_to_date', type: 'multi_select', value: ['man', 'nonbinary'] },
      { key: 'height', type: 'number', value: 171 },
      { key: 'interests', type: 'multi_select', value: ['hiking'] },
      { key: 'drinking', type: 'single_select', value: 'never' },
      { key: 'ethnicity', type: 'multi_select', value: [] },
      { key: 'occupation', type: 'text', value: 'nurse' },
    ],
  }),
  preferences: {
    basic: {
      ageMin: 25,
      ageMax: 40,
      distanceKm: null,
      verifiedOnly: false,
      languages: [],
      similarInterests: false,
      showOthersWhenExhausted: false,
    },
    advanced: {},
  },
  hidden: false,
  priority: true,
  offEffects: OFF_EFFECTS,
  ...overrides,
});

describe('toPeopleDocument', () => {
  it('indexes every answer under its own leaf and the engine’s five under PEOPLE_FIELDS', () => {
    const document = toPeopleDocument(input());
    expect(document).not.toBeNull();
    expect(document?.attributes).toEqual({
      bool: { [PEOPLE_FIELDS.priority]: true },
      terms: {
        gender: ['woman'],
        [PEOPLE_FIELDS.seeking]: ['man', 'nonbinary'],
        interests: ['hiking'],
        drinking: ['never'],
      },
      number: {
        [PEOPLE_FIELDS.birthDays]: birthDaysOf('1996-05-04'),
        height: 171,
        [PEOPLE_FIELDS.prefAgeMin]: 25,
        [PEOPLE_FIELDS.prefAgeMax]: 40,
      },
    });
    // An empty multi-select and a text answer contribute nothing.
    expect(document?.attributes.terms).not.toHaveProperty('ethnicity');
    expect(document?.attributes.terms).not.toHaveProperty('who_i_want_to_date');
  });

  it('fills the shared document shape: id, slug, name, geo point, region, verified, timestamps', () => {
    const document = toPeopleDocument(input());
    expect(document).toMatchObject({
      id: ALICE,
      entityType: 'people',
      searchable: true,
      slug: ALICE,
      name: 'Alice',
      location: { lat: 51.5074, lon: -0.1278 },
      locationId: 'loc-london',
      region: 'GB',
      verified: true,
      rating: null,
      reviewCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    });
  });

  it('deletes the document when Date Mode is off and the rule hides candidates', () => {
    expect(
      toPeopleDocument(input({ facts: candidateFacts({ userId: ALICE, datingEnabled: false }) })),
    ).toBeNull();
  });

  it('keeps a Date-Mode-off document when the rule says off does not hide', () => {
    const document = toPeopleDocument(
      input({
        facts: candidateFacts({ userId: ALICE, datingEnabled: false }),
        offEffects: { ...OFF_EFFECTS, hiddenFromCandidates: false },
      }),
    );
    expect(document?.searchable).toBe(true);
  });

  it('hides rather than deletes when a visibility contributor says so', () => {
    const document = toPeopleDocument(input({ hidden: true }));
    expect(document?.searchable).toBe(false);
    expect(document?.id).toBe(ALICE);
  });

  it('survives a profile with no name, no location and no preferences', () => {
    const document = toPeopleDocument(
      input({
        facts: candidateFacts({ userId: ALICE, displayName: null, location: null, country: null }),
        preferences: undefined,
        priority: false,
      }),
    );
    expect(document).toMatchObject({
      name: 'Member',
      location: null,
      locationId: null,
      region: null,
    });
    expect(document?.attributes.number).toEqual({});
    expect(document?.attributes.bool).toEqual({ [PEOPLE_FIELDS.priority]: false });
  });

  it('drops a birthdate it cannot read rather than inventing an age', () => {
    const document = toPeopleDocument(
      input({
        facts: candidateFacts({
          userId: ALICE,
          answers: [{ key: 'birthdate', type: 'date', value: 'yesterday' }],
        }),
      }),
    );
    expect(document?.attributes.number).not.toHaveProperty(PEOPLE_FIELDS.birthDays);
  });
});
