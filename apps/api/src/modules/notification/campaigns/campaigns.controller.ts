/**
 * §40 Notifications ▸ Campaigns — platform email and push campaigns (P90d ·
 * TASK-090d; `CMS-1` §35 row 6; PRD §12 q731).
 *
 * Every route carries `@AdminOnly()` **and** names its permission: the reads
 * ask `permission.notification.read` (the Notifications section's own, so the
 * Read-only Auditor sees them), the send asks `permission.campaign.send`, which
 * no role holds explicitly (the Super Admin derives it; PRD §12 q741). The send
 * is `@RequiresIdempotencyKey()`: a mass message is the one POST whose retry
 * must never be a second campaign.
 *
 * `rules` and `audience` are declared before `:id`, so neither is read as an id
 * (P54; `route-shadowing.e2e.test.ts`).
 */

import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type {
  MarketingAudiencePreview,
  MarketingCampaign,
  MarketingCampaignList,
  MarketingCampaignRules,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { translateCampaignError } from './campaign-errors.js';
import {
  CampaignAudienceQueryDto,
  CampaignIdParamDto,
  CampaignListQueryDto,
  MarketingAudiencePreviewResponse,
  MarketingCampaignListResponse,
  MarketingCampaignResponse,
  MarketingCampaignRulesResponse,
  SendCampaignDto,
} from './campaign.dto.js';
import { MarketingCampaignService } from './campaign.service.js';

const DEFAULT_LIMIT = 50;

@ApiTags('admin-campaigns')
@ApiBearerAuth()
@Controller({ path: 'admin/campaigns', version: '1' })
@AdminOnly()
export class AdminCampaignsController {
  constructor(private readonly campaigns: MarketingCampaignService) {}

  @Get('rules')
  @RequiresPermission('permission.notification.read')
  @ApiOperation({ summary: 'What a campaign composer is bounded by, and whether sending is on.' })
  @ApiOkResponse({ type: MarketingCampaignRulesResponse })
  async rules(@CurrentUser() principal: Principal): Promise<MarketingCampaignRules> {
    return this.campaigns.rules(principal.id);
  }

  @Get('audience')
  @RequiresPermission('permission.notification.read')
  @ApiOperation({
    summary:
      'How many accounts in a country or a city opted in to marketing — a count, never a list.',
  })
  @ApiOkResponse({ type: MarketingAudiencePreviewResponse })
  @ApiUnprocessableEntityResponse({ description: '`invalid`: no such country or city.' })
  async audience(@Query() query: CampaignAudienceQueryDto): Promise<MarketingAudiencePreview> {
    // A plain object with only the fields that were sent: `class-transformer`
    // gives a DTO an own `undefined` for every optional field, which a
    // `.strict()` zod parse refuses (P88a).
    const audience =
      query.kind === 'country'
        ? { kind: 'country', country: query.country }
        : { kind: 'city', locationId: query.locationId };
    return translateCampaignError(async () => this.campaigns.preview(audience));
  }

  @Get()
  @RequiresPermission('permission.notification.read')
  @ApiOperation({ summary: 'Every campaign, newest first, with its counts.' })
  @ApiOkResponse({ type: MarketingCampaignListResponse })
  async list(@Query() query: CampaignListQueryDto): Promise<MarketingCampaignList> {
    return this.campaigns.list(query.limit ?? DEFAULT_LIMIT, query.offset ?? 0);
  }

  @Get(':id')
  @RequiresPermission('permission.notification.read')
  @ApiOperation({ summary: 'One campaign and its counts.' })
  @ApiOkResponse({ type: MarketingCampaignResponse })
  async detail(@Param() params: CampaignIdParamDto): Promise<MarketingCampaign> {
    return translateCampaignError(async () => this.campaigns.detail(params.id));
  }

  @Post()
  @RequiresPermission('permission.campaign.send')
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Send a campaign to every consenting account in a country or a city.',
    description:
      'Only accounts that opted in to marketing are reached, in every region. Email reaches an ' +
      'account only at a verified address. Refused while `marketing_campaigns` is off for the ' +
      'place (403 `flag`), when nobody there has opted in (422 `empty_audience`) and when the ' +
      'place has had `marketing.campaign_limit` campaigns in its window (429 `throttled`).',
  })
  @ApiCreatedResponse({ type: MarketingCampaignResponse })
  @ApiForbiddenResponse({ description: '`flag`: campaigns are switched off for this place.' })
  @ApiUnprocessableEntityResponse({
    description: '`invalid` with `details.fieldErrors`, or `empty_audience`.',
  })
  @ApiTooManyRequestsResponse({ description: '`throttled`, with `resetsAt`.' })
  async send(
    @CurrentUser() principal: Principal,
    @Body() body: SendCampaignDto,
  ): Promise<MarketingCampaign> {
    const input = {
      title: body.title,
      body: body.body,
      channels: body.channels,
      audience: body.audience,
    };
    return translateCampaignError(async () => this.campaigns.send(principal.id, input));
  }
}
