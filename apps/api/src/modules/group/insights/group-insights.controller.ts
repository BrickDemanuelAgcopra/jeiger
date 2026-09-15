/**
 * Group statistics and organizer recognition over HTTP (`GRP-4`; feature map
 * §10 "Group statistics" — Organizer "View", Super Admin "Platform analytics";
 * "Super Organizer badge … Featured Organizer" — Consumer "See", Super Admin
 * "Scoring algorithm, thresholds, badge criteria, revocation"; P50 · TASK-050).
 *
 * | route | gate |
 * |---|---|
 * | `GET /groups/:groupId/statistics` | `permission.group.analytics` at the group |
 * | `GET /organizers/featured`, `GET /organizers/:userId/recognition` | `@Public()` — recognitions only, never a score (q295) |
 * | `GET /admin/organizers/reputation`, `GET /admin/organizers/:userId/reputation` | `@AdminOnly()` + `permission.analytics.view` |
 * | `POST /admin/organizers/:userId/reputation/suppress`, `…/restore` | `@AdminOnly()` + `permission.badge.manage` — Community Manager's, whose role §38 gives the recognitions console |
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminOrganizerReputationPageResponse,
  AdminOrganizerReputationResponse,
  FeaturedOrganizersResponse,
  GroupStatisticsResponse,
  OrganizerParamDto,
  OrganizerRecognitionResponse,
  ReputationPageQueryDto,
  SuppressOrganizerDto,
} from '../dto/group-discussion.dto.js';
import { GroupParamDto } from '../dto/group.dto.js';
import { GroupStatisticsService, StatisticsUnavailableError } from './group-statistics.service.js';
import {
  OrganizerReputationService,
  ReputationNotFoundError,
} from './organizer-reputation.service.js';

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ReputationNotFoundError) throw new NotFoundException(error.message);
    if (error instanceof StatisticsUnavailableError) {
      throw new ServiceUnavailableException(error.message);
    }
    throw error;
  }
}

@ApiTags('groups')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId/statistics', version: '1' })
export class GroupStatisticsController {
  constructor(private readonly statistics: GroupStatisticsService) {}

  @Get()
  @RequiresPermission('permission.group.analytics', { scopeParam: 'groupId' })
  @ApiOperation({
    summary:
      'The group’s statistics (§10), refreshed when older than `group.statistics_max_age_minutes`.',
  })
  @ApiOkResponse({ type: GroupStatisticsResponse })
  async read(@Param() params: GroupParamDto): Promise<GroupStatisticsResponse> {
    return translate(async () => this.statistics.statisticsFor(params.groupId));
  }
}

@ApiTags('groups')
@Controller({ path: 'organizers', version: '1' })
export class OrganizerRecognitionController {
  constructor(private readonly reputation: OrganizerReputationService) {}

  @Get('featured')
  @Public()
  @ApiOperation({ summary: 'Featured Organizers, best first.' })
  @ApiOkResponse({ type: FeaturedOrganizersResponse })
  async featured(): Promise<FeaturedOrganizersResponse> {
    return { items: await this.reputation.featuredOrganizers() };
  }

  @Get(':userId/recognition')
  @Public()
  @ApiOperation({
    summary: 'Whether an organizer is a Super Organizer or Featured. Never the score.',
  })
  @ApiOkResponse({ type: OrganizerRecognitionResponse })
  async recognition(@Param() params: OrganizerParamDto): Promise<OrganizerRecognitionResponse> {
    return this.reputation.recognitionOf(params.userId);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/organizers', version: '1' })
export class AdminOrganizerReputationController {
  constructor(private readonly reputation: OrganizerReputationService) {}

  @Get('reputation')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({ summary: 'Every scored organizer, highest score first, with the components.' })
  @ApiOkResponse({ type: AdminOrganizerReputationPageResponse })
  async list(
    @Query() query: ReputationPageQueryDto,
  ): Promise<AdminOrganizerReputationPageResponse> {
    return this.reputation.adminPage(query.limit ?? 25, query.offset ?? 0);
  }

  @Get(':userId/reputation')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({ summary: 'One organizer’s score, components and recognitions.' })
  @ApiOkResponse({ type: AdminOrganizerReputationResponse })
  async read(@Param() params: OrganizerParamDto): Promise<AdminOrganizerReputationResponse> {
    return translate(async () => this.reputation.adminView(params.userId));
  }

  @Post(':userId/reputation/suppress')
  @RequiresPermission('permission.badge.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke an organizer’s recognitions until restored (§10 "revocation").',
    description:
      'Takes the earned Super Organizer badge off; the nightly run awards nothing meanwhile.',
  })
  @ApiOkResponse({ type: AdminOrganizerReputationResponse })
  async suppress(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizerParamDto,
    @Body() body: SuppressOrganizerDto,
  ): Promise<AdminOrganizerReputationResponse> {
    return translate(async () =>
      this.reputation.suppress(principal.id, params.userId, body.reason),
    );
  }

  @Post(':userId/reputation/restore')
  @RequiresPermission('permission.badge.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift a revocation and rescore the organizer.' })
  @ApiOkResponse({ type: AdminOrganizerReputationResponse })
  async restore(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizerParamDto,
    @Body() body: SuppressOrganizerDto,
  ): Promise<AdminOrganizerReputationResponse> {
    return translate(async () => this.reputation.restore(principal.id, params.userId, body.reason));
  }
}
