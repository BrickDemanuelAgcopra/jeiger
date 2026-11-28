/**
 * `/api/v1/tournaments` — an organizer's tournament (`TRN-1`–`TRN-4`; TASK-244b,
 * PDD §8.14, ADR-182).
 *
 * | Route | Gate |
 * |---|---|
 * | `POST /tournaments`, `PATCH /tournaments/:id`, `POST …/divisions`, `PATCH …/divisions/:divisionId`, `DELETE …/divisions/:divisionId` | `@Requires('tournament.create')` |
 * | `POST …/publish` | `@Requires('tournaments.per_month')` — the quota is spent at publish; `tournament.create` is asked in the service |
 * | `POST …/registration/open`, `…/registration/close`, `…/draw`, `PUT …/entries/:entryId/seed`, `POST …/staff`, `DELETE …/staff/:userId` | no `@Requires()` — `TournamentGate.assertMayRun` |
 * | `POST …/cancel` | no `@Requires()` — ownership alone |
 *
 * **Why the run routes carry no `@Requires()`.** A published tournament holds a
 * **completion grant** (PRD §12 q1358): if the organizer's plan lapses it can
 * still be run to the end. `@Requires('tournament.create')` would refuse that
 * organizer at `plan`, so the service asks `can('tournament.create')` itself and
 * lets a `plan` refusal through only for a tournament with a grant — a flag,
 * geo, mode or role refusal still refuses. Cancelling asks nothing but ownership:
 * nobody may be kept running a tournament by a plan or a switch. All are waived
 * `universal` in the `@Requires` sweep, the `AttendeesController` argument.
 *
 * Every route is the organizer's alone; anybody else gets the 404 a missing
 * tournament gets.
 */

import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type {
  SwissSettings,
  TeamTieSettings,
  TournamentEntryView,
  TournamentFormatSettings,
  TournamentStaffView,
  TournamentView,
} from '@jeiger/contracts';

import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  CreateTournamentDto,
  TournamentCancelDto,
  TournamentDivisionDto,
  TournamentDivisionParamDto,
  TournamentEntryParamDto,
  TournamentParamDto,
  TournamentSeedDto,
  TournamentStaffDto,
  TournamentStaffParamDto,
  TournamentSwissSettingsDto,
  TournamentTeamTieSettingsDto,
  UpdateTournamentDivisionDto,
  UpdateTournamentDto,
} from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import type { TournamentDraftPatch } from './tournament.store.js';
import { actorOf, type TournamentRequest } from './tournament-actor.js';
import {
  TournamentOrganizerService,
  type DivisionPatchInput,
} from './tournament-organizer.service.js';

/** The format settings a body sent, with nothing for a field it did not send. */
function formatSettingsOf(
  body: Pick<
    UpdateTournamentDivisionDto,
    | 'pools'
    | 'qualifiersPerPool'
    | 'thirdPlace'
    | 'grandFinalReset'
    | 'seeding'
    | 'swiss'
    | 'rotating'
    | 'teamTie'
  >,
): Partial<TournamentFormatSettings> {
  return {
    ...(body.pools === undefined ? {} : { pools: body.pools }),
    ...(body.qualifiersPerPool === undefined ? {} : { qualifiersPerPool: body.qualifiersPerPool }),
    ...(body.thirdPlace === undefined ? {} : { thirdPlace: body.thirdPlace }),
    ...(body.grandFinalReset === undefined ? {} : { grandFinalReset: body.grandFinalReset }),
    ...(body.seeding === undefined ? {} : { seeding: body.seeding }),
    ...(body.swiss === undefined ? {} : { swiss: swissOf(body.swiss) }),
    ...(body.rotating === undefined
      ? {}
      : { rotating: { rounds: body.rotating.rounds, courts: body.rotating.courts ?? null } }),
    ...(body.teamTie === undefined ? {} : { teamTie: teamTieOf(body.teamTie) }),
  };
}

/** TASK-245b: the tie settings as a plain object; a tie stops on the clinch unless told not to. */
function teamTieOf(dto: TournamentTeamTieSettingsDto): TeamTieSettings {
  return { system: dto.system, stopOnClinch: dto.stopOnClinch ?? true };
}

/** TASK-248: the Swiss settings as a plain object (never the DTO instance, `asSubmitted`'s rule). */
function swissOf(dto: TournamentSwissSettingsDto): SwissSettings {
  return { rounds: dto.rounds, byeScore: dto.byeScore, tiebreaks: [...dto.tiebreaks] };
}

function draftPatchOf(body: UpdateTournamentDto): TournamentDraftPatch {
  return {
    ...(body.title === undefined ? {} : { title: body.title }),
    ...(body.description === undefined ? {} : { description: body.description }),
    ...(body.region === undefined ? {} : { region: body.region }),
    ...(body.currency === undefined ? {} : { currency: body.currency }),
    ...(body.timezone === undefined ? {} : { timezone: body.timezone }),
    ...(body.startsAt === undefined ? {} : { startsAt: new Date(body.startsAt) }),
    ...(body.endsAt === undefined ? {} : { endsAt: new Date(body.endsAt) }),
    ...(body.feePayer === undefined ? {} : { feePayer: body.feePayer }),
    ...(body.rulesetId === undefined ? {} : { rulesetId: body.rulesetId }),
  };
}

function divisionPatchOf(body: UpdateTournamentDivisionDto): DivisionPatchInput {
  return {
    ...(body.name === undefined ? {} : { name: body.name }),
    ...(body.entryKind === undefined ? {} : { entryKind: body.entryKind }),
    ...(body.format === undefined ? {} : { format: body.format }),
    ...(body.capacity === undefined ? {} : { capacity: body.capacity }),
    ...(body.entryFeeMinor === undefined ? {} : { entryFeeMinor: body.entryFeeMinor }),
    formatSettings: formatSettingsOf(body),
  };
}

@ApiTags('tournaments')
@ApiBearerAuth()
@Controller({ path: 'tournaments', version: '1' })
export class TournamentsController {
  constructor(private readonly organizer: TournamentOrganizerService) {}

  @Post()
  @Requires('tournament.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Draft a tournament under the sport’s published ruleset.' })
  @ApiCreatedResponse({ description: '`TournamentView`.' })
  @ApiUnprocessableEntityResponse({ description: 'No published ruleset, or an invalid window.' })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Body() body: CreateTournamentDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.create(actorOf(principal, request), {
        sport: body.sport,
        title: body.title,
        description: body.description ?? null,
        region: body.region,
        currency: body.currency,
        timezone: body.timezone,
        startsAt: new Date(body.startsAt),
        endsAt: new Date(body.endsAt),
        ...(body.feePayer === undefined ? {} : { feePayer: body.feePayer }),
        ...(body.rulesetId === undefined ? {} : { rulesetId: body.rulesetId }),
      }),
    );
  }

  @Patch(':tournamentId')
  @Requires('tournament.create')
  @ApiOperation({ summary: 'Edit a draft tournament.' })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'No longer a draft.' })
  @ApiUnprocessableEntityResponse({ description: 'An invalid window or ruleset.' })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
    @Body() body: UpdateTournamentDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.update(actorOf(principal, request), params.tournamentId, draftPatchOf(body)),
    );
  }

  @Post(':tournamentId/divisions')
  @Requires('tournament.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a division to a draft tournament.' })
  @ApiCreatedResponse({ description: '`TournamentView` with the new division.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'No longer a draft.' })
  @ApiUnprocessableEntityResponse({
    description:
      'Not offered by the ruleset, over a plan limit, or a fee where no rail is offered (`rail_unavailable`).',
  })
  async addDivision(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
    @Body() body: TournamentDivisionDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.addDivision(actorOf(principal, request), params.tournamentId, {
        name: body.name,
        entryKind: body.entryKind,
        format: body.format,
        formatSettings: {
          pools: body.pools ?? null,
          qualifiersPerPool: body.qualifiersPerPool ?? null,
          thirdPlace: body.thirdPlace ?? false,
          ...(body.grandFinalReset === undefined ? {} : { grandFinalReset: body.grandFinalReset }),
          ...(body.seeding === undefined ? {} : { seeding: body.seeding }),
          ...(body.swiss === undefined ? {} : { swiss: swissOf(body.swiss) }),
          // TASK-248b: the create path dropped `rotating`, so every rotating division was refused.
          ...(body.rotating === undefined
            ? {}
            : { rotating: { rounds: body.rotating.rounds, courts: body.rotating.courts ?? null } }),
          ...(body.teamTie === undefined ? {} : { teamTie: teamTieOf(body.teamTie) }),
        },
        capacity: body.capacity,
        entryFeeMinor: body.entryFeeMinor ?? 0,
      }),
    );
  }

  @Patch(':tournamentId/divisions/:divisionId')
  @Requires('tournament.create')
  @ApiOperation({
    summary:
      'Edit a division: any field on a draft; after publish and before the draw, only its ' +
      'name and capacity (never below the places held).',
  })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament or division.' })
  @ApiConflictResponse({
    description: 'The draw is made, or a published division’s locked field (`division_locked`).',
  })
  @ApiUnprocessableEntityResponse({
    description: 'As for adding a division, or a capacity below the places held.',
  })
  async updateDivision(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
    @Body() body: UpdateTournamentDivisionDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.updateDivision(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
        divisionPatchOf(body),
      ),
    );
  }

  @Delete(':tournamentId/divisions/:divisionId')
  @Requires('tournament.create')
  @ApiOperation({
    summary:
      'Remove a division: deleted from a draft; cancelled before the draw when no entry holds a place.',
  })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament or division.' })
  @ApiConflictResponse({
    description: 'Entries hold places (`division_has_entries`), or the draw is made.',
  })
  async removeDivision(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentDivisionParamDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.removeDivision(
        actorOf(principal, request),
        params.tournamentId,
        params.divisionId,
      ),
    );
  }

  @Post(':tournamentId/publish')
  @Requires('tournaments.per_month')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Publish: freeze the ruleset onto the tournament and record its completion grant.',
  })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'Not a draft.' })
  @ApiUnprocessableEntityResponse({ description: 'No divisions, a plan limit, or no ruleset.' })
  async publish(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.publish(actorOf(principal, request), params.tournamentId),
    );
  }

  @Post(':tournamentId/registration/open')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Open registration (or reopen it before the draw).' })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'The tournament cannot open registration now.' })
  @ApiForbiddenResponse({
    description: 'Refused by `can(tournament.create)` with no completion grant to cover it.',
  })
  async openRegistration(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.openRegistration(actorOf(principal, request), params.tournamentId),
    );
  }

  @Post(':tournamentId/registration/close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close registration.' })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'Registration is not open.' })
  @ApiForbiddenResponse({
    description: 'Refused by `can(tournament.create)` with no completion grant to cover it.',
  })
  async closeRegistration(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.closeRegistration(actorOf(principal, request), params.tournamentId),
    );
  }

  @Post(':tournamentId/draw')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Lock the draw: every division’s confirmed entries into stages and matches.',
  })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'Registration is not closed.' })
  @ApiUnprocessableEntityResponse({
    description: 'A division has fewer than two confirmed entries.',
  })
  @ApiForbiddenResponse({
    description: 'Refused by `can(tournament.create)` with no completion grant to cover it.',
  })
  async lockDraw(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.lockDraw(actorOf(principal, request), params.tournamentId),
    );
  }

  @Post(':tournamentId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel the tournament (any state before completed).' })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'Already completed or cancelled.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentParamDto,
    @Body() body: TournamentCancelDto,
  ): Promise<TournamentView> {
    return translateTournamentError(async () =>
      this.organizer.cancel({ userId: principal.id }, params.tournamentId, body.reason ?? null),
    );
  }

  @Put(':tournamentId/entries/:entryId/seed')
  @ApiOperation({ summary: 'Set or clear an entry’s manual seed before the draw.' })
  @ApiOkResponse({ description: '`TournamentEntryView`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or no such entry.' })
  @ApiConflictResponse({ description: 'The draw is already made.' })
  @ApiForbiddenResponse({
    description: 'Refused by `can(tournament.create)` with no completion grant to cover it.',
  })
  async setSeed(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentEntryParamDto,
    @Body() body: TournamentSeedDto,
  ): Promise<TournamentEntryView> {
    return translateTournamentError(async () =>
      this.organizer.setSeed(
        actorOf(principal, request),
        params.tournamentId,
        params.entryId,
        body.seed,
      ),
    );
  }

  @Post(':tournamentId/staff')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add (or re-role) a director, scorer or check-in staff member.' })
  @ApiOkResponse({ description: '`TournamentStaffView[]`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament.' })
  @ApiConflictResponse({ description: 'The tournament is over.' })
  @ApiForbiddenResponse({
    description: 'Refused by `can(tournament.create)` with no completion grant to cover it.',
  })
  async addStaff(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentParamDto,
    @Body() body: TournamentStaffDto,
  ): Promise<TournamentStaffView[]> {
    return translateTournamentError(async () =>
      this.organizer.addStaff(
        actorOf(principal, request),
        params.tournamentId,
        body.userId,
        body.role,
      ),
    );
  }

  @Delete(':tournamentId/staff/:userId')
  @ApiOperation({ summary: 'Remove a staff member.' })
  @ApiOkResponse({ description: '`TournamentStaffView[]`.' })
  @ApiNotFoundResponse({ description: 'Not your tournament, or not staff.' })
  @ApiForbiddenResponse({
    description: 'Refused by `can(tournament.create)` with no completion grant to cover it.',
  })
  async removeStaff(
    @CurrentUser() principal: Principal,
    @Req() request: TournamentRequest,
    @Param() params: TournamentStaffParamDto,
  ): Promise<TournamentStaffView[]> {
    return translateTournamentError(async () =>
      this.organizer.removeStaff(actorOf(principal, request), params.tournamentId, params.userId),
    );
  }
}
