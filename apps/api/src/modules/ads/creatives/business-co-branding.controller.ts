/**
 * The co-brand partner's side (P101g · `ADS-3`; feature map §26 row 4
 * "co-branded"; ADR-145 §3). A co-branded creative puts a listing's name
 * beside somebody else's brand, so the listing's own marketing member decides:
 *
 * | Route | Gate (at the partner listing) |
 * |---|---|
 * | `GET /businesses/:businessId/ads/co-branding` | `permission.marketing.manage` |
 * | `POST …/:variantId/approve` | `permission.marketing.manage`; flag `ads_creative_engine` in the service |
 * | `POST …/:variantId/decline`, `…/withdraw` | `permission.marketing.manage` — never gated |
 *
 * No `@Requires()`: agreeing to appear in somebody else's advertisement is
 * not a capability any plan sells the partner, and refusing it must never
 * depend on one. A variant naming another listing is the same 404 as none.
 */

import { Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdCreativeVariant, AdCreativeVariantList } from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../ads.errors.js';
import {
  BusinessCoBrandingParamDto,
  BusinessVariantParamsDto,
} from '../audiences/audiences.dto.js';
import { toCreativeVariant } from '../audiences/audiences.views.js';
import { CreativeVariantService } from './creative-variant.service.js';

const MARKETING = 'permission.marketing.manage';
const AT_BUSINESS = { scopeParam: 'businessId' } as const;

@ApiTags('ads')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/ads/co-branding', version: '1' })
export class BusinessCoBrandingController {
  constructor(private readonly variants: CreativeVariantService) {}

  @Get()
  @RequiresPermission(MARKETING, AT_BUSINESS)
  @ApiOperation({
    summary: 'Creatives that name this listing as a co-brand partner — those waiting first.',
  })
  @ApiOkResponse({ description: '`{ items }`.' })
  async list(@Param() params: BusinessCoBrandingParamDto): Promise<AdCreativeVariantList> {
    return {
      items: (await this.variants.listForPartner(params.businessId)).map(toCreativeVariant),
    };
  }

  @Post(':variantId/approve')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_BUSINESS)
  @ApiOperation({ summary: 'Agree to appear in it; it goes on to review.' })
  @ApiOkResponse({ description: 'The variant.' })
  async approve(
    @Param() params: BusinessVariantParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCreativeVariant> {
    return answer(async () =>
      toCreativeVariant(
        await this.variants.partnerDecide(
          params.businessId,
          params.variantId,
          principal.id,
          'approve',
        ),
      ),
    );
  }

  @Post(':variantId/decline')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_BUSINESS)
  @ApiOperation({ summary: 'Decline to appear in it.' })
  @ApiOkResponse({ description: 'The variant.' })
  async decline(
    @Param() params: BusinessVariantParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCreativeVariant> {
    return answer(async () =>
      toCreativeVariant(
        await this.variants.partnerDecide(
          params.businessId,
          params.variantId,
          principal.id,
          'decline',
        ),
      ),
    );
  }

  @Post(':variantId/withdraw')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_BUSINESS)
  @ApiOperation({
    summary:
      'Withdraw consent — the variant is retired and stops serving within one cache lifetime.',
  })
  @ApiOkResponse({ description: 'The variant, retired.' })
  async withdraw(
    @Param() params: BusinessVariantParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCreativeVariant> {
    return answer(async () =>
      toCreativeVariant(
        await this.variants.partnerDecide(
          params.businessId,
          params.variantId,
          principal.id,
          'withdraw',
        ),
      ),
    );
  }
}
