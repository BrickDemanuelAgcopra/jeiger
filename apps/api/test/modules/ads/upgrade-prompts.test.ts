/**
 * `AdUpgradePromptService` (TASK-092g): a prompt claimed only by the viewer it
 * was minted for, and the per-placement impressions the conversion report
 * divides by.
 */

import { describe, expect, it } from 'vitest';

import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import { AdUpgradePromptService } from '../../../src/modules/ads/serving/upgrade-prompts.service.js';
import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import { FakeAdsRedis, FakeFlags, fakeConfig } from './support/ads-fakes.js';

const USER = '11111111-1111-4111-8111-111111111111';
const PROMPT = 'CCCCCCCCCCCCCCCCCCCCCC';

function service(rows: unknown[] = []) {
  const redis = new FakeAdsRedis();
  const prompts = new AdUpgradePromptService(
    new AdCountersService(redis),
    new FakeFlags() as never,
    fakeConfig() as never,
    { query: async () => rows } as never,
  );
  return { redis, prompts };
}

describe('AdUpgradePromptService', () => {
  it('refuses a prompt whose record names another viewer or an unknown placement', async () => {
    const { redis, prompts } = service();
    const at = '2026-05-01T00:00:00.000Z';
    await redis.set(
      adKeys.upgradePrompt(PROMPT),
      JSON.stringify({ userId: 'other', placement: 'search', servedAt: at }),
      'EX',
      60,
    );
    expect(await prompts.claim(PROMPT, USER)).toBeNull();
    await redis.set(
      adKeys.upgradePrompt(PROMPT),
      JSON.stringify({ userId: USER, placement: 'nowhere', servedAt: at }),
      'EX',
      60,
    );
    expect(await prompts.claim(PROMPT, USER)).toBeNull();
    await redis.set(
      adKeys.upgradePrompt(PROMPT),
      JSON.stringify({ userId: USER, placement: 'search', servedAt: 'not a date' }),
      'EX',
      60,
    );
    expect(await prompts.claim(PROMPT, USER)).toBeNull();
  });

  it('logs rather than throws when the record is not JSON', async () => {
    const { redis, prompts } = service();
    await redis.set(adKeys.upgradePrompt(PROMPT), '{', 'EX', 60);
    expect(await prompts.claim(PROMPT, USER)).toBeNull();
  });

  it('sums impressions per known placement and drops any other', async () => {
    const { prompts } = service([
      { placement: 'search', impressions: '12' },
      { placement: 'retired', impressions: '3' },
    ]);
    const byPlacement = await prompts.impressionsByPlacement('2026-05-01', '2026-05-07');
    expect([...byPlacement]).toEqual([['search', 12]]);
  });
});
