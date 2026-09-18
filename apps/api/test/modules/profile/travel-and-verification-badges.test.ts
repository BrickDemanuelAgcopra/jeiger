/**
 * Travel Mode (`GEO-3`) and the verification badge port (`VER-1`) — P70 ·
 * TASK-070, ADR-078.
 *
 * Travel: a destination must be offered by geo's catalogue, only a city can
 * be offered, coming home is idempotent, a city taken off the catalogue reads
 * as home, and the dating location follows the destination while the country
 * stays home's. Badges: only verification badges, and the latest verification
 * decision wins over an older console action.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  NotACityError,
  TravelCatalogService,
} from '../../../src/modules/geo/travel/travel-catalog.service.js';
import { VerificationBadgesService } from '../../../src/modules/profile/badges/verification-badges.service.js';
import {
  collectFacts,
  type ProfileFactRow,
} from '../../../src/modules/profile/directory/dating-profiles.service.js';
import {
  NotADestinationError,
  TravelService,
} from '../../../src/modules/profile/travel/travel.service.js';

const USER = '11111111-2222-4333-8444-555555555555';
const PARIS = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const FRANCE = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';

const parisCity = {
  locationId: PARIS,
  name: 'Paris',
  countryCode: 'FR',
  centroid: { latitude: 48.8566, longitude: 2.3522 },
  enabled: true,
};

function travelService(offered: typeof parisCity | null) {
  const rows = new Map<string, { userId: string; locationId: string; startedAt: Date }>();
  const repository = {
    findOne: async ({ where }: { where: { userId: string } }) => rows.get(where.userId) ?? null,
    upsert: async (row: { userId: string; locationId: string; startedAt: Date }) => {
      rows.set(row.userId, row);
    },
    delete: async ({ userId }: { userId: string }) => ({ affected: rows.delete(userId) ? 1 : 0 }),
  };
  const publish = vi.fn(async () => undefined);
  const service = new TravelService(
    { getRepository: () => repository } as never,
    { offered: async () => offered } as never,
    { publish } as never,
  );
  return { service, rows, publish };
}

describe('TravelService', () => {
  it('places the dater in an offered city and reindexes them', async () => {
    const { service, publish } = travelService(parisCity);
    const now = new Date('2026-09-18T12:00:00Z');
    await expect(service.set(USER, PARIS, now)).resolves.toEqual({
      active: true,
      city: parisCity,
      startedAt: now.toISOString(),
    });
    expect(publish).toHaveBeenCalledWith({ userId: USER, change: 'travel' });
    await expect(service.current(USER)).resolves.toMatchObject({ active: true, city: parisCity });
  });

  it('refuses a city the catalogue does not offer', async () => {
    const { service, rows } = travelService(null);
    await expect(service.set(USER, PARIS)).rejects.toBeInstanceOf(NotADestinationError);
    expect(rows.size).toBe(0);
  });

  it('reads a destination later taken off the catalogue as home', async () => {
    const { service, rows } = travelService(null);
    rows.set(USER, { userId: USER, locationId: PARIS, startedAt: new Date() });
    await expect(service.current(USER)).resolves.toEqual({
      active: false,
      city: null,
      startedAt: null,
    });
  });

  it('comes home idempotently, announcing only a real change', async () => {
    const { service, publish, rows } = travelService(parisCity);
    rows.set(USER, { userId: USER, locationId: PARIS, startedAt: new Date() });
    await service.clear(USER);
    await service.clear(USER);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe('TravelCatalogService', () => {
  it('offers only a city', async () => {
    const locations = { get: async () => ({ id: FRANCE, kind: 'country', name: 'France' }) };
    const catalog = new TravelCatalogService({} as never, locations as never, {} as never);
    await expect(catalog.upsert(FRANCE, true, USER)).rejects.toBeInstanceOf(NotACityError);
  });

  it('adds a city with an audit row in the same transaction', async () => {
    const record = vi.fn(async () => undefined);
    const upsert = vi.fn(async () => undefined);
    const manager = { getRepository: () => ({ findOne: async () => null, upsert }) };
    const dataSource = {
      transaction: async <T>(work: (m: unknown) => Promise<T>) => work(manager),
    };
    const locations = {
      get: async () => ({ id: PARIS, kind: 'city', name: 'Paris', centroid: parisCity.centroid }),
      ancestors: async () => [{ id: FRANCE, kind: 'country', code: 'fr' }],
    };
    const catalog = new TravelCatalogService(
      dataSource as never,
      locations as never,
      { record } as never,
    );

    await expect(catalog.upsert(PARIS, true, USER)).resolves.toEqual(parisCity);
    expect(upsert).toHaveBeenCalledWith({ locationId: PARIS, enabled: true, createdBy: USER }, [
      'locationId',
    ]);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'travel_city.upsert',
        entityType: 'travel_city',
        entityId: PARIS,
      }),
      manager,
    );
  });
});

describe('the dating location while travelling', () => {
  const home: ProfileFactRow = {
    user_id: USER,
    display_name: 'A',
    dating_enabled: true,
    created_at: new Date(),
    updated_at: new Date(),
    home_location_id: 'home-loc',
    lat: 52.52,
    lon: 13.405,
  };

  it('is the destination’s centroid, while the country stays home’s', () => {
    const facts = collectFacts(
      [{ ...home, travel: { lat: 48.8566, lon: 2.3522, locationId: PARIS } }],
      [],
      [],
      new Map([['home-loc', 'DE']]),
    ).get(USER);
    expect(facts?.location).toEqual({ lat: 48.8566, lon: 2.3522, locationId: PARIS });
    expect(facts?.country).toBe('DE');
  });

  it('is home without a destination', () => {
    const facts = collectFacts([home], [], [], new Map([['home-loc', 'DE']])).get(USER);
    expect(facts?.location).toEqual({ lat: 52.52, lon: 13.405, locationId: 'home-loc' });
  });
});

/** The badge port over a stubbed `user_badges` read and write. */
function badges(
  current: {
    status: 'active' | 'revoked';
    grantedBy: string | null;
    revokedBy: string | null;
  } | null,
) {
  const store = {
    badge: vi.fn(async () => current),
    grantBadge: vi.fn(async () => ({})),
    revokeBadge: vi.fn(async () => true),
  };
  const events = { publish: vi.fn(async () => undefined) };
  return {
    service: new VerificationBadgesService(store as never, events as never),
    store,
    events,
  };
}

describe('VerificationBadgesService', () => {
  it('sets only badges catalogued as verification badges', async () => {
    await expect(
      badges(null).service.setVerified({
        userId: USER,
        badgeKey: 'elite_gold',
        verified: true,
        reason: 'x',
        actorId: null,
      }),
    ).rejects.toThrow(/not a verification badge/u);
  });

  it('grants over an older console revocation: the new verification is the newer decision', async () => {
    const { service, store, events } = badges({
      status: 'revoked',
      grantedBy: null,
      revokedBy: 'admin',
    });
    await expect(
      service.setVerified({
        userId: USER,
        badgeKey: 'photo_verified',
        verified: true,
        reason: 'approved',
        actorId: 'rev',
      }),
    ).resolves.toBe('granted');
    expect(store.grantBadge).toHaveBeenCalledWith(
      expect.objectContaining({ badgeKey: 'photo_verified', grantedBy: 'rev' }),
    );
    expect(events.publish).toHaveBeenCalledWith({
      userId: USER,
      change: 'badge',
      subjectKey: 'photo_verified',
    });
  });

  it('revokes a badge an administrator granted by hand when a re-verification is asked', async () => {
    const { service, store } = badges({ status: 'active', grantedBy: 'admin', revokedBy: null });
    await expect(
      service.setVerified({
        userId: USER,
        badgeKey: 'id_verified',
        verified: false,
        reason: 'reverify',
        actorId: 'ts',
      }),
    ).resolves.toBe('revoked');
    expect(store.revokeBadge).toHaveBeenCalledWith(USER, 'id_verified', 'reverify', 'ts');
  });

  it('changes nothing when the badge already says so', async () => {
    const { service, events } = badges({ status: 'active', grantedBy: null, revokedBy: null });
    await expect(
      service.setVerified({
        userId: USER,
        badgeKey: 'photo_verified',
        verified: true,
        reason: 'x',
        actorId: null,
      }),
    ).resolves.toBe('unchanged');
    expect(events.publish).not.toHaveBeenCalled();
  });
});
