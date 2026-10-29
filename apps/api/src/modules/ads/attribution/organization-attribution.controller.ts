/**
 * An organization's offline attribution (P101d · `ADS-3`; feature map §26 row
 * 4 "Conversion API, Store Visits, call tracking"; ADR-144).
 *
 * | Route | Gate (at the organization) |
 * |---|---|
 * | `GET …/ads/conversion-keys` | `permission.marketing.manage` |
 * | `POST …/ads/conversion-keys` | `permission.marketing.manage` + `@Requires('enterprise.ads')` |
 * | `POST …/ads/conversion-keys/:keyId/revoke` | `permission.marketing.manage` — never gated |
 * | `GET …/ads/campaigns/:campaignId/tracking-numbers` | `permission.marketing.manage` |
 * | `POST …/ads/campaigns/:campaignId/tracking-numbers` | `permission.marketing.manage` + `@Requires('enterprise.ads')` |
 * | `POST …/ads/tracking-numbers/:numberId/release` | `permission.marketing.manage` — never gated |
 * | `GET …/ads/campaigns/:campaignId/attribution` | `permission.marketing.manage` |
 *
 * Marketing's verb, like the campaigns it measures (P101c). A key and a number
 * begin something, so they ask the plan; revoking and releasing stop
 * something, so they never do. `ads_offline_attribution` is asked in the
 * services.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdTrackingNumberCreateSchema,
  type AdAttributionReport,
  type AdConversionKey,
  type AdConversionKeyCreated,
  type AdTrackingNumber,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { AdReportQueryDto } from '../ads.dto.js';
import { answer } from '../ads.errors.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import {
  OrganizationAdsParamDto,
  OrganizationCampaignParamsDto,
} from '../enterprise/enterprise-ads.dto.js';
import { EnterpriseCampaignService } from '../enterprise/enterprise-campaign.service.js';
import {
  OrganizationConversionKeyParamsDto,
  OrganizationTrackingNumberParamsDto,
  TrackingNumberCreateDto,
} from './attribution.dto.js';
import { AttributionStore } from './attribution.store.js';
import { toAttributionReport, toConversionKey, toTrackingNumber } from './attribution.views.js';
import { CallTrackingService } from './call-tracking.service.js';
import { ConversionKeysService } from './conversion-keys.service.js';
import { WithOrganizationContext } from '../../business/organizations/organization-context.guard.js';

const MARKETING = 'permission.marketing.manage';
const AT_ORGANIZATION = { scopeParam: 'organizationId' } as const;

@ApiTags('organizations')
@ApiBearerAuth()
@WithOrganizationContext()
@Controller({ path: 'organizations/:organizationId/ads', version: '1' })
export class OrganizationAttributionController {
  constructor(
    private readonly keys: ConversionKeysService,
    private readonly calls: CallTrackingService,
    private readonly campaigns: EnterpriseCampaignService,
    private readonly store: AttributionStore,
  ) {}

  /* --------------------------------------------------------- conversion keys */

  @Get('conversion-keys')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'The organization’s Conversion API keys, newest first, never a secret.',
  })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listKeys(@Param() params: OrganizationAdsParamDto): Promise<{ items: AdConversionKey[] }> {
    const rows = await this.keys.list(params.organizationId);
    return { items: rows.map(toConversionKey) };
  }

  @Post('conversion-keys')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Create a Conversion API key. The secret is in this answer and never again.',
    description:
      'Sign each report with it: `x-jeiger-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>` ' +
      'and the key’s id in `x-jeiger-conversion-key`. Refused `too_many_keys` (409) past ' +
      '`ads.offline_attribution.maxConversionKeys` active keys.',
  })
  @ApiCreatedResponse({ description: '`{ key, secret }`.' })
  async createKey(@Param() params: OrganizationAdsParamDto): Promise<AdConversionKeyCreated> {
    return answer(async () => {
      const { key, secret } = await this.keys.create(params.organizationId);
      return { key: toConversionKey(key), secret };
    });
  }

  @Post('conversion-keys/:keyId/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Revoke a key: a report signed with it is refused from now on.' })
  @ApiNoContentResponse({ description: 'Revoked (or already revoked).' })
  async revokeKey(@Param() params: OrganizationConversionKeyParamsDto): Promise<void> {
    await answer(() => this.keys.revoke(params.organizationId, params.keyId));
  }

  /* -------------------------------------------------------- tracking numbers */

  @Get('campaigns/:campaignId/tracking-numbers')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The campaign’s tracking numbers, live and released.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listNumbers(
    @Param() params: OrganizationCampaignParamsDto,
  ): Promise<{ items: AdTrackingNumber[] }> {
    return answer(async () => {
      const campaign = await this.campaigns.get(params.organizationId, params.campaignId);
      const rows = await this.calls.listForCampaign(campaign);
      return { items: rows.map(toTrackingNumber) };
    });
  }

  @Post('campaigns/:campaignId/tracking-numbers')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Buy a tracking number for the campaign at one of its locations.',
    description:
      'Units drawn at that location show it; a call to it rings the listing’s own phone and is ' +
      'counted against this campaign. Refused `location_not_covered` (403), `no_location_phone` ' +
      'and `tracking_number_exists` (409), `unconfigured` (503) without a telephony provider.',
  })
  @ApiCreatedResponse({ description: 'The number.' })
  async createNumber(
    @Param() params: OrganizationCampaignParamsDto,
    @Body() body: TrackingNumberCreateDto,
  ): Promise<AdTrackingNumber> {
    const write = parseOrRefuse(AdTrackingNumberCreateSchema, { businessId: body.businessId });
    return answer(async () => {
      const campaign = await this.campaigns.get(params.organizationId, params.campaignId);
      return toTrackingNumber(await this.calls.provision(campaign, write.businessId));
    });
  }

  @Post('tracking-numbers/:numberId/release')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Give a tracking number back. Calls to it stop being answered.' })
  @ApiOkResponse({ description: 'The number, released.' })
  async releaseNumber(
    @Param() params: OrganizationTrackingNumberParamsDto,
  ): Promise<AdTrackingNumber> {
    return answer(async () =>
      toTrackingNumber(await this.calls.release(params.organizationId, params.numberId)),
    );
  }

  /* ------------------------------------------------------------------ report */

  @Get('campaigns/:campaignId/attribution')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'Conversions reported, store visits and tracked calls by the campaign’s own day.',
  })
  @ApiOkResponse({ description: '`AdAttributionReportSchema`.' })
  async attribution(
    @Param() params: OrganizationCampaignParamsDto,
    @Query() query: AdReportQueryDto,
  ): Promise<AdAttributionReport> {
    return answer(async () => {
      const campaign = await this.campaigns.get(params.organizationId, params.campaignId);
      const days = await this.store.figuresBetween(campaign.id, query.from, query.to);
      return toAttributionReport(campaign.id, query.from, query.to, days);
    });
  }
}
