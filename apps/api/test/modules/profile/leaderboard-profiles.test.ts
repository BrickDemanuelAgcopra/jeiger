/**
 * `LEADERBOARD_PROFILES` and `LeaderboardVisibilityRegistry` (`RPS-7`; P64).
 *
 * The port answers two things about people, and both must fail toward showing
 * less: a contributor that throws hides everyone it was asked about, and a
 * home location with no country above it puts the player on the global board
 * only. Only a decision hides — an account with no profile row has made none.
 */

import { DEFAULT_PROFILE_PRIVACY } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';

import { LeaderboardProfilesService } from '../../../src/modules/profile/privacy/leaderboard-profiles.service.js';
import { LeaderboardVisibilityRegistry } from '../../../src/modules/profile/privacy/leaderboard-visibility.registry.js';
import { ProfilePrivacyService } from '../../../src/modules/profile/privacy/profile-privacy.service.js';
import {
  LocationNotFoundError,
  type LocationService,
} from '../../../src/modules/geo/locations/location.service.js';

const A = '9a333333-0000-4000-8000-000000000001';
const B = '9a444444-0000-4000-8000-000000000002';
const C = '9a555555-0000-4000-8000-000000000003';
const GHOST = '9a666666-0000-4000-8000-000000000004';
const LOC_US = 'loc-us-city';
const LOC_ORPHAN = 'loc-no-country';
const LOC_GONE = 'loc-gone';

function build() {
  const rows = [
    { userId: A, privacy: { ...DEFAULT_PROFILE_PRIVACY }, homeLocationId: LOC_US },
    {
      userId: B,
      privacy: { ...DEFAULT_PROFILE_PRIVACY, hideFromLeaderboard: true },
      homeLocationId: LOC_US,
    },
    // A row written before P64 has no key for the setting: the default fills it.
    { userId: C, privacy: { hideGroups: false } as never, homeLocationId: LOC_ORPHAN },
  ];
  const find = vi.fn(async ({ where }: { where: { userId: { _value: string[] } } }) => {
    const ids: string[] = (where.userId as unknown as { value: string[] }).value ?? [];
    return rows.filter((row) => ids.includes(row.userId));
  });
  const dataSource = { getRepository: () => ({ find }) } as unknown as DataSource;
  const registry = new LeaderboardVisibilityRegistry();
  const ancestors = vi.fn(async (id: string) => {
    if (id === LOC_US) {
      return [
        {
          id: 'us',
          kind: 'country',
          name: 'United States',
          slug: 'us',
          code: 'us',
          supported: true,
        },
        { id: LOC_US, kind: 'city', name: 'Austin', slug: 'austin', code: null, supported: true },
      ];
    }
    if (id === LOC_ORPHAN) {
      return [
        {
          id: LOC_ORPHAN,
          kind: 'city',
          name: 'Nowhere',
          slug: 'nowhere',
          code: null,
          supported: true,
        },
      ];
    }
    throw new LocationNotFoundError(id);
  });
  const locations = { ancestors } as unknown as LocationService;
  const service = new LeaderboardProfilesService(
    dataSource,
    new ProfilePrivacyService({} as never),
    registry,
    locations,
  );
  return { service, registry, ancestors, rows };
}

describe('hiddenAmong', () => {
  it('hides the opt-out only — an account with no profile row has decided nothing', async () => {
    const { service } = build();
    expect(await service.hiddenAmong([A, B, C, GHOST])).toEqual(new Set([B]));
    expect(await service.hiddenAmong([])).toEqual(new Set());
  });

  it('unions every contributor’s answer, and a throwing one hides everyone it was asked about', async () => {
    const { service, registry } = build();
    registry.register({
      name: 'dating',
      hiddenAmong: async (ids) => new Set(ids.filter((id) => id === A)),
    });
    expect(registry.claimed()).toEqual(['dating']);
    expect(await service.hiddenAmong([A, B, C])).toEqual(new Set([A, B]));

    registry.register({
      name: 'broken',
      hiddenAmong: async () => {
        throw new Error('down');
      },
    });
    expect(await service.hiddenAmong([A, B, C])).toEqual(new Set([A, B, C]));
  });

  it('refuses a second contributor with the same name', () => {
    const registry = new LeaderboardVisibilityRegistry();
    registry.register({ name: 'dating', hiddenAmong: async () => new Set() });
    expect(() => registry.register({ name: 'dating', hiddenAmong: async () => new Set() })).toThrow(
      /already registered/u,
    );
  });
});

describe('regionsOf', () => {
  it('answers the ISO country above a home location, once per distinct location', async () => {
    const { service, ancestors } = build();
    const regions = await service.regionsOf([A, B, C, GHOST]);
    expect(regions).toEqual(
      new Map([
        [A, 'US'],
        [B, 'US'],
      ]),
    );
    expect(ancestors).toHaveBeenCalledTimes(2);
  });

  it('leaves out a location that is gone', async () => {
    const { service, rows } = build();
    rows[2]!.homeLocationId = LOC_GONE;
    expect(await service.regionsOf([C])).toEqual(new Map());
  });
});
