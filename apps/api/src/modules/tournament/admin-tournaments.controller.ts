/**
 * `/api/v1/admin/tournament-rulesets` and `/api/v1/admin/tournaments` — §40's
 * Events ▸ Tournament Rulesets and ▸ Tournaments (`TRN-1`, `TRN-2`; TASK-244b,
 * PDD §8.14 "Admin", PRD §12 q1353).
 *
 * Rulesets: list and read (`permission.community.read`), create a draft, edit a
 * draft, publish (immutable after), retire, and make the next version from any
 * version (`permission.tournament.rulesets`), each audited. Tournaments: read
 * only — an administrator does not run somebody else's tournament.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { TournamentRulesetView, TournamentView } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  AdminTournamentListQueryDto,
  CreateTournamentRulesetDto,
  TournamentParamDto,
  TournamentRulesetListQueryDto,
  TournamentRulesetParamDto,
  UpdateTournamentRulesetDto,
} from './dto/tournament.dto.js';
import { translateTournamentError } from './tournament.errors.js';
import { TournamentReadService } from './tournament-read.service.js';
import { TournamentRulesetService } from './tournament-ruleset.service.js';

const READ = 'permission.community.read';
const RULESETS = 'permission.tournament.rulesets';
const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/tournament-rulesets', version: '1' })
export class AdminTournamentRulesetsController {
  constructor(private readonly rulesets: TournamentRulesetService) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every ruleset version, by sport and status.' })
  @ApiOkResponse({ description: '`TournamentRulesetView[]`.' })
  async list(@Query() query: TournamentRulesetListQueryDto): Promise<TournamentRulesetView[]> {
    return this.rulesets.list({
      ...(query.sport === undefined ? {} : { sport: query.sport }),
      ...(query.status === undefined ? {} : { status: query.status }),
    });
  }

  @Get(':rulesetId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One ruleset version.' })
  @ApiOkResponse({ description: '`TournamentRulesetView`.' })
  @ApiNotFoundResponse({ description: 'No such ruleset.' })
  async get(@Param() params: TournamentRulesetParamDto): Promise<TournamentRulesetView> {
    return translateTournamentError(async () => this.rulesets.get(params.rulesetId));
  }

  @Post()
  @RequiresPermission(RULESETS)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a draft ruleset (the next version of its key).' })
  @ApiCreatedResponse({ description: '`TournamentRulesetView`.' })
  @ApiUnprocessableEntityResponse({ description: 'Settings the sport’s schema refuses.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateTournamentRulesetDto,
  ): Promise<TournamentRulesetView> {
    return translateTournamentError(async () =>
      this.rulesets.create(
        { sport: body.sport, key: body.key, name: body.name, settings: body.settings },
        principal.id,
      ),
    );
  }

  @Patch(':rulesetId')
  @RequiresPermission(RULESETS)
  @ApiOperation({ summary: 'Edit a draft ruleset.' })
  @ApiOkResponse({ description: '`TournamentRulesetView`.' })
  @ApiNotFoundResponse({ description: 'No such ruleset.' })
  @ApiConflictResponse({ description: 'Published or retired: immutable.' })
  @ApiUnprocessableEntityResponse({ description: 'Settings the sport’s schema refuses.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentRulesetParamDto,
    @Body() body: UpdateTournamentRulesetDto,
  ): Promise<TournamentRulesetView> {
    return translateTournamentError(async () =>
      this.rulesets.update(
        params.rulesetId,
        {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.settings === undefined ? {} : { settings: body.settings }),
        },
        principal.id,
      ),
    );
  }

  @Post(':rulesetId/publish')
  @RequiresPermission(RULESETS)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish a draft; it is immutable from now on.' })
  @ApiOkResponse({ description: '`TournamentRulesetView`.' })
  @ApiNotFoundResponse({ description: 'No such ruleset.' })
  @ApiConflictResponse({ description: 'Not a draft.' })
  async publish(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentRulesetParamDto,
  ): Promise<TournamentRulesetView> {
    return translateTournamentError(async () =>
      this.rulesets.publish(params.rulesetId, principal.id),
    );
  }

  @Post(':rulesetId/retire')
  @RequiresPermission(RULESETS)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retire a published version: no new tournament may take it.' })
  @ApiOkResponse({ description: '`TournamentRulesetView`.' })
  @ApiNotFoundResponse({ description: 'No such ruleset.' })
  @ApiConflictResponse({ description: 'Not published.' })
  async retire(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentRulesetParamDto,
  ): Promise<TournamentRulesetView> {
    return translateTournamentError(async () =>
      this.rulesets.retire(params.rulesetId, principal.id),
    );
  }

  @Post(':rulesetId/versions')
  @RequiresPermission(RULESETS)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'A new draft version of this ruleset’s key, copied from this one.' })
  @ApiCreatedResponse({ description: '`TournamentRulesetView`.' })
  @ApiNotFoundResponse({ description: 'No such ruleset.' })
  async newVersion(
    @CurrentUser() principal: Principal,
    @Param() params: TournamentRulesetParamDto,
  ): Promise<TournamentRulesetView> {
    return translateTournamentError(async () =>
      this.rulesets.newVersion(params.rulesetId, principal.id),
    );
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/tournaments', version: '1' })
export class AdminTournamentsController {
  constructor(private readonly reads: TournamentReadService) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every tournament, newest first, by status.' })
  @ApiOkResponse({ description: '`{ items: TournamentView[], total }`.' })
  async list(
    @Query() query: AdminTournamentListQueryDto,
  ): Promise<{ readonly items: TournamentView[]; readonly total: number }> {
    return this.reads.adminList({
      ...(query.status === undefined ? {} : { status: query.status }),
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
  }

  @Get(':tournamentId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One tournament, any status.' })
  @ApiOkResponse({ description: '`TournamentView`.' })
  @ApiNotFoundResponse({ description: 'No such tournament.' })
  async get(@Param() params: TournamentParamDto): Promise<TournamentView> {
    return translateTournamentError(async () => this.reads.adminGet(params.tournamentId));
  }
}
