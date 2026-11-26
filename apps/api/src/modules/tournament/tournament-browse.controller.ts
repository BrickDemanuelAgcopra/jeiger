/**
 * `GET /api/v1/tournaments` and `GET /api/v1/tournament-rulesets` — what
 * anybody may browse (`TRN-1`, `TRN-9`; TASK-244i, PRD §12 q1365).
 *
 * The browse lists published tournaments only — never a draft, never one
 * cancelled or archived — of the sports whose flags are on for the visitor,
 * soonest first, keyed on `(starts_at, id)` after the cursor's row. The
 * rulesets are the published ones an organizer may pick for a draft.
 *
 * Both are `@Public()` reads, so they carry no `@Requires()` and the sweep has
 * nothing to waive; neither takes `@CurrentUser()` (the `public-routes` rule).
 * `GET /tournaments` lives beside `TournamentsController`'s writes on the same
 * path, which has no `GET` of its own, and beside `TournamentPublicController`'s
 * `GET /tournaments/:tournamentId` — a different pattern, so neither shadows
 * the other (`route-shadowing.e2e.test.ts`).
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { TournamentBrowsePage, TournamentRulesetSummary } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import {
  TournamentBrowseQueryDto,
  TournamentPublishedRulesetQueryDto,
} from './dto/tournament.dto.js';
import { TournamentReadService } from './tournament-read.service.js';

@ApiTags('tournaments')
@Public()
@Controller({ path: 'tournaments', version: '1' })
export class TournamentBrowseController {
  constructor(private readonly reads: TournamentReadService) {}

  @Get()
  @ApiOperation({
    summary: 'Published tournaments, soonest first, by sport, region, dates and open registration.',
  })
  @ApiOkResponse({ description: '`TournamentBrowsePage`.' })
  async browse(
    @Req() request: FlagRequestContext,
    @Query() query: TournamentBrowseQueryDto,
  ): Promise<TournamentBrowsePage> {
    return this.reads.browse(
      {
        ...(query.sport === undefined ? {} : { sport: query.sport }),
        ...(query.region === undefined ? {} : { region: query.region }),
        ...(query.open === undefined ? {} : { open: query.open === 'true' }),
        ...(query.from === undefined ? {} : { from: new Date(query.from) }),
        ...(query.to === undefined ? {} : { to: new Date(query.to) }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      },
      buildFlagContext(request),
    );
  }
}

@ApiTags('tournaments')
@Public()
@Controller({ path: 'tournament-rulesets', version: '1' })
export class TournamentRulesetsPublicController {
  constructor(private readonly reads: TournamentReadService) {}

  @Get()
  @ApiOperation({ summary: 'The published rulesets an organizer may pick, newest version first.' })
  @ApiOkResponse({ description: '`TournamentRulesetSummary[]`.' })
  async list(
    @Query() query: TournamentPublishedRulesetQueryDto,
  ): Promise<TournamentRulesetSummary[]> {
    return this.reads.publishedRulesets(query.sport);
  }
}
