/**
 * A business opting a campaign in to partner networks (P106e · `MON-3`;
 * feature map §39 "Syndicated / off-platform advertising": businesses
 * "opt-in to network reach"; ADR-166 §2).
 *
 * `permission.marketing.manage` at the business, like every campaign route.
 * Opting in carries `@Requires('ads.campaigns')` — it buys reach — and asks
 * the `ads_syndication` switch in the service. Reading and withdrawing do
 * not: a lapsed plan or a switch turned off must still let a business stop.
 */

import { Controller, Delete, Get, Param, ParseUUIDPipe, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdNetworkReach } from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import type { AdsHttpRequest } from '../ads.controller.js';
import { answer } from '../ads.errors.js';
import { SyndicationService } from './syndication.service.js';
import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';

const MARKETING = 'permission.marketing.manage';
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-ads')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/ads', version: '1' })
export class BusinessNetworkReachController {
  constructor(private readonly syndication: SyndicationService) {}

  @Get('campaigns/:campaignId/network-reach')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Whether a campaign reaches partner networks, and what it delivered there.',
  })
  @ApiOkResponse({ description: '`AdNetworkReachSchema`.' })
  async reach(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Req() request: AdsHttpRequest,
  ): Promise<AdNetworkReach> {
    return answer(() =>
      this.syndication.reachOf(businessId, campaignId, buildFlagContext(request)),
    );
  }

  @Put('campaigns/:campaignId/network-reach')
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('ads.campaigns')
  @ApiOperation({
    summary: 'Opt a campaign in to partner networks.',
    description:
      'An auction campaign that can still run. While it is live it is carried to every active network.',
  })
  @ApiOkResponse({ description: '`AdNetworkReachSchema`.' })
  async optIn(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @CurrentUser() principal: Principal,
    @Req() request: AdsHttpRequest,
  ): Promise<AdNetworkReach> {
    return answer(() =>
      this.syndication.optIn(businessId, campaignId, principal.id, buildFlagContext(request)),
    );
  }

  @Delete('campaigns/:campaignId/network-reach')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Withdraw a campaign from partner networks.',
    description: 'The next sweep withdraws it from every network. Never gated.',
  })
  @ApiOkResponse({ description: '`AdNetworkReachSchema`.' })
  async withdraw(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @CurrentUser() principal: Principal,
    @Req() request: AdsHttpRequest,
  ): Promise<AdNetworkReach> {
    return answer(() =>
      this.syndication.withdraw(businessId, campaignId, principal.id, buildFlagContext(request)),
    );
  }
}
