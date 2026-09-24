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
import {
  LIKE_QUOTA_COUNTER_KEY,
  MATCH_RULE_INPUT_FIELD_KEYS,
  type AdminDatingConsumableRules,
  type AdminDatingFeedRules,
  type AdminDatingMatchRules,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { AdminDatingConsumableRulesResponse } from '../dto/dating-consumables.dto.js';
import { AdminDatingFeedRulesResponse, AdminDatingMatchRulesResponse } from '../dto/dating.dto.js';

const READ = 'permission.dating.read';

/** A key's resolved value, or `null` while it has no row at any scope (P68). */
async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ConfigValueUnavailableError) return null;
    throw error;
  }
}

/** The stored rows of a key, as the two views list them. */
const rowsOf = (rows: readonly { scope: string; value: unknown; updatedAt: string }[]) =>
  rows.map((row) => ({ scope: row.scope, value: row.value, updatedAt: row.updatedAt }));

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

  @Get('consumable-rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Notes, SuperSwipe, Spotlight, Liked You and Discover as resolved (DATE-5, DATE-3).',
    description:
      'P68. The global values of every key the five features read — Spotlight’s two carry ' +
      '`configured`, false until both have a row (Spotlights are refused until then) — the two ' +
      'surface flags, and the three weekly grants. Packs and prices are `/admin/consumables`; each ' +
      'block names where it is edited; nothing is edited here.',
  })
  @ApiOkResponse({ type: AdminDatingConsumableRulesResponse })
  async consumableRules(): Promise<AdminDatingConsumableRules> {
    const [maxLength, minutes, multiplier, recommendedCount, refreshTime, refreshCron, weights] =
      await Promise.all([
        this.config.get('messaging.note_max_length'),
        optional(async () => this.config.get('dating.spotlight_minutes')),
        optional(async () => this.config.get('dating.spotlight_multiplier')),
        this.config.get('discover.recommended_count'),
        this.config.get('discover.refresh_time'),
        this.config.get('discover.refresh_cron'),
        this.config.get('discover.compatibility_weights'),
      ]);
    return {
      notes: { maxLength, grant: 'dating.note', editor: '/admin/config' },
      superswipe: { grant: 'dating.superswipe' },
      spotlight: {
        grant: 'dating.spotlight',
        minutes,
        multiplier,
        configured: minutes !== null && multiplier !== null,
        editor: '/admin/config',
      },
      likedYou: { flag: 'liked_you', full: 'dating.liked_you.full' },
      discover: {
        flag: 'discover',
        recommendedCount,
        refreshTime,
        refreshCron,
        weights,
        editor: '/admin/config',
      },
      grantsEditor: '/admin/plans',
      catalogueEditor: '/admin/consumables',
      flagsEditor: '/admin/flags',
    };
  }

  @Get('match-rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'The matching rules as resolved: timers, first-move rules, grants (DATE-4).',
    description:
      'P67. `timers` are the four `match.*` rows — `extendLimit` and `expiringNoticeHours` carry ' +
      '`configured`, false until an administrator writes a row (extends are refused, no notice ' +
      'is sent) — and the two Date Mode effects that bear on a match. `firstMove` is the rule ' +
      'table and the three profile answers it reads; `grants` the two plan cells. Each block ' +
      'names where it is edited; nothing is edited here. `instantMatch` (P87c) is the second way ' +
      'a match comes to exist: the event kinds and the window Instant Match runs at, and the flag ' +
      'that switches it on.',
  })
  @ApiOkResponse({ type: AdminDatingMatchRulesResponse })
  async matchRules(): Promise<AdminDatingMatchRules> {
    const [
      defaultExpiryHours,
      extendHours,
      limitRows,
      noticeRows,
      rules,
      offEffects,
      instantRules,
      instantRows,
    ] = await Promise.all([
      this.config.get('match.default_expiry_hours'),
      this.config.get('match.extend_hours'),
      this.config.rowsFor('match.extend_limit'),
      this.config.rowsFor('match.expiring_notice_hours'),
      this.config.get('match.first_move_rules'),
      this.config.get('dating.mode_off_effects'),
      this.config.get('dating.instant_match_rules'),
      this.config.rowsFor('dating.instant_match_rules'),
    ]);
    return {
      timers: {
        defaultExpiryHours,
        extendHours,
        extendLimit: {
          key: 'match.extend_limit',
          configured: limitRows.length > 0,
          rows: rowsOf(limitRows),
        },
        expiringNoticeHours: {
          key: 'match.expiring_notice_hours',
          configured: noticeRows.length > 0,
          rows: rowsOf(noticeRows),
        },
        pausedWhenModeOff: offEffects.pauseMatchTimers,
        chatsWritableWhenModeOff: offEffects.chatsWritable,
        editor: '/admin/config',
      },
      firstMove: {
        key: 'match.first_move_rules',
        rules,
        inputs: [...MATCH_RULE_INPUT_FIELD_KEYS],
        openingMovesFlag: 'opening_moves',
        editor: '/admin/config',
        flagEditor: '/admin/flags',
      },
      grants: { extend: 'dating.extend', rematch: 'dating.rematch', editor: '/admin/plans' },
      /*
       * P87c · `EVT-10`. The second way a match comes to exist. Explained,
       * never edited: the kinds and the window are a `config` row Central
       * Settings owns and the switch is a flag System ▸ Feature Flags owns,
       * so a second editor here could only drift from them (P74's shape).
       * There is no feature key — §29 sells no tier of it (q543).
       */
      instantMatch: {
        key: 'dating.instant_match_rules',
        rules: instantRules,
        rows: rowsOf(instantRows),
        flagKey: 'instant_match',
        featureKey: null,
        editor: '/admin/config',
        flagEditor: '/admin/flags',
      },
    };
  }
}
