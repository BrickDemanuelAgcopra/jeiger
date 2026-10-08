/**
 * `/api/v1/admin/brands` — the white-label tenant manager (TASK-107a ·
 * `MON-4`; feature map §39 "Brand/tenant manager (domain, theme, feature set
 * …)", §40 Monetization ▸ White-label Brands; the console is TASK-107e).
 *
 * Permissions (PRD §12 q1174): reading is `permission.plan.read` and writing
 * `permission.finance.manage`, the partner registry's pair — a brand is a
 * commercial agreement with a `brand` partner, and opening one puts a
 * storefront on sale. Every write is audited in its own transaction. No
 * `@Requires()`: these are internal routes (the `/admin/flags` reasoning).
 * Pricing is TASK-107b's; what the operator earns and is paid is TASK-107i's
 * (`…/:brandId/rev-share` here, the payouts at `/admin/brand-payouts`).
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
  BrandInputSchema,
  BrandTransitionSchema,
  BrandUpdateSchema,
  type Brand,
  type BrandDomain,
  type BrandDomainList,
  type BrandFeatureSet,
  type BrandList,
  type BrandRevShare,
  type BrandSettings,
} from '@jeiger/contracts';

import {
  BRAND_REV_SHARE,
  type BrandRevSharePort,
} from '../../commerce/brand-rev-share/brand-rev-share.port.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { BrandDomainsService } from './brand-domains.service.js';
import { BrandSettingsService } from './brand-settings.service.js';
import { BRANDS_DEFAULT_PAGE } from './brands.constants.js';
import {
  AddBrandDomainDto,
  BrandDomainParamDto,
  BrandFeatureSetDto,
  BrandIdParamDto,
  BrandListQueryDto,
  BrandSettingDto,
  PageQueryDto,
  BrandSettingParamDto,
  BrandTransitionDto,
  CreateBrandDto,
  UpdateBrandDto,
} from './brands.dto.js';
import { parse, run } from './brands.http.js';
import { BrandsService } from './brands.service.js';

const READ = 'permission.plan.read' as const;
const WRITE = 'permission.finance.manage' as const;

@ApiTags('admin/brands')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/brands', version: '1' })
export class AdminBrandsController {
  constructor(
    private readonly brands: BrandsService,
    private readonly domains: BrandDomainsService,
    private readonly settings: BrandSettingsService,
    @Inject(BRAND_REV_SHARE) private readonly revShare: BrandRevSharePort,
  ) {}

  /* ------------------------------------------------------------------ brands */

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every brand, newest first.' })
  @ApiOkResponse({ description: 'A `BrandList`.' })
  async list(@Query() query: BrandListQueryDto): Promise<BrandList> {
    return this.brands.list({
      state: query.state ?? null,
      operatorPartnerId: query.operatorPartnerId ?? null,
      after: query.after ?? null,
      limit: query.limit ?? BRANDS_DEFAULT_PAGE,
    });
  }

  @Post()
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Register a brand (`draft`) for a `brand` partner.',
    description: 'The slug is its `brand:<slug>` config scope and never changes.',
  })
  @ApiCreatedResponse({ description: 'The `Brand`.' })
  @ApiBadRequestResponse({ description: 'Not a brand (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'White-label brands are switched off (`reason: flag`).' })
  @ApiConflictResponse({ description: '`slug_taken` or `not_brand_partner`.' })
  async create(@CurrentUser() principal: Principal, @Body() body: CreateBrandDto): Promise<Brand> {
    const input = parse(BrandInputSchema, body);
    return run(() => this.brands.create(input, principal.id));
  }

  @Get(':brandId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One brand.' })
  @ApiOkResponse({ description: 'The `Brand`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async get(@Param() params: BrandIdParamDto): Promise<Brand> {
    return run(() => this.brands.get(params.brandId));
  }

  @Get(':brandId/rev-share')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'What the brand’s operator has earned and not yet been paid, and its payouts.',
    description:
      'TASK-107i · ADR-171. Per currency: payable now (matured accruals less every reversal, negative while a reversal is carried), still held, and the payout minimum; whether the operator has a payable Connect account.',
  })
  @ApiOkResponse({ description: 'A `BrandRevShare`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async revShareOf(
    @Param() params: BrandIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<BrandRevShare> {
    return run(async () => {
      const brand = await this.brands.row(params.brandId);
      return this.revShare.ofBrand(brand.id, {
        after: query.after ?? null,
        limit: query.limit ?? BRANDS_DEFAULT_PAGE,
      });
    });
  }

  @Put(':brandId')
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Replace a brand’s name and default country.' })
  @ApiOkResponse({ description: 'The `Brand`.' })
  @ApiBadRequestResponse({ description: 'Not an update (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  @ApiConflictResponse({ description: '`invalid_transition` (retired).' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: BrandIdParamDto,
    @Body() body: UpdateBrandDto,
  ): Promise<Brand> {
    const input = parse(BrandUpdateSchema, body);
    return run(() => this.brands.update(params.brandId, input, principal.id));
  }

  @Post(':brandId/status')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Activate, suspend, reinstate or retire a brand.',
    description:
      'Opening needs an active operator partner; taking down needs a reason and stops resolving requests to it at once.',
  })
  @ApiOkResponse({ description: 'The `Brand`.' })
  @ApiBadRequestResponse({ description: 'Not an action, or `reason_required`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  @ApiConflictResponse({ description: '`invalid_transition` or `partner_not_active`.' })
  async transition(
    @CurrentUser() principal: Principal,
    @Param() params: BrandIdParamDto,
    @Body() body: BrandTransitionDto,
  ): Promise<Brand> {
    const input = parse(BrandTransitionSchema, body);
    return run(() => this.brands.transition(params.brandId, input, principal.id));
  }

  /* ----------------------------------------------------------------- domains */

  @Get(':brandId/domains')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'A brand’s domains and their challenges.' })
  @ApiOkResponse({ description: 'A `BrandDomainList`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async domainList(@Param() params: BrandIdParamDto): Promise<BrandDomainList> {
    return run(async () => this.domains.list(await this.brands.row(params.brandId)));
  }

  @Post(':brandId/domains')
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Claim a hostname for a brand (`pending` until its TXT record is seen).',
  })
  @ApiCreatedResponse({ description: 'The `BrandDomain`, with the challenge to publish.' })
  @ApiBadRequestResponse({ description: 'Not a hostname (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'White-label brands are switched off (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  @ApiConflictResponse({ description: '`hostname_taken` or `invalid_transition` (retired).' })
  async addDomain(
    @CurrentUser() principal: Principal,
    @Param() params: BrandIdParamDto,
    @Body() body: AddBrandDomainDto,
  ): Promise<BrandDomain> {
    const input = parse(BrandDomainInputSchema, body);
    return run(async () =>
      this.domains.add(await this.brands.row(params.brandId), input.hostname, principal.id),
    );
  }

  @Post(':brandId/domains/:domainId/verify')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Look the domain’s TXT challenge up and verify it when it is there.' })
  @ApiOkResponse({ description: 'The `BrandDomain`, `verified`.' })
  @ApiNotFoundResponse({ description: 'No such brand or domain.' })
  @ApiConflictResponse({ description: '`not_verified`: the record is not published yet.' })
  async verifyDomain(
    @CurrentUser() principal: Principal,
    @Param() params: BrandDomainParamDto,
  ): Promise<BrandDomain> {
    return run(async () =>
      this.domains.verify(await this.brands.row(params.brandId), params.domainId, principal.id),
    );
  }

  @Delete(':brandId/domains/:domainId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Give a hostname up; it stops resolving to the brand at once.' })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiNotFoundResponse({ description: 'No such brand or domain.' })
  async removeDomain(
    @CurrentUser() principal: Principal,
    @Param() params: BrandDomainParamDto,
  ): Promise<void> {
    await run(async () =>
      this.domains.remove(await this.brands.row(params.brandId), params.domainId, principal.id),
    );
  }

  /* -------------------------------------------------------- theme and features */

  @Get(':brandId/settings')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'The brand’s theme settings: its own values and what shows.' })
  @ApiOkResponse({ description: 'A `BrandSettings`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async settingList(@Param() params: BrandIdParamDto): Promise<BrandSettings> {
    return run(async () => this.settings.settings(await this.brands.row(params.brandId)));
  }

  @Put(':brandId/settings/:key')
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Set one theme setting for the brand.' })
  @ApiOkResponse({ description: 'The `BrandSettings`.' })
  @ApiBadRequestResponse({ description: '`invalid` (`fieldErrors`) or `not_operator_setting`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async setSetting(
    @CurrentUser() principal: Principal,
    @Param() params: BrandSettingParamDto,
    @Body() body: BrandSettingDto,
  ): Promise<BrandSettings> {
    return run(async () =>
      this.settings.set(
        await this.brands.row(params.brandId),
        params.key,
        body.value,
        principal.id,
      ),
    );
  }

  @Delete(':brandId/settings/:key')
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Put one theme setting back to the core’s value.' })
  @ApiOkResponse({ description: 'The `BrandSettings`.' })
  @ApiBadRequestResponse({ description: '`not_operator_setting`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async resetSetting(
    @CurrentUser() principal: Principal,
    @Param() params: BrandSettingParamDto,
  ): Promise<BrandSettings> {
    return run(async () =>
      this.settings.reset(await this.brands.row(params.brandId), params.key, principal.id),
    );
  }

  @Get(':brandId/features')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'The flags switched off on the brand’s storefront.' })
  @ApiOkResponse({ description: 'A `BrandFeatureSet`.' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async features(@Param() params: BrandIdParamDto): Promise<BrandFeatureSet> {
    return run(async () => this.settings.featureSet(await this.brands.row(params.brandId)));
  }

  @Put(':brandId/features')
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Replace the flags switched off on the brand’s storefront.' })
  @ApiOkResponse({ description: 'The `BrandFeatureSet`.' })
  @ApiBadRequestResponse({ description: 'An unknown or repeated flag (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such brand.' })
  async setFeatures(
    @CurrentUser() principal: Principal,
    @Param() params: BrandIdParamDto,
    @Body() body: BrandFeatureSetDto,
  ): Promise<BrandFeatureSet> {
    const input = parse(BrandFeatureSetWriteSchema, body);
    return run(async () =>
      this.settings.setFeatureSet(
        await this.brands.row(params.brandId),
        input.disabled,
        principal.id,
      ),
    );
  }
}
