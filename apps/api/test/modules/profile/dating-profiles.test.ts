/**
 * `DATING_PROFILES` (P65 · `DATE-2`; ADR-073 §2).
 *
 * The SQL is the visibility rule — `visibility = 'public' OR key = ANY(filter
 * inputs)` — so the test drives the service with a fake `query` that applies
 * the same predicate to fixture rows, and asserts what comes out: a hidden
 * ethnicity is absent, a hidden birthdate is present, a viewer's own hidden
 * answers are present, the walk is keyset, and a failed read throws.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';

import {
  collectFacts,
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
const GHOST = '9a666666-0000-4000-8000-000000000004';
const LOC = 'a1111111-0000-4000-8000-000000000001';
const LOC_GONE = 'a2222222-0000-4000-8000-000000000002';
const NOW = new Date('2026-09-17T12:00:00.000Z');

interface StoredAnswer extends AnswerFactRow {
  readonly visibility: 'public' | 'matches' | 'hidden';
  readonly filterable: boolean;
  readonly status: 'active' | 'disabled';
}

const PROFILES: ProfileFactRow[] = [
  {
    user_id: A,
    display_name: 'Ada',
    dating_enabled: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    home_location_id: LOC,
    lat: '51.5',
    lon: '-0.12',
  },
  {
    user_id: B,
    display_name: null,
    dating_enabled: false,
    created_at: '2026-01-02T00:00:00.000Z',
    updated_at: '2026-09-02T00:00:00.000Z',
    home_location_id: LOC_GONE,
    lat: null,
    lon: null,
  },
];

const ANSWERS: StoredAnswer[] = [
  {
    user_id: A,
    key: 'birthdate',
    type: 'date',
    value: '1996-05-04',
    visibility: 'hidden',
    filterable: true,
    status: 'active',
  },
  {
    user_id: A,
    key: 'gender',
    type: 'single_select',
    value: 'woman',
    visibility: 'public',
    filterable: true,
    status: 'active',
  },
  {
    user_id: A,
    key: 'who_i_want_to_date',
    type: 'multi_select',
    value: ['man'],
    visibility: 'matches',
    filterable: true,
    status: 'active',
  },
  {
    user_id: A,
    key: 'ethnicity',
    type: 'multi_select',
    value: ['x'],
    visibility: 'hidden',
    filterable: true,
    status: 'active',
  },
  {
    user_id: A,
    key: 'drinking',
    type: 'single_select',
    value: 'never',
    visibility: 'matches',
    filterable: true,
    status: 'active',
  },
  {
    user_id: A,
    key: 'interests',
    type: 'multi_select',
    value: ['hiking'],
    visibility: 'public',
    filterable: true,
    status: 'active',
  },
  {
    user_id: A,
    key: 'languages',
    type: 'multi_select',
    value: ['en', 'fr'],
    visibility: 'hidden',
    filterable: true,
    status: 'active',
  },
  {
    user_id: A,
    key: 'prompts',
    type: 'prompt_answers',
    value: [{ prompt: 'p', answer: 'secret' }],
    visibility: 'public',
    filterable: false,
    status: 'active',
  },
  {
    user_id: A,
    key: 'star_sign',
    type: 'single_select',
    value: 'leo',
    visibility: 'public',
    filterable: true,
    status: 'disabled',
  },
  {
    user_id: B,
    key: 'birthdate',
    type: 'date',
    value: '1990-01-01',
    visibility: 'public',
    filterable: true,
    status: 'active',
  },
];

function build(options: { failAnswers?: boolean; blocks?: boolean } = {}) {
  const verification = { blocks: vi.fn(async () => options.blocks ?? false) };
  const query = vi.fn(async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM profiles p')) {
      const ids = params[0] as string[];
      return PROFILES.filter((row) => ids.includes(row.user_id));
    }
    if (sql.includes('FROM profiles') && sql.includes('dating_enabled')) {
      const [cursor, size] = params as [string | null, number];
      return PROFILES.filter(
        (row) => row.dating_enabled && (cursor === null || row.user_id > cursor),
      )
        .toSorted((a, b) => (a.user_id < b.user_id ? -1 : 1))
        .slice(0, size)
        .map((row) => ({ user_id: row.user_id }));
    }
    if (sql.includes('FROM profile_field_values')) {
      if (options.failAnswers) throw new Error('connection reset');
      if (sql.includes('f.filterable')) {
        const [ids, inputKeys] = params as [string[], string[]];
        return ANSWERS.filter(
          (row) =>
            ids.includes(row.user_id) &&
            row.status === 'active' &&
            row.filterable &&
            (row.visibility === 'public' || inputKeys.includes(row.key)),
        ).map(({ user_id, key, type, value }) => ({ user_id, key, type, value }));
      }
      const [id, keys] = params as [string, string[]];
      return ANSWERS.filter(
        (row) => row.user_id === id && row.status === 'active' && keys.includes(row.key),
      ).map(({ user_id, key, type, value }) => ({ user_id, key, type, value }));
    }
    if (sql.includes('FROM user_badges')) {
      const [ids, keys] = params as [string[], string[]];
      expect(keys).toEqual(['photo_verified', 'id_verified']);
      return ids.includes(A) ? [{ user_id: A }] : [];
    }
    throw new Error(`unexpected query: ${sql}`);
  });
  const dataSource = { query } as unknown as DataSource;
  const ancestors = vi.fn(async (id: string) => {
    if (id === LOC) {
      return [
        {
          id: 'gb',
          kind: 'country',
          name: 'United Kingdom',
          slug: 'gb',
          code: 'gb',
          supported: true,
        },
        { id: LOC, kind: 'city', name: 'London', slug: 'london', code: null, supported: true },
      ];
    }
    throw new LocationNotFoundError(id);
  });
  const locations = { ancestors } as unknown as LocationService;
  return {
    service: new DatingProfilesService(
      dataSource,
      locations,
      { offered: async () => null } as never,
      verification as never,
    ),
    query,
    ancestors,
    verification,
  };
}

describe('DatingProfilesService.candidateFactsOf', () => {
  it('carries public answers, the two filter inputs whatever their visibility, and nothing else', async () => {
    const { service } = build();
    const facts = await service.candidateFactsOf([A, B, GHOST, A]);

    expect([...facts.keys()].toSorted()).toEqual([A, B].toSorted());
    const a = facts.get(A)!;
    expect(a.answers.map((answer) => answer.key).toSorted()).toEqual(
      ['birthdate', 'gender', 'interests', 'who_i_want_to_date'].toSorted(),
    );
    // Hidden or matches-only: ethnicity, drinking, languages — absent.
    // Not filterable (prompts) and disabled (star_sign) — absent.
    expect(a.answers.find((answer) => answer.key === 'birthdate')?.value).toBe('1996-05-04');
    expect(a.answers.find((answer) => answer.key === 'who_i_want_to_date')?.value).toEqual(['man']);
  });

  it('resolves the location, the country and the verification badge', async () => {
    const { service, ancestors } = build();
    const facts = await service.candidateFactsOf([A, B]);

    const a = facts.get(A)!;
    expect(a.location).toEqual({ lat: 51.5, lon: -0.12, locationId: LOC });
    expect(a.country).toBe('GB');
    expect(a.verified).toBe(true);
    expect(a.datingEnabled).toBe(true);
    expect(a.updatedAtMs).toBe(Date.parse('2026-09-01T00:00:00.000Z'));
    expect(a.displayName).toBe('Ada');

    const b = facts.get(B)!;
    expect(b.location).toBeNull();
    expect(b.country).toBeNull();
    expect(b.verified).toBe(false);
    expect(b.datingEnabled).toBe(false);
    expect(b.displayName).toBeNull();
    // One geo lookup per distinct location, not per profile.
    expect(ancestors).toHaveBeenCalledTimes(2);
  });

  it('answers an empty map for no ids without a query', async () => {
    const { service, query } = build();
    expect((await service.candidateFactsOf([])).size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('throws when a read fails, so the indexer redelivers rather than indexing a hollow document', async () => {
    const { service } = build({ failAnswers: true });
    await expect(service.candidateFactsOf([A])).rejects.toThrow('connection reset');
  });
});

describe('DatingProfilesService.viewerFactsOf', () => {
  it('reads the viewer’s own answers whatever their visibility', async () => {
    const { service } = build();
    const viewer = await service.viewerFactsOf(A, NOW);

    expect(viewer).toEqual({
      userId: A,
      datingEnabled: true,
      ageYears: 30,
      gender: 'woman',
      seeking: ['man'],
      interests: ['hiking'],
      languages: ['en', 'fr'],
      location: { lat: 51.5, lon: -0.12 },
      country: 'GB',
    });
  });

  it('answers null for an account with no profile row', async () => {
    const { service } = build();
    expect(await service.viewerFactsOf(GHOST, NOW)).toBeNull();
  });

  /*
   * P75, found by the Phase 3 gate's journey: the deck, a like, Discover,
   * Liked You and Spotlight ask only this for "is the viewer in Date Mode", so
   * the region's mandatory photo verification has to be answered here too.
   */
  it('reports Date Mode off where the region requires a verification the viewer lacks', async () => {
    const { service, verification } = build({ blocks: true });
    const viewer = await service.viewerFactsOf(A, NOW, { country: 'CA', city: 'Toronto' });

    expect(viewer?.datingEnabled).toBe(false);
    // P94j (q453): and says why, so the refusal can name verification.
    expect(viewer?.requires).toBe('photo_verification');
    expect(verification.blocks).toHaveBeenCalledWith(A, { country: 'CA', city: 'Toronto' });
  });

  it('leaves Date Mode on where the rule does not block, and asks nothing without a place', async () => {
    const allowed = build({ blocks: false });
    expect((await allowed.service.viewerFactsOf(A, NOW, { country: 'CA' }))?.datingEnabled).toBe(
      true,
    );

    expect((await allowed.service.viewerFactsOf(A, NOW, { country: 'CA' }))?.requires).toBe(
      undefined,
    );

    const unasked = build({ blocks: true });
    expect((await unasked.service.viewerFactsOf(A, NOW))?.datingEnabled).toBe(true);
    expect(unasked.verification.blocks).not.toHaveBeenCalled();
  });

  it('never asks the rule for somebody whose Date Mode is already off', async () => {
    const { service, verification } = build({ blocks: true });
    expect((await service.viewerFactsOf(B, NOW, { country: 'CA' }))?.datingEnabled).toBe(false);
    expect(verification.blocks).not.toHaveBeenCalled();
  });
});

describe('DatingProfilesService.scanDatingEnabled', () => {
  it('walks Date-Mode-on profiles by keyset', async () => {
    const { service } = build();
    expect(await service.scanDatingEnabled(null, 10)).toEqual([A]);
    expect(await service.scanDatingEnabled(A, 10)).toEqual([]);
  });
});

describe('collectFacts', () => {
  it('folds rows without inventing a location from a missing centroid', () => {
    const facts = collectFacts(
      [{ ...PROFILES[0]!, lat: 'not a number', lon: '1' }],
      [],
      [],
      new Map([[LOC, 'GB']]),
    );
    expect(facts.get(A)?.location).toBeNull();
    expect(facts.get(A)?.country).toBe('GB');
  });
});
