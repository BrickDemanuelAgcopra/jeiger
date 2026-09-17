/**
 * §40's Games section — RPS Rooms, Results & Forfeits, Leaderboards, Cheat
 * Reports (`RPS-7`; P64 · TASK-064; ADR-072). Rules is not here: every
 * `rps.*` rule is a `config` row, and `/admin/config` is its one editor.
 *
 * Read-only but for one route, deliberately. A game is decided under its own
 * lock by `GameService` and logged in `rps_game_log`; a cheat finding is a
 * Trust & Safety case with its own queue, actor and audit; a board is built
 * by a job from figures nobody edits. A console that acted on any of them
 * would be a transition with no honest actor (the P55 rule). The one write is
 * the leaderboard **rebuild** — an enqueue, audited, under
 * `permission.games.manage` — so an administrator who changed
 * `rps.leaderboard` can see the result without waiting for the night.
 *
 * `permission.games.read` on every read: non-mutating, so the Read-only
 * Auditor and Analytics hold it by derivation. `@AdminOnly()` as well, which
 * `test/admin-routes.e2e.test.ts` sweeps for.
 *
 * The literal routes are declared before nothing parameterised, so there is
 * no ordering trap here; the consumer controller has one and asserts it.
 */

import { Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  AdminRpsLeaderboard,
  AdminRpsResult,
  AdminRpsRooms,
  RpsCheatReport,
} from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminCheatReportsQueryDto,
  AdminLeaderboardsQueryDto,
  AdminResultsQueryDto,
  RebuildAcceptedResponse,
} from '../dto/standings.dto.js';
import { GAME_STANDINGS_QUEUE, STANDINGS_LEADERBOARDS_JOB } from '../game.jobs.js';
import { RpsStandingsService } from '../standings/rps-standings.service.js';

const READ = 'permission.games.read';
const MANAGE = 'permission.games.manage';
const DEFAULT_LIMIT = 25;

export const GAME_AUDIT_ENTITY_TYPE = 'rps_leaderboard';
export const GAME_AUDIT_ACTIONS = { rebuild: 'games.leaderboards.rebuild' } as const;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/games', version: '1' })
export class AdminGamesController {
  constructor(
    private readonly standings: RpsStandingsService,
    private readonly queues: QueueService,
    private readonly audit: AuditService,
  ) {}

  @Get('rooms')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Live games and the game server’s heartbeat.',
    description:
      'Every game in Created or InProgress with its open cycle’s deadline, and when the Colyseus ' +
      'server last reported in — the two facts PDD §9.2’s outage fallback is decided from.',
  })
  @ApiOkResponse({ description: 'AdminRpsRooms.' })
  rooms(): Promise<AdminRpsRooms> {
    return this.standings.adminRooms();
  }

  @Get('results')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Ended games under one preset filter.',
    description:
      'Results & Forfeits: all, decided by play, decided by forfeit, fallen back, or cancelled; ' +
      'optionally one account’s. Newest first.',
  })
  @ApiOkResponse({ description: '{ items: AdminRpsResult[], total }.' })
  results(
    @Query() query: AdminResultsQueryDto,
  ): Promise<{ items: AdminRpsResult[]; total: number }> {
    return this.standings.adminResults(query.filter ?? 'all', query.userId, {
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
  }

  @Get('leaderboards')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Every board built for the current period.',
    description:
      'The global board and one per country that has a listed player, as the nightly job ' +
      'or the last rebuild left them. `hiddenCount` is how many players the build left out.',
  })
  @ApiOkResponse({ description: 'AdminRpsLeaderboard[].' })
  leaderboards(@Query() query: AdminLeaderboardsQueryDto): Promise<AdminRpsLeaderboard[]> {
    return this.standings.adminLeaderboards(query.period ?? 'weekly');
  }

  @Post('leaderboards/rebuild')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Rebuild every board now.',
    description:
      'Enqueues the same job the night runs. Accepted, not done: the worker answers, and the ' +
      'boards read the new figures once it has. Written to admin_audit.',
  })
  @ApiOkResponse({ type: RebuildAcceptedResponse })
  async rebuild(@CurrentUser() principal: Principal): Promise<RebuildAcceptedResponse> {
    const job = await this.queues.add(GAME_STANDINGS_QUEUE, STANDINGS_LEADERBOARDS_JOB, {});
    const jobId = String(job.id ?? '');
    await this.audit.record({
      actorId: principal.id,
      action: GAME_AUDIT_ACTIONS.rebuild,
      entityType: GAME_AUDIT_ENTITY_TYPE,
      entityId: jobId,
      before: null,
      after: { jobId, requestedAt: new Date().toISOString() },
    });
    return { jobId };
  }

  @Get('cheat-reports')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'The cheat-report feed.',
    description:
      'Every finding the scan wrote, newest first, with the Trust & Safety case it was filed ' +
      'to. The decision is the case’s; this list changes nothing.',
  })
  @ApiOkResponse({ description: '{ items: RpsCheatReport[], total }.' })
  cheatReports(
    @Query() query: AdminCheatReportsQueryDto,
  ): Promise<{ items: RpsCheatReport[]; total: number }> {
    return this.standings.adminCheatReports(
      { kind: query.kind, userId: query.userId },
      { limit: query.limit ?? DEFAULT_LIMIT, offset: query.offset ?? 0 },
    );
  }
}
