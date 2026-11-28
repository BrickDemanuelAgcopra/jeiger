/**
 * The JEIGER rating and the rating bodies' files (`TRN-12`; TASK-248d, PRD §12
 * q1450–q1453).
 *
 * | Route | Who |
 * |---|---|
 * | `GET /tournaments/:tournamentId/exports/dupr` | the organizer or a director: DUPR's match-import CSV (pickleball) |
 * | `GET /tournaments/:tournamentId/exports/usatt` | the organizer or a director: USATT's Results Template rows (table tennis singles) |
 * | `GET /me/tournament-ratings` | the caller's own JEIGER ratings |
 * | `GET /tournament-ratings/:userId` | any signed-in member's, unless either blocked the other |
 *
 * All four are reads, so they carry no `@Requires()`: the files ask
 * `tournament_rating_exports` (and the sport's flags) in the service, the
 * ratings `tournament_ratings`. Every answer names the rating as JEIGER's own —
 * nothing here is a DUPR, UTR or USATT rating, and nothing is sent to them.
 */

import { Controller, Get, Header, Param, Req, StreamableFile } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { TournamentRatingsResponse } from '@jeiger/contracts';
import { IsUUID } from 'class-validator';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { TournamentParamDto } from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import {
  TournamentExportService,
  type TournamentExportFormat,
} from './tournament-export.service.js';
import { TournamentRatingService } from './tournament-rating.service.js';

export class TournamentRatingUserParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments', version: '1' })
export class TournamentExportsController {
  constructor(private readonly exports: TournamentExportService) {}

  @Get(':tournamentId/exports/dupr')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({
    summary: 'A pickleball tournament’s final played matches as DUPR’s match-import CSV.',
  })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  @ApiForbiddenResponse({ description: '`tournament_rating_exports` is off for you.' })
  @ApiNotFoundResponse({ description: 'Not a tournament you organize or direct.' })
  @ApiUnprocessableEntityResponse({ description: '`export_unavailable`: not pickleball.' })
  async dupr(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<StreamableFile> {
    return this.file(principal, request, params.tournamentId, 'dupr');
  }

  @Get(':tournamentId/exports/usatt')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({
    summary: 'A table tennis tournament’s final played singles in USATT’s Results Template layout.',
  })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  @ApiForbiddenResponse({ description: '`tournament_rating_exports` is off for you.' })
  @ApiNotFoundResponse({ description: 'Not a tournament you organize or direct.' })
  @ApiUnprocessableEntityResponse({ description: '`export_unavailable`: not table tennis.' })
  async usatt(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<StreamableFile> {
    return this.file(principal, request, params.tournamentId, 'usatt');
  }

  private async file(
    principal: Principal,
    request: TournamentRequest,
    tournamentId: string,
    format: TournamentExportFormat,
  ): Promise<StreamableFile> {
    return translateTournamentError(async () => {
      const file = await this.exports.export(actorOf(principal, request), tournamentId, format);
      const bytes = Buffer.from(file.csv, 'utf8');
      return new StreamableFile(bytes, {
        type: 'text/csv; charset=utf-8',
        disposition: `attachment; filename="${file.filename}"`,
        length: bytes.length,
      });
    });
  }
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeTournamentRatingsController {
  constructor(private readonly ratings: TournamentRatingService) {}

  @Get('tournament-ratings')
  @ApiOperation({ summary: 'My JEIGER ratings, one per sport (JEIGER’s own, not DUPR/UTR/USATT).' })
  @ApiOkResponse({ description: '`TournamentRatingsResponse`.' })
  @ApiNotFoundResponse({ description: '`tournament_ratings` is off for you.' })
  async mine(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
  ): Promise<TournamentRatingsResponse> {
    return translateTournamentError(async () =>
      this.ratings.ratingsFor(actorOf(principal, request), principal.id),
    );
  }
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournament-ratings', version: '1' })
export class TournamentRatingsController {
  constructor(private readonly ratings: TournamentRatingService) {}

  @Get(':userId')
  @ApiOperation({
    summary: 'A member’s JEIGER ratings, one per sport (JEIGER’s own, not DUPR/UTR/USATT).',
  })
  @ApiOkResponse({ description: '`TournamentRatingsResponse`.' })
  @ApiNotFoundResponse({ description: 'Off for you, or either of you blocked the other.' })
  async ofUser(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentRatingUserParamDto,
  ): Promise<TournamentRatingsResponse> {
    return translateTournamentError(async () =>
      this.ratings.ratingsFor(actorOf(principal, request), params.userId),
    );
  }
}
