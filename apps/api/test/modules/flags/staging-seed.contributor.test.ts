/**
 * `FlagsStagingSeedContributor` (P41a · FLAG-1; TASK-117a part 4).
 *
 * The seed puts PDD §19 step 1's three "off" flags back on every staging
 * release, and **never touches `masonry_home_v2`**: the home page is the
 * masonry now, and a release that reset the flag switched staging's home back
 * to the fallback every time somebody had turned it on.
 */

import { describe, expect, it, vi } from 'vitest';

import { FlagsStagingSeedContributor } from '../../../src/modules/flags/staging-seed.contributor.js';

function contributor() {
  const flags = { set: vi.fn(async (_key: string, _record: unknown, _actor: null) => undefined) };
  const registry = { register: vi.fn() };
  return {
    flags,
    seed: new FlagsStagingSeedContributor(registry as never, flags as never),
  };
}

describe('FlagsStagingSeedContributor', () => {
  it('forces the three Phase 1 flags off, with no targeting left behind', async () => {
    const { flags, seed } = contributor();

    const outcome = await seed.seed();

    expect(flags.set.mock.calls).toEqual([
      ['date_events', { state: 'disabled', rolloutPct: 0, targeting: {} }, null],
      ['rps_challenge', { state: 'disabled', rolloutPct: 0, targeting: {} }, null],
      ['gift_this', { state: 'disabled', rolloutPct: 0, targeting: {} }, null],
    ]);
    expect(outcome).toEqual({ written: { feature_flags: 3 } });
  });

  it('leaves masonry_home_v2 to the console', async () => {
    const { flags, seed } = contributor();

    await seed.seed();

    expect(flags.set.mock.calls.map(([key]) => key)).not.toContain('masonry_home_v2');
  });
});
