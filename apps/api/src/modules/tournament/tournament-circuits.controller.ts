/**
 * `/api/v1/tournament-circuits` — season circuits (`TRN-3`; TASK-248, PDD §8.14
 * "Circuits", PRD §12 q1400, q1401).
 *
 * | Route | Who |
 * |---|---|
 * | `POST /tournament-circuits` | an organizer (`@Requires('tournament.create')`) |
 * | `PUT /tournament-circuits/:circuitId` | its organizer |
 * | `POST /tournament-circuits/:circuitId/stops` | its organizer: a division of their own tournament |
 * | `DELETE /tournament-circuits/:circuitId/stops/:stopId` | its organizer |
 * | `PUT /tournament-circuits/:circuitId/stops/:stopId/league-week` | its organizer: the league week it is played in (TASK-248b) |
 * | `GET /tournament-circuits/:circuitId/stops/:stopId/league-week` | its organizer: that week's courts and window (TASK-248b) |
 * | `GET /tournament-circuits/:circuitId` | anybody (`TournamentCircuitsPublicController`) |
 * | `GET /me/tournament-circuits` | the organizer's own (`MeTournamentCircuitsController`) |
 *
 * Making and editing a circuit is starting something, so the writes carry
 * `@Requires('tournament.create')`; the `tournaments_circuits` flag is asked in
 * the service. Anybody else's circuit is a 404.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  TournamentCircuitInputSchema,
  TournamentCircuitStopWeekInputSchema,
  type TournamentCircuitInput,
  type TournamentCircuitLeagueWeekView,
  type TournamentCircuitSummary,
  type TournamentCircuitView,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  TournamentCircuitDto,
  TournamentCircuitParamDto,
  TournamentCircuitStopDto,
  TournamentCircuitStopParamDto,
  TournamentCircuitStopWeekDto,
} from './dto/tournament-r5.dto.js';
import { TournamentRejectedError, translateTournamentError } from './tournament.errors.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import { TournamentCircuitService } from './tournament-circuit.service.js';

/** The circuit as the rules read it: a plain object of the fields sent, parsed strictly. */
function circuitInputOf(body: TournamentCircuitDto): TournamentCircuitInput {
  const parsed = TournamentCircuitInputSchema.safeParse({
    name: body.name,
    description: body.description ?? null,
    points: body.points,
    venueLeagueId: body.venueLeagueId ?? null,
  });
  if (!parsed.success) {
    throw new TournamentRejectedError('invalid_circuit', 'This circuit is not well formed.', {
      issues: parsed.error.issues.map((issue) => issue.path.map(String).join('.')),
    });
  }
  return parsed.data;
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournament-circuits', version: '1' })
export class TournamentCircuitsController {
  constructor(private readonly circuits: TournamentCircuitService) {}

  @Post()
  @Requires('tournament.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Make a season circuit with its points schedule.' })
  @ApiCreatedResponse({ description: '`TournamentCircuitView`.' })
  @ApiUnprocessableEntityResponse({
    description: '`invalid_circuit`, or `venue_league_invalid` (not a league you run).',
  })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Body() body: TournamentCircuitDto,
  ): Promise<TournamentCircuitView> {
    return translateTournamentError(async () =>
      this.circuits.create(actorOf(principal, request), circuitInputOf(body)),
    );
  }

  @Put(':circuitId')
  @Requires('tournament.create')
  @ApiOperation({ summary: 'Edit a circuit: its name, points schedule or venue league.' })
  @ApiOkResponse({ description: '`TournamentCircuitView`.' })
  @ApiNotFoundResponse({ description: 'Not your circuit.' })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentCircuitParamDto,
    @Body() body: TournamentCircuitDto,
  ): Promise<TournamentCircuitView> {
    return translateTournamentError(async () =>
      this.circuits.update(actorOf(principal, request), params.circuitId, circuitInputOf(body)),
    );
  }

  @Post(':circuitId/stops')
  @Requires('tournament.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Link a division of one of your tournaments as a stop.' })
  @ApiOkResponse({ description: '`TournamentCircuitView`.' })
  @ApiNotFoundResponse({ description: 'Not your circuit.' })
  @ApiUnprocessableEntityResponse({ description: '`invalid_circuit`, naming the problem.' })
  async addStop(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentCircuitParamDto,
    @Body() body: TournamentCircuitStopDto,
  ): Promise<TournamentCircuitView> {
    return translateTournamentError(async () =>
      this.circuits.addStop(actorOf(principal, request), params.circuitId, {
        tournamentId: body.tournamentId,
        divisionId: body.divisionId,
      }),
    );
  }

  @Delete(':circuitId/stops/:stopId')
  @Requires('tournament.create')
  @ApiOperation({ summary: 'Unlink a stop; its points leave the table.' })
  @ApiOkResponse({ description: '`TournamentCircuitView`.' })
  @ApiNotFoundResponse({ description: 'Not your circuit, or no such stop.' })
  async removeStop(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentCircuitStopParamDto,
  ): Promise<TournamentCircuitView> {
    return translateTournamentError(async () =>
      this.circuits.removeStop(actorOf(principal, request), params.circuitId, params.stopId),
    );
  }

  @Put(':circuitId/stops/:stopId/league-week')
  @Requires('tournament.create')
  @ApiOperation({
    summary:
      'Name the week of the circuit’s venue league a stop is played in (its courts and times).',
  })
  @ApiOkResponse({ description: '`TournamentCircuitView`.' })
  @ApiNotFoundResponse({ description: 'Not your circuit, or no such stop.' })
  @ApiUnprocessableEntityResponse({
    description:
      '`league_week_invalid`: no league, not yours, no such week, not booked, no courts.',
  })
  async setStopWeek(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentCircuitStopParamDto,
    @Body() body: TournamentCircuitStopWeekDto,
  ): Promise<TournamentCircuitView> {
    return translateTournamentError(async () =>
      this.circuits.setStopWeek(
        actorOf(principal, request),
        params.circuitId,
        params.stopId,
        stopWeekOf(body),
      ),
    );
  }

  /** A read: no `@Requires()`. */
  @Get(':circuitId/stops/:stopId/league-week')
  @ApiOperation({ summary: 'The league week a stop names, with its booked courts and window.' })
  @ApiOkResponse({ description: '`TournamentCircuitLeagueWeekView`.' })
  @ApiNotFoundResponse({ description: 'Not your circuit, or no such stop.' })
  async stopWeek(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentCircuitStopParamDto,
  ): Promise<TournamentCircuitLeagueWeekView> {
    return translateTournamentError(async () =>
      this.circuits.stopWeek(actorOf(principal, request), params.circuitId, params.stopId),
    );
  }
}

/** TASK-248b (q1426): the week as the rules read it, parsed strictly from the field sent. */
function stopWeekOf(body: TournamentCircuitStopWeekDto): number | null {
  const parsed = TournamentCircuitStopWeekInputSchema.safeParse({ week: body.week });
  if (!parsed.success) {
    throw new TournamentRejectedError('league_week_invalid', 'Name a week number, or none.', {
      problem: 'not_a_week',
    });
  }
  return parsed.data.week;
}

/** A circuit's public page (the public pages' rule): no account, no `@Requires()`. */
@ApiTags('tournaments')
@Public()
@Controller({ path: 'tournament-circuits', version: '1' })
export class TournamentCircuitsPublicController {
  constructor(private readonly circuits: TournamentCircuitService) {}

  @Get(':circuitId')
  @ApiOperation({ summary: 'A circuit, its stops and its points table (computed on read).' })
  @ApiOkResponse({ description: '`TournamentCircuitView`.' })
  @ApiNotFoundResponse({ description: 'No such circuit, or circuits are off for you.' })
  async view(
    @Req() request: FlagRequestContext,
    @Param() params: TournamentCircuitParamDto,
  ): Promise<TournamentCircuitView> {
    return translateTournamentError(async () =>
      this.circuits.view(params.circuitId, buildFlagContext(request)),
    );
  }
}

/** The organizer's own circuits. A read: no `@Requires()`. */
@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'me/tournament-circuits', version: '1' })
export class MeTournamentCircuitsController {
  constructor(private readonly circuits: TournamentCircuitService) {}

  @Get()
  @ApiOperation({ summary: 'The circuits you organize, newest first.' })
  @ApiOkResponse({ description: '`TournamentCircuitSummary[]`.' })
  async mine(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
  ): Promise<TournamentCircuitSummary[]> {
    return translateTournamentError(async () => this.circuits.mine(actorOf(principal, request)));
  }
}
