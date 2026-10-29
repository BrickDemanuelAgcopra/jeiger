/**
 * An organization's audiences and creative variants (P101g · `ADS-3`; feature
 * map §26 row 4 "Audiences, retargeting, co-branded, dynamic content ads";
 * ADR-145).
 *
 * | Route | Gate (at the organization) |
 * |---|---|
 * | `GET …/ads/audiences`, `…/:audienceId` | `permission.marketing.manage` |
 * | `POST …/ads/audiences`, `PUT …/:audienceId` | `permission.marketing.manage` + `@Requires('enterprise.ads')`; flag `ads_audiences` in the service |
 * | `DELETE …/ads/audiences/:audienceId` | `permission.marketing.manage` — never gated |
 * | `GET …/campaigns/:campaignId/creatives`, `…/:variantId` | `permission.marketing.manage` |
 * | `POST …/creatives`, `PUT …/:variantId`, `POST …/:variantId/submit` | `permission.marketing.manage` + `@Requires('enterprise.ads')`; flag `ads_creative_engine` in the service |
 * | `POST …/:variantId/recall`, `…/retire` | `permission.marketing.manage` — never gated |
 *
 * Its own controller beside `OrganizationAdsController` (whose `campaigns/:id`
 * routes are one segment shorter than every route here), so neither can
 * shadow the other.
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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdAudienceWriteSchema,
  AdCreativeVariantWriteSchema,
  type AdAudience,
  type AdAudienceList,
  type AdCreativeVariant,
  type AdCreativeVariantList,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../ads.errors.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import { CreativeVariantService } from '../creatives/creative-variant.service.js';
import {
  OrganizationAdsParamDto,
  OrganizationCampaignParamsDto,
} from '../enterprise/enterprise-ads.dto.js';
import { AudienceService } from './audience.service.js';
import {
  AdAudienceWriteDto,
  AdCreativeVariantWriteDto,
  OrganizationAudienceParamsDto,
  OrganizationVariantParamsDto,
} from './audiences.dto.js';
import { toAudience, toCreativeVariant } from './audiences.views.js';
import { WithOrganizationContext } from '../../business/organizations/organization-context.guard.js';

const MARKETING = 'permission.marketing.manage';
const AT_ORGANIZATION = { scopeParam: 'organizationId' } as const;

@ApiTags('organizations')
@ApiBearerAuth()
@WithOrganizationContext()
@Controller({ path: 'organizations/:organizationId/ads', version: '1' })
export class OrganizationAudiencesController {
  constructor(
    private readonly audiences: AudienceService,
    private readonly variants: CreativeVariantService,
  ) {}

  /* -------------------------------------------------------------- audiences */

  @Get('audiences')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The organization’s audiences — their rules, never their members.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listAudiences(@Param() params: OrganizationAdsParamDto): Promise<AdAudienceList> {
    return { items: (await this.audiences.list(params.organizationId)).map(toAudience) };
  }

  @Post('audiences')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Save an audience.',
    description:
      'Refused `invalid_rules` (400) by rule position, `too_many_audiences` and `audience_name_taken` ' +
      '(409), `audiences_unavailable` (404) while the switch is off.',
  })
  @ApiOkResponse({ description: 'The audience.' })
  async createAudience(
    @Param() params: OrganizationAdsParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: AdAudienceWriteDto,
  ): Promise<AdAudience> {
    const write = parseOrRefuse(AdAudienceWriteSchema, body);
    return answer(async () =>
      toAudience(await this.audiences.create(params.organizationId, principal.id, write)),
    );
  }

  @Get('audiences/:audienceId')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'One audience.' })
  @ApiOkResponse({ description: 'The audience.' })
  async getAudience(@Param() params: OrganizationAudienceParamsDto): Promise<AdAudience> {
    return answer(async () =>
      toAudience(await this.audiences.get(params.organizationId, params.audienceId)),
    );
  }

  @Put('audiences/:audienceId')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Rename or re-rule an audience.',
    description:
      'A running campaign that names it is targeted by the new rules within one cache lifetime.',
  })
  @ApiOkResponse({ description: 'The audience.' })
  async updateAudience(
    @Param() params: OrganizationAudienceParamsDto,
    @Body() body: AdAudienceWriteDto,
  ): Promise<AdAudience> {
    const write = parseOrRefuse(AdAudienceWriteSchema, body);
    return answer(async () =>
      toAudience(await this.audiences.update(params.organizationId, params.audienceId, write)),
    );
  }

  @Delete('audiences/:audienceId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({
    summary: 'Delete an audience.',
    description: 'Refused `audience_in_use` (409) while a campaign that has not finished names it.',
  })
  @ApiNoContentResponse({ description: 'Deleted.' })
  async deleteAudience(@Param() params: OrganizationAudienceParamsDto): Promise<void> {
    await answer(() => this.audiences.delete(params.organizationId, params.audienceId));
  }

  /* -------------------------------------------------------------- creatives */

  @Get('campaigns/:campaignId/creatives')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'A campaign’s creative variants, oldest first.' })
  @ApiOkResponse({ description: '`{ items }`, a dynamic one with its fill for each location.' })
  async listCreatives(
    @Param() params: OrganizationCampaignParamsDto,
  ): Promise<AdCreativeVariantList> {
    return answer(async () => ({
      items: (await this.variants.list(params.organizationId, params.campaignId)).map(
        toCreativeVariant,
      ),
    }));
  }

  @Post('campaigns/:campaignId/creatives')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary:
      'Draft a creative variant: standard, co-branded (names a partner) or dynamic (a template).',
    description:
      'Refused `partner_not_allowed` (403), `too_many_variants` (409), `creatives_unavailable` (404).',
  })
  @ApiOkResponse({ description: 'The variant, a draft.' })
  async createCreative(
    @Param() params: OrganizationCampaignParamsDto,
    @CurrentUser() principal: Principal,
    @Body() body: AdCreativeVariantWriteDto,
  ): Promise<AdCreativeVariant> {
    const write = parseOrRefuse(AdCreativeVariantWriteSchema, body);
    return answer(async () =>
      toCreativeVariant(
        await this.variants.create(params.organizationId, params.campaignId, principal.id, write),
      ),
    );
  }

  @Get('campaigns/:campaignId/creatives/:variantId')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'One creative variant.' })
  @ApiOkResponse({ description: 'The variant.' })
  async getCreative(@Param() params: OrganizationVariantParamsDto): Promise<AdCreativeVariant> {
    return answer(async () =>
      toCreativeVariant(
        await this.variants.get(params.organizationId, params.campaignId, params.variantId),
      ),
    );
  }

  @Put('campaigns/:campaignId/creatives/:variantId')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Edit a draft, rejected or declined variant — it returns to draft.',
    description: 'Refused `creative_locked` (409) once it has been submitted.',
  })
  @ApiOkResponse({ description: 'The variant.' })
  async updateCreative(
    @Param() params: OrganizationVariantParamsDto,
    @Body() body: AdCreativeVariantWriteDto,
  ): Promise<AdCreativeVariant> {
    const write = parseOrRefuse(AdCreativeVariantWriteSchema, body);
    return answer(async () =>
      toCreativeVariant(
        await this.variants.update(
          params.organizationId,
          params.campaignId,
          params.variantId,
          write,
        ),
      ),
    );
  }

  @Post('campaigns/:campaignId/creatives/:variantId/submit')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Submit a draft: a co-branded variant to its partner, any other to review.',
  })
  @ApiOkResponse({ description: 'The variant.' })
  async submitCreative(@Param() params: OrganizationVariantParamsDto): Promise<AdCreativeVariant> {
    return answer(async () =>
      toCreativeVariant(
        await this.variants.submit(params.organizationId, params.campaignId, params.variantId),
      ),
    );
  }

  @Post('campaigns/:campaignId/creatives/:variantId/recall')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Take a co-branded variant back from its partner before they decide.' })
  @ApiOkResponse({ description: 'The variant, a draft again.' })
  async recallCreative(@Param() params: OrganizationVariantParamsDto): Promise<AdCreativeVariant> {
    return answer(async () =>
      toCreativeVariant(
        await this.variants.recall(params.organizationId, params.campaignId, params.variantId),
      ),
    );
  }

  @Post('campaigns/:campaignId/creatives/:variantId/retire')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Stop rotating a variant. Never gated.' })
  @ApiOkResponse({ description: 'The variant, retired.' })
  async retireCreative(@Param() params: OrganizationVariantParamsDto): Promise<AdCreativeVariant> {
    return answer(async () =>
      toCreativeVariant(
        await this.variants.retire(params.organizationId, params.campaignId, params.variantId),
      ),
    );
  }
}
