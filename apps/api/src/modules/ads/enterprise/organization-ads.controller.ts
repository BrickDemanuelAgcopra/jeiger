/**
 * An organization's advertising (P101c · `ADS-3`; feature map §26 row 4
 * "Enterprise campaigns", §27 row 1 "brand & location ads"; ADR-143).
 *
 * | Route | Gate (at the organization) |
 * |---|---|
 * | `GET …/ads/contracts`, `…/:contractId` | `permission.marketing.manage` |
 * | `POST …/ads/contracts/:contractId/accept` | `permission.billing.manage` + `@Requires('enterprise.ads')` |
 * | `GET …/ads/campaigns`, `…/:campaignId`, `…/report` | `permission.marketing.manage` |
 * | `POST …/ads/campaigns`, `PUT …/:id`, `POST …/submit`, `…/resume` | `permission.marketing.manage` + `@Requires('enterprise.ads')` |
 * | `POST …/pause`, `…/cancel` | `permission.marketing.manage` — never gated: a lapsed plan must still stop spending |
 * | `GET …/ads/invoices`, `POST …/:invoiceId/pay` | `permission.billing.manage` |
 *
 * The P79 split, at the organization: running campaigns is marketing's verb,
 * paying is billing's, and §38's ladder granted at the organization reaches
 * these through `scopeParam: 'organizationId'`. Reading is never behind the
 * plan — a lapsed plan stops spending, it does not hide what was spent.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CampaignLocationBudgetsSchema,
  EnterpriseCampaignWriteSchema,
  type AdCampaign,
  type AdContract,
  type AdContractInvoice,
  type AdReport,
  type CampaignLocationBudgets,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdPayInvoiceDto, AdReportQueryDto } from '../ads.dto.js';
import { answer } from '../ads.errors.js';
import { toCampaign, toContract, toContractInvoice } from '../ads.views.js';
import { AdInvoiceService } from '../billing/ad-invoice.service.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import { AdStatsService } from '../stats/ad-stats.service.js';
import { AdContractService } from './ad-contract.service.js';
import { EnterpriseAdsStore } from './enterprise-ads.store.js';
import {
  CampaignLocationBudgetsDto,
  EnterpriseCampaignWriteDto,
  OrganizationAdsParamDto,
  OrganizationCampaignParamsDto,
  OrganizationContractParamsDto,
  OrganizationInvoiceParamsDto,
} from './enterprise-ads.dto.js';
import { EnterpriseCampaignService } from './enterprise-campaign.service.js';
import { WithOrganizationContext } from '../../business/organizations/organization-context.guard.js';

const MARKETING = 'permission.marketing.manage';
const BILLING = 'permission.billing.manage';
const AT_ORGANIZATION = { scopeParam: 'organizationId' } as const;

@ApiTags('organizations')
@ApiBearerAuth()
@WithOrganizationContext()
@Controller({ path: 'organizations/:organizationId/ads', version: '1' })
export class OrganizationAdsController {
  constructor(
    private readonly contracts: AdContractService,
    private readonly campaigns: EnterpriseCampaignService,
    private readonly invoices: AdInvoiceService,
    private readonly store: EnterpriseAdsStore,
    private readonly stats: AdStatsService,
  ) {}

  /* -------------------------------------------------------------- contracts */

  @Get('contracts')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The organization’s enterprise contracts, newest first.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listContracts(@Param() params: OrganizationAdsParamDto): Promise<{ items: AdContract[] }> {
    const found = await this.contracts.listForOrganization(params.organizationId);
    return { items: found.map(({ contract, lines }) => toContract(contract, lines)) };
  }

  @Get('contracts/:contractId')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'One contract and its lines.' })
  @ApiOkResponse({ description: 'The contract.' })
  async getContract(@Param() params: OrganizationContractParamsDto): Promise<AdContract> {
    return answer(async () => {
      const { contract, lines } = await this.contracts.getForOrganization(
        params.organizationId,
        params.contractId,
      );
      return toContract(contract, lines);
    });
  }

  @Post('contracts/:contractId/accept')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Accept an offered contract and pay for it with your saved card.',
    description:
      'Makes the caller the billing member every invoice under it is charged to when it falls due. ' +
      'Refused `no_billing` (402) without a saved card.',
  })
  @ApiOkResponse({ description: 'The contract, now active.' })
  async accept(
    @Param() params: OrganizationContractParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdContract> {
    return answer(async () => {
      const { contract, lines } = await this.contracts.accept(
        params.organizationId,
        params.contractId,
        principal.id,
      );
      return toContract(contract, lines);
    });
  }

  /* -------------------------------------------------------------- campaigns */

  @Get('campaigns')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The organization’s Showcase and Spotlight campaigns.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listCampaigns(@Param() params: OrganizationAdsParamDto): Promise<{ items: AdCampaign[] }> {
    return { items: (await this.campaigns.list(params.organizationId)).map(toCampaign) };
  }

  @Post('campaigns')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'Draft a Showcase or Spotlight campaign under the active contract.',
    description:
      'Priced and capped by the contract line of its product. A Showcase promotes the brand ' +
      '(the organization) or one location; a Spotlight a location’s product.',
  })
  @ApiOkResponse({ description: 'The campaign.' })
  async create(
    @Param() params: OrganizationAdsParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: EnterpriseCampaignWriteDto,
  ): Promise<AdCampaign> {
    const write = parseOrRefuse(EnterpriseCampaignWriteSchema, body);
    return answer(async () =>
      toCampaign(await this.campaigns.create(params.organizationId, principal.id, write)),
    );
  }

  @Get('campaigns/:campaignId')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'One campaign.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async getCampaign(@Param() params: OrganizationCampaignParamsDto): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(await this.campaigns.get(params.organizationId, params.campaignId)),
    );
  }

  @Put('campaigns/:campaignId')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({ summary: 'Edit a draft or a rejected campaign.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async update(
    @Param() params: OrganizationCampaignParamsDto,
    @CurrentUser() principal: Principal,
    @Body() body: EnterpriseCampaignWriteDto,
  ): Promise<AdCampaign> {
    const write = parseOrRefuse(EnterpriseCampaignWriteSchema, body);
    return answer(async () =>
      toCampaign(
        await this.campaigns.update(params.organizationId, params.campaignId, principal.id, write),
      ),
    );
  }

  /** TASK-335. Never gated by the plan: reading a limit must outlive the add-on. */
  @Get('campaigns/:campaignId/location-budgets')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'A brand campaign’s daily budget per location.' })
  @ApiOkResponse({ description: '`{ budgets: [{ businessId, dailyBudgetMinor }] }`.' })
  async locationBudgets(
    @Param() params: OrganizationCampaignParamsDto,
  ): Promise<CampaignLocationBudgets> {
    return answer(async () => ({
      budgets: await this.campaigns.locationBudgets(params.organizationId, params.campaignId),
    }));
  }

  @Put('campaigns/:campaignId/location-budgets')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({
    summary: 'State a brand campaign’s daily budget per location, the whole list at once.',
    description:
      'A location whose spend today reaches its budget is no longer drawn; the others go on. A location left out is limited only by the contract line. Takes effect within the serving cache’s lifetime.',
  })
  @ApiOkResponse({ description: 'The budgets as saved.' })
  async setLocationBudgets(
    @Param() params: OrganizationCampaignParamsDto,
    @CurrentUser() principal: Principal,
    @Body() body: CampaignLocationBudgetsDto,
  ): Promise<CampaignLocationBudgets> {
    const write = parseOrRefuse(CampaignLocationBudgetsSchema, {
      budgets: body.budgets.map((row) => ({ ...row })),
    });
    return answer(async () => ({
      budgets: await this.campaigns.setLocationBudgets(
        params.organizationId,
        params.campaignId,
        principal.id,
        write.budgets,
      ),
    }));
  }

  @Post('campaigns/:campaignId/submit')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({ summary: 'Submit a draft for review; the contract must be in force.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async submit(
    @Param() params: OrganizationCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(
        await this.campaigns.submit(params.organizationId, params.campaignId, principal.id),
      ),
    );
  }

  @Post('campaigns/:campaignId/pause')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Pause a running campaign.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async pause(
    @Param() params: OrganizationCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(
        await this.campaigns.pause(params.organizationId, params.campaignId, principal.id),
      ),
    );
  }

  @Post('campaigns/:campaignId/resume')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @Requires('enterprise.ads')
  @ApiOperation({ summary: 'Resume a paused campaign.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async resume(
    @Param() params: OrganizationCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(
        await this.campaigns.resume(params.organizationId, params.campaignId, principal.id),
      ),
    );
  }

  @Post('campaigns/:campaignId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'Cancel a campaign. Never gated by the plan.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async cancel(
    @Param() params: OrganizationCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(
        await this.campaigns.cancel(params.organizationId, params.campaignId, principal.id),
      ),
    );
  }

  @Get('campaigns/:campaignId/report')
  @RequiresPermission(MARKETING, AT_ORGANIZATION)
  @ApiOperation({
    summary:
      'Impressions, clicks, invalid clicks, spend, leads and conversions by day and placement.',
  })
  @ApiOkResponse({ description: 'The report.' })
  async report(
    @Param() params: OrganizationCampaignParamsDto,
    @Query() query: AdReportQueryDto,
  ): Promise<AdReport> {
    return answer(async () => {
      const campaign = await this.campaigns.get(params.organizationId, params.campaignId);
      return this.stats.report(campaign, query.from, query.to);
    });
  }

  /* --------------------------------------------------------------- invoices */

  @Get('invoices')
  @RequiresPermission(BILLING, AT_ORGANIZATION)
  @ApiOperation({ summary: 'The organization’s advertising invoices, newest first.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listInvoices(
    @Param() params: OrganizationAdsParamDto,
  ): Promise<{ items: AdContractInvoice[] }> {
    const rows = await this.store.invoicesOfOrganization(params.organizationId);
    return { items: rows.map(toContractInvoice) };
  }

  @Post('invoices/:invoiceId/pay')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING, AT_ORGANIZATION)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Pay a failed invoice on-session — the way out of past due.',
    description:
      'Answers the client secret to confirm with Stripe Elements when no saved card is named.',
  })
  @ApiOkResponse({ description: 'The payment attempt.' })
  async payInvoice(
    @Param() params: OrganizationInvoiceParamsDto,
    @CurrentUser() principal: Principal,
    @Body() body: AdPayInvoiceDto,
  ) {
    return answer(() =>
      this.invoices.payOrganizationInvoice(
        params.organizationId,
        params.invoiceId,
        principal.id,
        body.paymentMethodId,
      ),
    );
  }
}
