/**
 * §40's Dating ▸ People Feed, explained not edited (P66 · `DATE-1`).
 */

import { describe, expect, it } from 'vitest';
import { AdminDatingFeedRulesSchema } from '@jeiger/contracts';

import { AdminDatingController } from '../../../src/modules/dating/swipes/admin-dating.controller.js';
import { FakeScopedConfig } from './support/swipe-fakes.js';

describe('GET /admin/dating/feed-rules', () => {
  it('says the like quota is unconfigured until a row exists, and names every editor', async () => {
    const config = new FakeScopedConfig();
    const view = await new AdminDatingController(config as never).feedRules();

    expect(AdminDatingFeedRulesSchema.parse(view)).toEqual(view);
    expect(view.likeQuota).toMatchObject({
      configured: false,
      rows: [],
      counterKey: 'dating.likes',
    });
    expect(view.reset).toEqual({
      timeZone: 'UTC',
      resetCron: '10 0 * * *',
      reconcileCron: '30 3 * * *',
      editor: '/admin/config',
    });
    expect(view.grants).toEqual({
      unlimitedLikes: 'dating.likes.unlimited',
      backtrack: 'dating.backtrack',
      editor: '/admin/plans',
    });
    expect(view.engine).toMatchObject({
      poolSize: 500,
      cacheSeconds: 300,
      hiddenWhenModeOff: true,
    });
  });

  it('lists every stored row of the quota, at every scope', async () => {
    const config = new FakeScopedConfig()
      .set('dating.daily_like_quota', 'global', 25)
      .set('dating.daily_like_quota', 'plan:22222222-2222-4222-8222-222222222222', 100);
    const view = await new AdminDatingController(config as never).feedRules();

    expect(view.likeQuota.configured).toBe(true);
    expect(view.likeQuota.rows.map((row) => [row.scope, row.value])).toEqual([
      ['global', 25],
      ['plan:22222222-2222-4222-8222-222222222222', 100],
    ]);
  });
});
