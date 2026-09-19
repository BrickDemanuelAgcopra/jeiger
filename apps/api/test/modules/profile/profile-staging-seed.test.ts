/**
 * The profile staging seed turns Date Mode on for the two staging daters and
 * never seeds a verification (P75 · PDD §19 step 3).
 */

import { STAGING_DATER_KEYS, stagingAccount } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { StagingSeedLedger } from '../../../src/infra/staging-seed/staging-seed.ledger.js';
import {
  SEED_LOCATION_KIND,
  SEED_PRIMARY_CITY,
} from '../../../src/modules/geo/staging-seed.contributor.js';
import { SEED_ACCOUNT_KIND } from '../../../src/modules/identity/staging-seed.contributor.js';
import { ProfileStagingSeedContributor } from '../../../src/modules/profile/seed/profile-staging-seed.contributor.js';

const TORONTO = '0b1f6a2e-7c3d-4e5f-8a9b-1c2d3e4f5a6b';

function ledgerWith(city: boolean): StagingSeedLedger {
  const ledger = new StagingSeedLedger();
  STAGING_DATER_KEYS.forEach((key, index) => {
    ledger.put(SEED_ACCOUNT_KIND, key, `00000000-0000-4000-8000-00000000000${String(index + 1)}`);
  });
  if (city) ledger.put(SEED_LOCATION_KIND, SEED_PRIMARY_CITY, TORONTO);
  return ledger;
}

describe('ProfileStagingSeedContributor', () => {
  it('registers itself and needs the accounts', () => {
    const registered: unknown[] = [];
    const contributor = new ProfileStagingSeedContributor(
      { register: (entry: unknown) => registered.push(entry) } as never,
      {} as never,
    );
    contributor.onModuleInit();
    expect(registered).toEqual([contributor]);
    expect(contributor.needs).toEqual([SEED_ACCOUNT_KIND]);
  });

  it('writes Date Mode for each dater in the fixture city, declaratively', async () => {
    const query = vi.fn(async (..._args: unknown[]) => []);
    const contributor = new ProfileStagingSeedContributor(
      { register: () => undefined } as never,
      { query } as never,
    );

    const outcome = await contributor.seed(ledgerWith(true));

    expect(outcome.written).toEqual({ profiles: STAGING_DATER_KEYS.length });
    expect(query).toHaveBeenCalledTimes(STAGING_DATER_KEYS.length);
    for (const [index, key] of STAGING_DATER_KEYS.entries()) {
      const [sql, params] = query.mock.calls[index] as [string, unknown[]];
      expect(sql).toContain('dating_enabled = true');
      expect(sql).toContain('ON CONFLICT (user_id) DO UPDATE');
      expect(params).toEqual([
        `00000000-0000-4000-8000-00000000000${String(index + 1)}`,
        stagingAccount(key)?.displayName,
        TORONTO,
      ]);
    }
  });

  it('seeds no badge — "verified" is granted by the pilot script, never manufactured', async () => {
    const query = vi.fn(async (..._args: unknown[]) => []);
    const contributor = new ProfileStagingSeedContributor(
      { register: () => undefined } as never,
      { query } as never,
    );
    const outcome = await contributor.seed(ledgerWith(false));

    for (const [sql] of query.mock.calls as [string][]) expect(sql).not.toContain('user_badges');
    expect(outcome.deferred?.['photo_verified']).toContain('pilot-date-events.sh');
    // With the GeoNames import in place of the fixture, there is no city to name.
    expect((query.mock.calls[0] as [string, unknown[]])[1][2]).toBeNull();
  });
});
