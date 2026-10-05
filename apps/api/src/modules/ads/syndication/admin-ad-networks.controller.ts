/**
 * Third-party ad networks and syndication reporting for the Super Admin
 * (P106e · `MON-3`; feature map §39 "Syndicated / off-platform advertising":
 * "third-party network integrations, revenue-share with networks,
 * syndication reporting"; §40 Advertising; ADR-166 §1, §3).
 *
 * The ads console's split: reads ask `permission.ad.read`, writes
 * `permission.ad.manage` and are audited inside their own transaction. The
 * revenue share is not here — it is the network's `ad_syndication_share` row
 * at `/admin/fee-schedule`, keyed on the network's id.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdNetworkPatchSchema,
  AdNetworkWriteSchema,
  type AdNetwork,
  type AdNetworkList,
  type AdSyndicationReport,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../ads.errors.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import {
  AdNetworkPatchDto,
  AdNetworkWriteDto,
  SyndicationReportQueryDto,
} from './syndication.dto.js';
import { SyndicationService } from './syndication.service.js';

const READ = 'permission.ad.read';
const MANAGE = 'permission.ad.manage';
/** The longest report window, so one read cannot scan years of rows. */
const REPORT_MAX_DAYS = 366;

@ApiTags('admin-ads')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ads', version: '1' })
export class AdminAdNetworksController {
  constructor(private readonly syndication: SyndicationService) {}

  @Get('networks')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Ad networks, and the adapters installed in this deployment.' })
  @ApiOkResponse({ description: '`AdNetworkListSchema`.' })
  networks(): Promise<AdNetworkList> {
    return this.syndication.listNetworks();
  }

  @Post('networks')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Add an ad network as a draft.',
    description: 'It runs nothing until it is activated, which needs its adapter installed.',
  })
  @ApiOkResponse({ description: 'The network.' })
  async create(
    @Body() body: AdNetworkWriteDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdNetwork> {
    const write = parseOrRefuse(AdNetworkWriteSchema, plain(body));
    return answer(() => this.syndication.createNetwork(write, principal.id));
  }

  @Put('networks/:networkId')
  @RequiresPermission(MANAGE)
  @ApiOperation({ summary: 'Rename a network, or change a draft’s adapter.' })
  @ApiOkResponse({ description: 'The network.' })
  async update(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @Body() body: AdNetworkPatchDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdNetwork> {
    const patch = parseOrRefuse(AdNetworkPatchSchema, plain(body));
    return answer(() => this.syndication.updateNetwork(networkId, patch, principal.id));
  }

  @Post('networks/:networkId/activate')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Start carrying opted-in campaigns to a network.',
    description: 'Refused (`no_adapter`) when its adapter is not installed.',
  })
  @ApiOkResponse({ description: 'The network, `active`.' })
  async activate(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @CurrentUser() principal: Principal,
  ): Promise<AdNetwork> {
    return answer(() => this.syndication.activateNetwork(networkId, principal.id));
  }

  @Post('networks/:networkId/retire')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Stop using a network, for good.',
    description: 'Every campaign at it is withdrawn by the next sweep.',
  })
  @ApiOkResponse({ description: 'The network, `retired`.' })
  async retire(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @CurrentUser() principal: Principal,
  ): Promise<AdNetwork> {
    return answer(() => this.syndication.retireNetwork(networkId, principal.id));
  }

  @Get('syndication/report')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Syndicated delivery, gross, network share and net by network and day.',
    description: 'At most 366 days. A campaign-day with no `ad_syndication_share` row is unpriced.',
  })
  @ApiOkResponse({ description: '`AdSyndicationReportSchema`.' })
  async report(@Query() query: SyndicationReportQueryDto): Promise<AdSyndicationReport> {
    assertWindow(query.from, query.to, REPORT_MAX_DAYS);
    return this.syndication.report(query.from, query.to, query.networkId ?? null);
  }
}

/**
 * A DTO's own `undefined` properties dropped, so a `.strict()` schema sees only
 * what was sent (class-transformer adds one per optional field — P88a).
 */
export function plain<T extends object>(body: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** `from` ≤ `to`, at most `maxDays` apart. */
export function assertWindow(from: string, to: string, maxDays: number): void {
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (!Number.isFinite(days) || days < 1 || days > maxDays) {
    throw new BadRequestException({
      message: `Choose a window of 1 to ${maxDays} days, ending on or after it starts.`,
    });
  }
}
