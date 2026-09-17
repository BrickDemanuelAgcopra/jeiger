/**
 * `DatingFiltersService` (P65 · `DATE-2`; ADR-073 §5, §7): the tier is the
 * catalogue's `premium` flag, ethnicity is its own key asked through
 * `can()`, and an input a rule does not take is a field error, not a silent
 * drop.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  DatingFiltersService,
  tierOf,
} from '../../../src/modules/dating/preferences/dating-filters.service.js';
import type { DatingActor } from '../../../src/modules/dating/dating.types.js';
import {
  FakeDatingEvents,
  FakeDatingProfiles,
  FakePreferencesStore,
  FakeProfileFields,
  FakeResolver,
  field,
  VIEWER,
} from './support/dating-fakes.js';

const actor: DatingActor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer', country: 'US' },
};

let store: FakePreferencesStore;
let fields: FakeProfileFields;
let profiles: FakeDatingProfiles;
let resolver: FakeResolver;
let events: FakeDatingEvents;
let service: DatingFiltersService;

beforeEach(() => {
  store = new FakePreferencesStore();
  fields = new FakeProfileFields();
  fields.fields = [
    field('gender', 'single_select'),
    field('languages', 'multi_select', {
      options: {
        source: 'inline',
        options: [
          { key: 'en', label: 'English', position: 0 },
          { key: 'fr', label: 'French', position: 1 },
        ],
      },
    }),
    field('drinking', 'single_select', { premium: true }),
    field('height', 'number', { premium: true }),
    field('ethnicity', 'multi_select', { visibilityDefault: 'hidden' }),
    field('star_sign', 'single_select'),
    field('interests', 'multi_select', { options: { source: 'catalog', catalog: 'interests' } }),
    field('smoking', 'single_select', { premium: true, status: 'disabled' }),
  ];
  profiles = new FakeDatingProfiles();
  resolver = new FakeResolver();
  events = new FakeDatingEvents();
  service = new DatingFiltersService(
    store as never,
    fields as never,
    profiles,
    resolver as never,
    events as never,
  );
});

describe('tierOf', () => {
  it('is advanced for a premium field, ethnicity for its own, nothing for the rest', () => {
    expect(tierOf(field('drinking', 'single_select', { premium: true }))).toBe('advanced');
    expect(tierOf(field('ethnicity', 'multi_select'))).toBe('ethnicity');
    expect(tierOf(field('star_sign', 'single_select'))).toBeUndefined();
    expect(
      tierOf(field('drinking', 'single_select', { premium: true, status: 'disabled' })),
    ).toBeUndefined();
    expect(tierOf(field('occupation', 'text', { premium: true }))).toBeUndefined();
  });
});

describe('DatingFiltersService.view', () => {
  it('lists the advanced and ethnicity fields with their options, the saved values, the seeking answer and the access', async () => {
    resolver.deny('filters.advanced');
    resolver.deny('filters.ethnicity', 'geo');
    const view = await service.view(actor);

    expect(view.fields.map((entry) => [entry.key, entry.tier])).toEqual([
      ['drinking', 'advanced'],
      ['height', 'advanced'],
      ['ethnicity', 'ethnicity'],
    ]);
    expect(view.fields[0]?.options).toEqual([
      { key: 'a', label: 'A' },
      { key: 'b', label: 'B' },
    ]);
    expect(view.fields[1]).toMatchObject({ type: 'number', unit: 'cm', options: null });
    expect(view.seeking).toEqual(['man']);
    expect(view.access).toEqual({
      advanced: { allowed: false, reason: 'plan', upgradePath: '/plans?feature=filters.advanced' },
      ethnicity: { allowed: false, reason: 'geo', upgradePath: '/plans?feature=filters.ethnicity' },
    });
    expect(view.basic.showOthersWhenExhausted).toBe(false);
  });
});

describe('DatingFiltersService.saveBasic', () => {
  const basic = {
    ageMin: 25,
    ageMax: 35,
    distanceKm: 40,
    verifiedOnly: true,
    languages: ['en'],
    similarInterests: true,
    showOthersWhenExhausted: true,
  };

  it('saves, publishes, and answers the view', async () => {
    const view = await service.saveBasic(actor, basic);
    expect(view.basic).toEqual(basic);
    expect(events.published).toEqual([VIEWER]);
    expect((await store.find(VIEWER)).basic).toEqual(basic);
  });

  it('refuses an inverted band, an unknown key and an unknown language as field errors', async () => {
    await expect(service.saveBasic(actor, { ...basic, ageMin: 40 })).rejects.toMatchObject({
      reason: 'invalid',
      details: { fieldErrors: [{ field: 'ageMin', code: 'invalid' }] },
    });
    await expect(service.saveBasic(actor, { ...basic, extra: 1 })).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(
      service.saveBasic(actor, { ...basic, languages: ['en', 'xx'] }),
    ).rejects.toMatchObject({
      reason: 'invalid',
      details: { fieldErrors: [{ field: 'languages', code: 'unknown_option' }] },
    });
    expect(events.published).toEqual([]);
  });
});

describe('DatingFiltersService.saveAdvanced', () => {
  it('saves a premium select, a premium range and ethnicity where it is allowed', async () => {
    const view = await service.saveAdvanced(actor, {
      drinking: ['a'],
      height: { min: 170, max: 190 },
      ethnicity: ['b'],
    });
    expect(view.advanced).toEqual({
      drinking: ['a'],
      height: { min: 170, max: 190 },
      ethnicity: ['b'],
    });
    expect(events.published).toEqual([VIEWER]);
    expect(resolver.asked.map((ask) => ask.key)).toContain('filters.ethnicity');
  });

  it('refuses ethnicity with the pipeline’s reason where it is not allowed, saving nothing', async () => {
    resolver.deny('filters.ethnicity', 'geo');
    await expect(
      service.saveAdvanced(actor, { drinking: ['a'], ethnicity: ['b'] }),
    ).rejects.toMatchObject({
      reason: 'capability',
      details: { featureKey: 'filters.ethnicity', reason: 'geo' },
    });
    expect((await store.find(VIEWER)).advanced).toEqual({});
    expect(events.published).toEqual([]);
  });

  it('refuses a non-filter, a non-premium field, a disabled field, a wrong shape and an unknown option — each by field', async () => {
    await expect(
      service.saveAdvanced(actor, {
        gender: ['a'],
        star_sign: ['a'],
        smoking: ['a'],
        drinking: { min: 1 },
        height: ['tall'],
        occupation: ['x'],
      }),
    ).rejects.toMatchObject({
      reason: 'invalid',
      details: {
        fieldErrors: [
          { field: 'gender', code: 'not_a_filter' },
          { field: 'star_sign', code: 'not_a_filter' },
          { field: 'smoking', code: 'not_a_filter' },
          { field: 'drinking', code: 'options_expected' },
          { field: 'height', code: 'range_expected' },
          { field: 'occupation', code: 'not_a_filter' },
        ],
      },
    });
    await expect(service.saveAdvanced(actor, { drinking: ['zzz'] })).rejects.toMatchObject({
      details: { fieldErrors: [{ field: 'drinking', code: 'unknown_option' }] },
    });
  });

  it('refuses a malformed body before touching the catalogue', async () => {
    await expect(service.saveAdvanced(actor, { drinking: [] })).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(service.saveAdvanced(actor, 'nope')).rejects.toMatchObject({ reason: 'invalid' });
  });
});
