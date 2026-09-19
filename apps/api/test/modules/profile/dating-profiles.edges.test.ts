/**
 * `DATING_PROFILES` at its edges (P65 · P67 · P70 · P75).
 *
 * The companion to `dating-profiles.test.ts`: the match rule inputs
 * (`matchFactsOf`), a traveller placed at — or not placed at — a destination
 * the catalogue still offers, a geo read that fails for a reason other than a
 * missing location (which must throw, or a candidate indexes with no country),
 * and answer values of the wrong shape, which read as "not answered" rather
 * than as a value the engine would match on.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';

import {
  collectFacts,
  collectMatchFacts,
  collectViewer,
  DatingProfilesService,
  type AnswerFactRow,
  type ProfileFactRow,
} from '../../../src/modules/profile/directory/dating-profiles.service.js';
import {
  LocationNotFoundError,
  type LocationService,
} from '../../../src/modules/geo/locations/location.service.js';

const A = '9a333333-0000-4000-8000-000000000001';
const B = '9a444444-0000-4000-8000-000000000002';
const HOME = 'a1111111-0000-4000-8000-000000000001';
const PARIS = 'a3333333-0000-4000-8000-000000000003';
const GONE_CITY = 'a4444444-0000-4000-8000-000000000004';
const NO_PIN_CITY = 'a5555555-0000-4000-8000-000000000005';
const NOW = new Date('2026-09-17T12:00:00.000Z');

type Row = ProfileFactRow & { travel_location_id: string | null };

function profile(overrides: Partial<Row> & { user_id: string }): Row {
  return {
    display_name: 'Someone',
    dating_enabled: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    home_location_id: HOME,
    lat: '51.5',
    lon: '-0.12',
    travel_location_id: null,
    ...overrides,
  };
}

function build(options: {
  profiles: Row[];
  answers?: AnswerFactRow[];
  ancestors?: (id: string) => Promise<unknown>;
  blocks?: boolean;
}) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM profiles p')) return options.profiles;
    if (sql.includes('FROM profile_field_values')) return options.answers ?? [];
    if (sql.includes('FROM user_badges')) return [];
    throw new Error(`unexpected query: ${sql}`);
  });
  const ancestors = vi.fn(
    options.ancestors ??
      (async () => [{ id: 'gb', kind: 'country', name: 'United Kingdom', slug: 'gb', code: 'gb' }]),
  );
  const offered = vi.fn(async (id: string) => {
    if (id === PARIS) return { id, centroid: { latitude: 48.85, longitude: 2.35 } };
    if (id === NO_PIN_CITY) return { id, centroid: null };
    return null;
  });
  const verification = { blocks: vi.fn(async () => options.blocks ?? false) };
  const service = new DatingProfilesService(
    { query } as unknown as DataSource,
    { ancestors } as unknown as LocationService,
    { offered } as never,
    verification as never,
  );
  return { service, query, ancestors, offered, verification };
}

describe('DatingProfilesService.matchFactsOf', () => {
  it('answers an empty map for no ids without a query', async () => {
    const { service, query } = build({ profiles: [] });
    expect((await service.matchFactsOf([])).size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('carries gender, orientations and the Opening-Move count, and the home country', async () => {
    const { service, ancestors } = build({
      profiles: [profile({ user_id: A }), profile({ user_id: B, home_location_id: null })],
      answers: [
        { user_id: A, key: 'gender', type: 'single_select', value: 'woman' },
        { user_id: A, key: 'orientation', type: 'multi_select', value: ['straight', 9] },
        { user_id: A, key: 'opening_moves', type: 'prompt_answers', value: [{}, {}] },
      ],
    });

    const facts = await service.matchFactsOf([A, B, A]);

    expect(facts.get(A)).toEqual({
      userId: A,
      datingEnabled: true,
      gender: 'woman',
      orientations: ['straight'],
      openingMoves: 2,
      country: 'GB',
    });
    // Nothing answered and no home: the defaults, not a guess.
    expect(facts.get(B)).toEqual({
      userId: B,
      datingEnabled: true,
      gender: undefined,
      orientations: [],
      openingMoves: 0,
      country: null,
    });
    expect(ancestors).toHaveBeenCalledTimes(1);
  });
});

describe('collectMatchFacts on answers of the wrong shape', () => {
  it('ignores a non-string gender, a non-list orientation and a non-list of Opening Moves', () => {
    const facts = collectMatchFacts(
      [profile({ user_id: A })],
      [
        { user_id: A, key: 'gender', type: 'single_select', value: 3 },
        { user_id: A, key: 'orientation', type: 'multi_select', value: 'straight' },
        { user_id: A, key: 'opening_moves', type: 'prompt_answers', value: 'one' },
        { user_id: A, key: 'unrelated', type: 'single_select', value: 'x' },
      ],
      new Map([[HOME, null]]),
    );

    expect(facts.get(A)).toMatchObject({
      gender: undefined,
      orientations: [],
      openingMoves: 0,
      country: null,
    });
  });

  it('reads an unknown location as no country', () => {
    const facts = collectMatchFacts([profile({ user_id: A })], [], new Map());
    expect(facts.get(A)?.country).toBeNull();
  });
});

describe('collectViewer on answers of the wrong shape', () => {
  it('leaves age and gender unanswered for non-string values, and a lone string is no list', () => {
    const viewer = collectViewer(
      profile({ user_id: A, home_location_id: null, lat: null, lon: null }),
      [
        { user_id: A, key: 'birthdate', type: 'date', value: 19960504 },
        { user_id: A, key: 'gender', type: 'single_select', value: ['woman'] },
        { user_id: A, key: 'who_i_want_to_date', type: 'multi_select', value: 'man' },
        { user_id: A, key: 'unrelated', type: 'single_select', value: 'x' },
      ],
      new Map(),
      NOW,
    );

    expect(viewer).toMatchObject({
      ageYears: undefined,
      gender: undefined,
      seeking: [],
      location: null,
      country: null,
    });
  });

  it('reads an unknown home location as no country', () => {
    expect(collectViewer(profile({ user_id: A }), [], new Map(), NOW).country).toBeNull();
  });
});

describe('collectFacts', () => {
  it('reads an unknown home location as no country, and nothing answered as no answers', () => {
    const facts = collectFacts([profile({ user_id: A })], [], [], new Map());
    expect(facts.get(A)).toMatchObject({ country: null, answers: [], verified: false });

    const homeless = collectFacts(
      [profile({ user_id: B, home_location_id: null })],
      [],
      [],
      new Map([[HOME, 'GB']]),
    );
    expect(homeless.get(B)).toMatchObject({ country: null, location: null });
  });
});

describe('a traveller (GEO-3)', () => {
  it('is placed at an offered destination, asked once per distinct city, with home’s country', async () => {
    const { service, offered } = build({
      profiles: [
        profile({ user_id: A, travel_location_id: PARIS }),
        profile({ user_id: B, travel_location_id: PARIS }),
      ],
    });

    const facts = await service.candidateFactsOf([A, B]);

    expect(facts.get(A)?.location).toEqual({ lat: 48.85, lon: 2.35, locationId: PARIS });
    expect(facts.get(A)?.country).toBe('GB');
    expect(offered).toHaveBeenCalledTimes(1);
  });

  it('is at home when the destination left the catalogue or has no centroid', async () => {
    const { service } = build({
      profiles: [
        profile({ user_id: A, travel_location_id: GONE_CITY }),
        profile({ user_id: B, travel_location_id: NO_PIN_CITY }),
      ],
    });

    const facts = await service.candidateFactsOf([A, B]);

    expect(facts.get(A)?.location).toEqual({ lat: 51.5, lon: -0.12, locationId: HOME });
    expect(facts.get(B)?.location).toEqual({ lat: 51.5, lon: -0.12, locationId: HOME });
  });
});

describe('the home country', () => {
  it('is null when the hierarchy has no country, or a country with no code', async () => {
    const none = build({
      profiles: [profile({ user_id: A })],
      ancestors: async () => [{ id: HOME, kind: 'city', code: null }],
    });
    expect((await none.service.candidateFactsOf([A])).get(A)?.country).toBeNull();

    const uncoded = build({
      profiles: [profile({ user_id: A })],
      ancestors: async () => [{ id: 'x', kind: 'country', code: null }],
    });
    expect((await uncoded.service.candidateFactsOf([A])).get(A)?.country).toBeNull();
  });

  it('is null for a location geo no longer knows', async () => {
    const { service } = build({
      profiles: [profile({ user_id: A })],
      ancestors: async (id) => {
        throw new LocationNotFoundError(id);
      },
    });
    expect((await service.matchFactsOf([A])).get(A)?.country).toBeNull();
  });

  it('throws on any other geo failure, so no document is built without its country', async () => {
    const failing = build({
      profiles: [profile({ user_id: A })],
      ancestors: async () => {
        throw new Error('geo down');
      },
    });
    await expect(failing.service.candidateFactsOf([A])).rejects.toThrow('geo down');

    const odd = build({
      profiles: [profile({ user_id: A })],
      ancestors: () => Promise.reject('not an error'),
    });
    await expect(odd.service.matchFactsOf([A])).rejects.toBe('not an error');
  });
});

describe('DatingProfilesService.viewerFactsOf', () => {
  it('asks no geo lookup for a viewer with no home location', async () => {
    const { service, ancestors } = build({
      profiles: [profile({ user_id: A, home_location_id: null, lat: null, lon: null })],
    });

    const viewer = await service.viewerFactsOf(A, NOW);

    expect(viewer?.country).toBeNull();
    expect(ancestors).not.toHaveBeenCalled();
  });

  it('passes only the parts of the place the request knew to the verification rule', async () => {
    const { service, verification } = build({ profiles: [profile({ user_id: A })] });

    await service.viewerFactsOf(A, NOW, {});
    await service.viewerFactsOf(A, NOW, { city: 'Toronto' });

    expect(verification.blocks).toHaveBeenNthCalledWith(1, A, {});
    expect(verification.blocks).toHaveBeenNthCalledWith(2, A, { city: 'Toronto' });
  });
});
