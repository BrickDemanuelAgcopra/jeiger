/**
 * §40's Dating ▸ People Feed — the rules, explained (P66 · TASK-066; `DATE-1`;
 * feature map §15 "Feed config, quota manager, reset scheduler, entitlements").
 *
 * Nothing is edited here, and that is the design (the P54/P64 rule: a rule
 * another surface owns is explained, not edited). Every figure is resolved
 * through `ConfigStore`, so the panel cannot drift from what the feed runs
 * on, and each block names its editor: a rule is a `/admin/config` row, a
 * grant is a `/admin/plans` cell. "Interaction rules" in §15's admin column
 * names nothing any document defines, so there is no block for it
 * (PRD §12 q376). No per-account view or reset either — no document names
 * one, and `QuotaService` has no reset (q378).
 *
 * `@AdminOnly()` as well, which `test/admin-routes.e2e.test.ts` sweeps for.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { LIKE_QUOTA_COUNTER_KEY, type AdminDatingFeedRules } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { AdminDatingFeedRulesResponse } from '../dto/dating.dto.js';

const READ = 'permission.dating.read';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/dating', version: '1' })
export class AdminDatingController {
  constructor(private readonly config: ConfigStore) {}

  @Get('feed-rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary:
      'The People Feed’s rules as resolved: like quota, reset schedule, grants, engine keys.',
    description:
      '`likeQuota.rows` are every stored `dating.daily_like_quota` row (plan, region, global); ' +
      '`configured` is false until one exists, and until then likes are refused. `reset` is the ' +
      'quota period boundary and the two bookkeeping schedules. `grants` names the two plan ' +
      'cells the feed asks for. Each block names where it is edited; nothing is edited here.',
  })
  @ApiOkResponse({ type: AdminDatingFeedRulesResponse })
  async feedRules(): Promise<AdminDatingFeedRules> {
    const [rows, timeZone, resetCron, reconcileCron, weights, poolSize, cacheSeconds, offEffects] =
      await Promise.all([
        this.config.rowsFor('dating.daily_like_quota'),
        this.config.get('quota.reset_timezone'),
        this.config.get('quota.reset_cron'),
        this.config.get('quota.reconcile_cron'),
        this.config.get('dating.weights'),
        this.config.get('dating.candidate_pool_size'),
        this.config.get('dating.candidate_cache_seconds'),
        this.config.get('dating.mode_off_effects'),
      ]);

    return {
      likeQuota: {
        key: 'dating.daily_like_quota',
        configured: rows.length > 0,
        rows: rows.map((row) => ({ scope: row.scope, value: row.value, updatedAt: row.updatedAt })),
        counterKey: LIKE_QUOTA_COUNTER_KEY,
        editor: '/admin/config',
      },
      reset: { timeZone, resetCron, reconcileCron, editor: '/admin/config' },
      grants: {
        unlimitedLikes: 'dating.likes.unlimited',
        backtrack: 'dating.backtrack',
        editor: '/admin/plans',
      },
      engine: {
        weights,
        poolSize,
        cacheSeconds,
        hiddenWhenModeOff: offEffects.hiddenFromCandidates,
        editor: '/admin/config',
      },
    };
  }
}
