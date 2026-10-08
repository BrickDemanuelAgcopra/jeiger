/**
 * `/api/v1/businesses/:businessId/brands` — the brand operator's half (TASK-107a
 * · `MON-4`; feature map §39 "White-label … Brand admin"; the dashboard is
 * TASK-107f).
 *
 * A business operates a brand when its live partner is a `brand` partner named
 * as the brand's operator (ADR-011 §5). Every route but the list goes through
 * `BrandsService.operatedBy`, so another business's brand is the same 404 as a
 * brand that does not exist — the isolation rule (ADR-011 §6).
 *
 * Permission: `permission.brand.manage` at the business (Owner and
 * Administrator by derivation, PRD §12 q1174). No `@Requires()`: §29's matrix
 * sells no tier of a white-label deployment (q543's shape), so the
 * `white_label` flag is asked in the service at the act that begins something
 * — claiming a domain. Reading and changing a theme are never gated: a switch
 * turned off must not lock an operator out of its own storefront's settings.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  BrandDomainInputSchema,
  BrandFeatureSetWriteSchema,
  BrandRevenueQuerySchema,
  type Brand,
  type BrandDomain,
  type BrandDomainList,
  type BrandFeatureSet,
  type BrandList,
  type BrandRevenue,
  type BrandRevShare,
  type BrandSettings,
} from '@jeiger/contracts';

import {
  BRAND_REV_SHARE,
  type BrandRevSharePort,
} from '../../commerce/brand-rev-share/brand-rev-share.port.js';
import { BRAND_REVENUE, type BrandRevenuePort } from '../../commerce/finance/brand-revenue.port.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { BrandDomainsService } from './brand-domains.service.js';
import { BrandSettingsService } from './brand-settings.service.js';
import { BRANDS_DEFAULT_PAGE } from './brands.constants.js';
import {
  AddBrandDomainDto,
  BrandFeatureSetDto,
  BrandRevenueQueryDto,
  BrandSettingDto,
  BusinessBrandDomainParamDto,
  BusinessBrandParamDto,
  BusinessBrandSettingParamDto,
  BusinessIdParamDto,
  PageQueryDto,
} from './brands.dto.js';
import { parse, run } from './brands.http.js';
import { BrandsService, toBrand } from './brands.service.js';

const MANAGE = 'permission.brand.manage' as const;
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('businesses/brands')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/brands', version: '1' })
export class BusinessBrandsController {
  constructor(
    private readonly brands: BrandsService,
    private readonly domains: BrandDomainsService,
    private readonly settings: BrandSettingsService,
    @Inject(BRAND_REVENUE) private readonly revenue: BrandRevenuePort,
    @Inject(BRAND_REV_SHARE) private readonly revShare: BrandRevSharePort,
  ) {}

  @Get()
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'The brands this business operates, newest first.' })
  @ApiOkResponse({ description: 'A `BrandList`; empty when the business operates none.' })
  async list(
    @Param() params: BusinessIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<BrandList> {
    return this.brands.operatedList(params.businessId, {
      after: query.after ?? null,
      limit: query.limit ?? BRANDS_DEFAULT_PAGE,
    });
  }

  @Get(':brandId')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'One brand this business operates.' })
  @ApiOkResponse({ description: 'The `Brand`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async get(@Param() params: BusinessBrandParamDto): Promise<Brand> {
    return run(async () => toBrand(await this.operated(params)));
  }

  /* ------------------------------------------------------------------ revenue */

  @Get(':brandId/revenue')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({
    summary: 'The brand’s own money over a window, by stream and currency.',
    description:
      'TASK-107b · ADR-170 §5. Every `transactions` row attributed to this brand (its members’ payments, wherever they were made, and its storefront’s guests’), GMV and JEIGER’s net side by side; a refund counts against the brand of the charge it returns. At most 366 days.',
  })
  @ApiOkResponse({ description: 'A `BrandRevenue`.' })
  @ApiBadRequestResponse({ description: 'A window that is empty, reversed or over 366 days.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async revenueOf(
    @Param() params: BusinessBrandParamDto,
    @Query() query: BrandRevenueQueryDto,
  ): Promise<BrandRevenue> {
    const window = parse(BrandRevenueQuerySchema, query);
    return run(async () => {
      const brand = await this.operated(params);
      return {
        brandId: brand.id,
        from: window.from,
        to: window.to,
        items: await this.revenue.revenueOf(brand.id, {
          from: new Date(window.from),
          to: new Date(window.to),
        }),
      };
    });
  }

  @Get(':brandId/rev-share')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({
    summary:
      'What the operator has earned through its brand and not yet been paid, and its payouts.',
    description:
      'TASK-107i · ADR-171. The operator’s share of JEIGER’s fee on each of the brand’s charges, reversed with each refund, paid over Stripe Connect to this business once held long enough and above the minimum. Per currency: payable now, still held, the minimum; whether this business has a payable Connect account; each payout and the entries it claimed.',
  })
  @ApiOkResponse({ description: 'A `BrandRevShare`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async revShareOf(
    @Param() params: BusinessBrandParamDto,
    @Query() query: PageQueryDto,
  ): Promise<BrandRevShare> {
    return run(async () => {
      const brand = await this.operated(params);
      return this.revShare.ofBrand(brand.id, {
        after: query.after ?? null,
        limit: query.limit ?? BRANDS_DEFAULT_PAGE,
      });
    });
  }

  /* -------------------------------------------------------------------- theme */

  @Get(':brandId/settings')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'The brand’s name, logo, favicon and colours.' })
  @ApiOkResponse({ description: 'A `BrandSettings`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async settingList(@Param() params: BusinessBrandParamDto): Promise<BrandSettings> {
    return run(async () => this.settings.settings(await this.operated(params)));
  }

  @Put(':brandId/settings/:key')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'Set the brand’s name, logo, favicon or colours.' })
  @ApiOkResponse({ description: 'The `BrandSettings`.' })
  @ApiBadRequestResponse({ description: '`invalid` (`fieldErrors`) or `not_operator_setting`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  @ApiConflictResponse({ description: '`invalid_transition` (retired).' })
  async setSetting(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessBrandSettingParamDto,
    @Body() body: BrandSettingDto,
  ): Promise<BrandSettings> {
    return run(async () =>
      this.settings.set(await this.operated(params), params.key, body.value, principal.id),
    );
  }

  @Delete(':brandId/settings/:key')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'Put one theme setting back to JEIGER’s.' })
  @ApiOkResponse({ description: 'The `BrandSettings`.' })
  @ApiBadRequestResponse({ description: '`not_operator_setting`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async resetSetting(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessBrandSettingParamDto,
  ): Promise<BrandSettings> {
    return run(async () =>
      this.settings.reset(await this.operated(params), params.key, principal.id),
    );
  }

  /* ----------------------------------------------------------------- features */

  @Get(':brandId/features')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'The features switched off on the brand’s storefront.' })
  @ApiOkResponse({ description: 'A `BrandFeatureSet`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async features(@Param() params: BusinessBrandParamDto): Promise<BrandFeatureSet> {
    return run(async () => this.settings.featureSet(await this.operated(params)));
  }

  @Put(':brandId/features')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({
    summary: 'Replace the features switched off on the brand’s storefront.',
    description: 'A brand can take a feature away, never add one JEIGER has not switched on.',
  })
  @ApiOkResponse({ description: 'The `BrandFeatureSet`.' })
  @ApiBadRequestResponse({ description: 'An unknown or repeated flag (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async setFeatures(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessBrandParamDto,
    @Body() body: BrandFeatureSetDto,
  ): Promise<BrandFeatureSet> {
    const input = parse(BrandFeatureSetWriteSchema, body);
    return run(async () =>
      this.settings.setFeatureSet(await this.operated(params), input.disabled, principal.id),
    );
  }

  /* ------------------------------------------------------------------ domains */

  @Get(':brandId/domains')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'The brand’s domains and the TXT records that prove them.' })
  @ApiOkResponse({ description: 'A `BrandDomainList`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  async domainList(@Param() params: BusinessBrandParamDto): Promise<BrandDomainList> {
    return run(async () => this.domains.list(await this.operated(params)));
  }

  @Post(':brandId/domains')
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({
    summary: 'Claim a hostname for the brand (`pending` until its TXT record is seen).',
  })
  @ApiCreatedResponse({ description: 'The `BrandDomain`, with the challenge to publish.' })
  @ApiBadRequestResponse({ description: 'Not a hostname (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'White-label brands are switched off (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'No such brand operated here.' })
  @ApiConflictResponse({ description: '`hostname_taken` or `invalid_transition` (retired).' })
  async addDomain(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessBrandParamDto,
    @Body() body: AddBrandDomainDto,
  ): Promise<BrandDomain> {
    const input = parse(BrandDomainInputSchema, body);
    return run(async () =>
      this.domains.add(await this.operated(params), input.hostname, principal.id),
    );
  }

  @Post(':brandId/domains/:domainId/verify')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'Look the TXT challenge up and verify the domain when it is there.' })
  @ApiOkResponse({ description: 'The `BrandDomain`, `verified`.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here, or no such domain of it.' })
  @ApiConflictResponse({ description: '`not_verified`: the record is not published yet.' })
  async verifyDomain(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessBrandDomainParamDto,
  ): Promise<BrandDomain> {
    return run(async () =>
      this.domains.verify(await this.operated(params), params.domainId, principal.id),
    );
  }

  @Delete(':brandId/domains/:domainId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MANAGE, SCOPE)
  @ApiOperation({ summary: 'Give a hostname up; it stops resolving to the brand at once.' })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiNotFoundResponse({ description: 'No such brand operated here, or no such domain of it.' })
  async removeDomain(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessBrandDomainParamDto,
  ): Promise<void> {
    await run(async () =>
      this.domains.remove(await this.operated(params), params.domainId, principal.id),
    );
  }

  private operated(params: BusinessBrandParamDto) {
    return this.brands.operatedBy(params.businessId, params.brandId);
  }
}
