/**
 * `/api/v1/tournaments/:tournamentId` (GET) — the public pages (`TRN-9`; TASK-244b):
 * a published tournament with its divisions, a division's entries (names and
 * standing only) and a locked draw's stages and matches. Open with no account; a
 * draft, or a tournament whose flags are off for the visitor, is a 404.
 *
 * Reads only, so no `@Requires()` and nothing for the sweep to waive.
 */

import { Controller, Get, Param, Req } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  TournamentPublicEntryView,
  TournamentStageView,
  TournamentStandingsView,
  TournamentView,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { TournamentDivisionParamDto, TournamentParamDto } from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import { TournamentMatchService } from './tournament-match.service.js';
import { TournamentReadService } from './tournament-read.service.js';

@ApiTags('tournaments')
@Public()
@Controller({ path: 'tournaments/:tournamentId', version: '1' })
export class TournamentPublicController {
  constructor(
    private readonly reads: TournamentReadService,
    private readonly matches: TournamentMatchService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'A published tournament and its divisions.' })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'No such published tournament.' })
  async tournament(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.reads.publicTournament(params.tournamentId, buildFlagContext(request)),
    );
  }

  @Get('divisions/:divisionId/entries')
  @ApiOperation({ summary: 'A division’s entries holding or queueing for a place, by name.' })
  @ApiOkResponse({ description: '`TournamentPublicEntryView[]`.' })
  @ApiNotFoundResponse({ description: 'No such published tournament or division.' })
  async entries(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentPublicEntryView[]> {
    return translateTournamentError(async () =>
      this.reads.publicEntries(params.tournamentId, params.divisionId, buildFlagContext(request)),
    );
  }

  @Get('divisions/:divisionId/draw')
  @ApiOperation({ summary: 'A division’s draw: stages and matches (empty before the lock).' })
  @ApiOkResponse({ description: '`TournamentStageView[]`.' })
  @ApiNotFoundResponse({ description: 'No such published tournament or division.' })
  async draw(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentStageView[]> {
    return translateTournamentError(async () =>
      this.reads.publicDraw(params.tournamentId, params.divisionId, buildFlagContext(request)),
    );
  }

  @Get('divisions/:divisionId/standings')
  @ApiOperation({
    summary: 'A division’s pool standings from final results, each row saying why it ranks there.',
  })
  @ApiOkResponse({ description: '`TournamentStandingsView`.' })
  @ApiNotFoundResponse({ description: 'No such published tournament or division.' })
  async standings(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentStandingsView> {
    return translateTournamentError(async () =>
      this.matches.standings(params.tournamentId, params.divisionId, buildFlagContext(request)),
    );
  }
}
