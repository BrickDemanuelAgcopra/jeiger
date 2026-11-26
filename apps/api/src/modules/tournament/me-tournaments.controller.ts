/**
 * `/api/v1/me/tournaments` and `/api/v1/me/tournament-entries` — a person's own
 * tournaments (`TRN-1`, `TRN-4`; TASK-244b): the ones they organize (with every
 * entry and the staff, drafts included) and the entries they are on.
 *
 * Reads only: no `@Requires()`, nothing to waive. Organizing reads are the
 * organizer's alone (anybody else: 404), so a lapsed plan still shows what was made.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { MyTournamentEntryView, TournamentView } from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentPageQueryDto, TournamentParamDto } from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import {
  TournamentOrganizerService,
  type TournamentManageView,
} from './tournament-organizer.service.js';
import { TournamentRegistrationService } from './tournament-registration.service.js';

const DEFAULT_LIMIT = 25;

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeTournamentsController {
  constructor(
    private readonly organizer: TournamentOrganizerService,
    private readonly registration: TournamentRegistrationService,
  ) {}

  @Get('tournaments')
  @ApiOperation({ summary: 'The tournaments I organize, newest first.' })
  @ApiOkResponse({ description: '`{ items: TournamentView[], total }`.' })
  async organized(
    @CurrentUser() principal: Principal,
    @Query() query: TournamentPageQueryDto,
  ): Promise<{ readonly items: TournamentView[]; readonly total: number }> {
    return this.organizer.listMine(principal.id, query.limit ?? DEFAULT_LIMIT, query.offset ?? 0);
  }

  @Get('tournaments/:tournamentId')
  @ApiOperation({ summary: 'One tournament I organize, with every entry and the staff.' })
  @ApiOkResponse({ description: '`{ tournament, entries, staff }`.' })
  @ApiNotFoundResponse({ description: 'Not a tournament you organize.' })
  async manage(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentManageView> {
    return translateTournamentError(async () =>
      this.organizer.manage(principal.id, params.tournamentId),
    );
  }

  @Get('tournament-entries')
  @ApiOperation({ summary: 'Every tournament entry I am on.' })
  @ApiOkResponse({ description: '`MyTournamentEntryView[]`.' })
  async entries(@CurrentUser() principal: Principal): Promise<MyTournamentEntryView[]> {
    return this.registration.mine(principal.id);
  }
}
