/**
 * §40's Dating ▸ People Feed, explained not edited (P66 · `DATE-1`).
 */

import { describe, expect, it } from 'vitest';
import { AdminDatingFeedRulesSchema, AdminDatingMatchRulesSchema } from '@jeiger/contracts';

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

describe('GET /admin/dating/match-rules (P67)', () => {
  it('explains the timers, the first-move rules and the grants, and names every editor', async () => {
    const config = new FakeScopedConfig();
    const view = await new AdminDatingController(config as never).matchRules();

    expect(AdminDatingMatchRulesSchema.parse(view)).toEqual(view);
    expect(view.timers).toMatchObject({
      defaultExpiryHours: 24,
      extendHours: 72,
      extendLimit: { key: 'match.extend_limit', configured: false, rows: [] },
      expiringNoticeHours: { key: 'match.expiring_notice_hours', configured: false, rows: [] },
      pausedWhenModeOff: true,
      chatsWritableWhenModeOff: false,
      editor: '/admin/config',
    });
    expect(view.firstMove).toEqual({
      key: 'match.first_move_rules',
      rules: { rules: [] },
      inputs: ['gender', 'orientation', 'opening_moves'],
      openingMovesFlag: 'opening_moves',
      editor: '/admin/config',
      flagEditor: '/admin/flags',
    });
    expect(view.grants).toEqual({
      extend: 'dating.extend',
      rematch: 'dating.rematch',
      editor: '/admin/plans',
    });
  });

  it('reports a written limit and notice offset as configured, with their rows', async () => {
    const config = new FakeScopedConfig()
      .set('match.extend_limit', 'global', 3)
      .set('match.expiring_notice_hours', 'global', 4)
      .set('match.first_move_rules', 'global', {
        rules: [{ mover: { genders: ['woman'] }, other: { genders: ['man'] } }],
      });
    const view = await new AdminDatingController(config as never).matchRules();

    expect(view.timers.extendLimit).toMatchObject({
      configured: true,
      rows: [{ scope: 'global', value: 3 }],
    });
    expect(view.timers.expiringNoticeHours).toMatchObject({ configured: true });
    expect(view.firstMove.rules.rules).toHaveLength(1);
  });
});
