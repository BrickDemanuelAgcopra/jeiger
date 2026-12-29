/**
 * Analytics over HTTP for everybody but §40 (P89 · `ANA-1`, `HOME-6`).
 *
 * | route | gate |
 * |---|---|
 * | `POST /analytics/events` | `@Public()` — a beacon from a signed-out visitor counts too; no `@Requires()`, waived `beacon` in the sweep: there is no principal to resolve a capability for and nothing to sell |
 * | `GET /businesses/:businessId/analytics` | `permission.business.analytics` at the business |
 * | `GET /businesses/:businessId/analytics/export` | the same, **and** `@Requires('analytics.pro')` |
 * | `GET /groups/:groupId/analytics` | `permission.group.analytics` at the group |
 * | `GET /groups/:groupId/analytics/export` | the same, **and** `@Requires('analytics.pro')` |
 * | `GET /networks/:networkId/analytics` | `permission.group.analytics` **at the network** (P100c) |
 * | `GET /networks/:networkId/analytics/export` | the same, **and** `@Requires('analytics.pro')` |
 * | `GET /organizations/:organizationId/analytics` | `permission.business.analytics` **at the organization** (P101b) |
 * | `GET /organizations/:organizationId/analytics/export` | the same, **and** `@Requires('analytics.pro')` |
 *
 * **What `analytics.pro` sells.** Feature map §29's matrix lists "analytics" and
 * nothing says what the unpaid tier is. The dashboard a business or organizer
 * sees about itself is ungated (reading your own page views is not a premium
 * feature on any platform §34 is modelled on); the export — §34's organizer
 * "exports", §39's "analytics & data tools" upsell — is the key's. Like every
 * key it ships with no plan cell, so it refuses at `plan` until an
 * administrator prices it (PRD §12 q714).
 *
 * **A Pro Network's dashboard** (P100c · `NET-1`) asks the group's analytics
 * verb at the network's own scope: the Network Admin role carries it there, and
 * a member group's organizers hold it at their group only, so they read their
 * group and not the network (a grant reaches down from a network, never up —
 * ADR-135).
 */

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import {
  AnalyticsBatchSchema,
  type AnalyticsDashboardResponse,
  type AnalyticsIngestResponse,
  type OrganizationLocationResults,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { platformOf } from '../identity/request-context.js';
import {
  AnalyticsBatchDto,
  AnalyticsRangeQueryDto,
  BusinessAnalyticsParamDto,
  GroupAnalyticsParamDto,
  NetworkAnalyticsParamDto,
  OrganizationAnalyticsParamDto,
} from './analytics.dto.js';
import { translateAnalyticsError } from './analytics.errors.js';
import { AnalyticsIngestService } from './ingest/analytics-ingest.service.js';
import { AnalyticsReadService } from './read/analytics-read.service.js';
import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { WithOrganizationContext } from '../business/organizations/organization-context.guard.js';
import { WithGroupContext, WithNetworkContext } from '../group/organizer-context.guard.js';

interface IngestRequest {
  geo?: { country?: string };
  headers?: Record<string, string | string[] | undefined>;
}

const firstHeader = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? undefined : value;

@ApiTags('analytics')
@Controller({ path: 'analytics', version: '1' })
export class AnalyticsIngestController {
  constructor(private readonly ingest: AnalyticsIngestService) {}

  @Post('events')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Report page views and clicks on a business or product (ANA-1).',
    description:
      'Up to 25 events. No timestamp, region or account is accepted: the server stamps the time ' +
      'it received the batch and the country the edge resolved, and records nobody.',
  })
  @ApiAcceptedResponse({ description: '`{ accepted }`.' })
  async events(
    @Req() request: IngestRequest,
    @Body() body: AnalyticsBatchDto,
  ): Promise<AnalyticsIngestResponse> {
    // A plain object built from the fields that were sent: class-transformer
    // gives every optional field an own `undefined`, which `.strict()` refuses (P88a).
    const batch = AnalyticsBatchSchema.parse({
      events: body.events.map((event) => ({
        type: event.type,
        entityId: event.entityId,
        ...(event.source === undefined ? {} : { source: event.source }),
      })),
    });
    return this.ingest.ingest(batch, {
      country: request.geo?.country,
      platform: platformOf(firstHeader(request.headers?.['x-jeiger-platform'])),
    });
  }
}

async function csvFile(name: string, csv: Promise<string>): Promise<StreamableFile> {
  const bytes = Buffer.from(await csv, 'utf8');
  return new StreamableFile(bytes, {
    type: 'text/csv; charset=utf-8',
    disposition: `attachment; filename="${name}"`,
    length: bytes.length,
  });
}

@ApiTags('analytics')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/analytics', version: '1' })
export class BusinessAnalyticsController {
  constructor(private readonly read: AnalyticsReadService) {}

  @Get()
  @RequiresPermission('permission.business.analytics', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'This business’s analytics (§34 Business dashboard, HOME-6).',
    description:
      'UTC days; `null` is "not measured yet", never zero. Defaults to the 30 days ending yesterday.',
  })
  @ApiOkResponse({ description: '`AnalyticsDashboardResponse`.' })
  async dashboard(
    @Param() params: BusinessAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<AnalyticsDashboardResponse> {
    return translateAnalyticsError(async () =>
      this.read.dashboard('business', params.businessId, rangeOf(query)),
    );
  }

  @Get('export')
  @RequiresPermission('permission.business.analytics', { scopeParam: 'businessId' })
  @Requires('analytics.pro')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The same figures as a CSV (§39 "analytics & data tools").' })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  async export(
    @Param() params: BusinessAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<StreamableFile> {
    return translateAnalyticsError(async () =>
      csvFile(
        `business-analytics-${params.businessId}.csv`,
        this.read.csv('business', params.businessId, rangeOf(query)),
      ),
    );
  }
}

@ApiTags('analytics')
@ApiBearerAuth()
@WithGroupContext()
@Controller({ path: 'groups/:groupId/analytics', version: '1' })
export class GroupAnalyticsController {
  constructor(private readonly read: AnalyticsReadService) {}

  @Get()
  @RequiresPermission('permission.group.analytics', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'This group’s analytics over time (§34 Organizer dashboard).',
    description: 'UTC days; `null` is "not measured yet", never zero.',
  })
  @ApiOkResponse({ description: '`AnalyticsDashboardResponse`.' })
  async dashboard(
    @Param() params: GroupAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<AnalyticsDashboardResponse> {
    return translateAnalyticsError(async () =>
      this.read.dashboard('organizer', params.groupId, rangeOf(query)),
    );
  }

  @Get('export')
  @RequiresPermission('permission.group.analytics', { scopeParam: 'groupId' })
  @Requires('analytics.pro')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The same figures as a CSV (§34 organizer "exports").' })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  async export(
    @Param() params: GroupAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<StreamableFile> {
    return translateAnalyticsError(async () =>
      csvFile(
        `group-analytics-${params.groupId}.csv`,
        this.read.csv('organizer', params.groupId, rangeOf(query)),
      ),
    );
  }
}

@ApiTags('analytics')
@ApiBearerAuth()
@WithNetworkContext()
@Controller({ path: 'networks/:networkId/analytics', version: '1' })
export class NetworkAnalyticsController {
  constructor(private readonly read: AnalyticsReadService) {}

  @Get()
  @RequiresPermission('permission.group.analytics', { scopeParam: 'networkId' })
  @ApiOperation({
    summary: 'This Pro Network’s analytics over time (§27 "member analytics", NET-1).',
    description:
      'Members are people, each counted once however many of the network’s groups they are ' +
      'in; events and RSVPs are those of the network’s groups, each event once. UTC days; ' +
      '`null` is "not measured yet", never zero.',
  })
  @ApiOkResponse({ description: '`AnalyticsDashboardResponse`.' })
  async dashboard(
    @Param() params: NetworkAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<AnalyticsDashboardResponse> {
    return translateAnalyticsError(async () =>
      this.read.dashboard('network', params.networkId, rangeOf(query)),
    );
  }

  @Get('export')
  @RequiresPermission('permission.group.analytics', { scopeParam: 'networkId' })
  @Requires('analytics.pro')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The same figures as a CSV (§27 "member analytics/exports").' })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  async export(
    @Param() params: NetworkAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<StreamableFile> {
    return translateAnalyticsError(async () =>
      csvFile(
        `network-analytics-${params.networkId}.csv`,
        this.read.csv('network', params.networkId, rangeOf(query)),
      ),
    );
  }
}

/**
 * §27 row 1's "multi-location analytics" (P101b · `ADS-3`; ADR-142 §3): the
 * business dashboard for an enterprise organization. A grant at a location
 * group does not open it — the figures are every location's.
 */
@ApiTags('analytics')
@ApiBearerAuth()
@WithOrganizationContext()
@Controller({ path: 'organizations/:organizationId/analytics', version: '1' })
export class OrganizationAnalyticsController {
  constructor(private readonly read: AnalyticsReadService) {}

  @Get()
  @RequiresPermission('permission.business.analytics', { scopeParam: 'organizationId' })
  @ApiOperation({
    summary: 'This organization’s analytics over time, every location summed (§27 row 1).',
    description:
      'Each day counts the listings that were its locations that day, so a location that ' +
      'left still counts for the days it was one. UTC days; `null` is "not measured yet".',
  })
  @ApiOkResponse({ description: '`AnalyticsDashboardResponse`.' })
  async dashboard(
    @Param() params: OrganizationAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<AnalyticsDashboardResponse> {
    return translateAnalyticsError(async () =>
      this.read.dashboard('organization', params.organizationId, rangeOf(query)),
    );
  }

  /** TASK-337. The dashboard's figures, taken apart; the same permission as the dashboard. */
  @Get('locations')
  @RequiresPermission('permission.business.analytics', { scopeParam: 'organizationId' })
  @ApiOperation({
    summary: 'This organization’s totals by location, with its location groups.',
    description:
      'Each summed metric’s total over the range, what each location contributed on the days it was ' +
      'a location, and `unattributed` — so `total = Σ byLocation + unattributed` on every row.',
  })
  @ApiOkResponse({ description: '`OrganizationLocationResults`.' })
  async byLocation(
    @Param() params: OrganizationAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<OrganizationLocationResults> {
    return translateAnalyticsError(async () =>
      this.read.byLocation(params.organizationId, rangeOf(query)),
    );
  }

  @Get('export')
  @RequiresPermission('permission.business.analytics', { scopeParam: 'organizationId' })
  @Requires('analytics.pro')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The same figures as a CSV.' })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  async export(
    @Param() params: OrganizationAnalyticsParamDto,
    @Query() query: AnalyticsRangeQueryDto,
  ): Promise<StreamableFile> {
    return translateAnalyticsError(async () =>
      csvFile(
        `organization-analytics-${params.organizationId}.csv`,
        this.read.csv('organization', params.organizationId, rangeOf(query)),
      ),
    );
  }
}

export function rangeOf(query: AnalyticsRangeQueryDto): { from?: string; to?: string } {
  return {
    ...(query.from === undefined ? {} : { from: query.from }),
    ...(query.to === undefined ? {} : { to: query.to }),
  };
}
