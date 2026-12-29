/**
 * The enterprise contract manager for the Super Admin (P101c · `ADS-3`;
 * feature map §39 "Enterprise contract manager, custom pricing, invoicing
 * terms", §26 row 4 "Network integrations, audience rules, creative engine";
 * §40 Advertising ▸ Enterprise Ads; ADR-143 §1).
 *
 * The ads console's split (P79): reads ask `permission.ad.read`, so the
 * derived Read-only Auditor sees every contract; offering, changing and
 * ending one ask `permission.ad.manage` and are audited inside their own
 * transaction. Accepting is the organization's billing member's, never an
 * administrator's — a contract charges somebody's card.
 *
 * `GET /admin/ads/enterprise-products` is the catalogue: what each product
 * serves, where and how it may be priced, and the four placeholders that serve
 * nothing until an adapter exists (q974).
 *
 * TASK-335 · `GET /admin/ads/campaigns/:campaignId/location-budgets` is the
 * operator's read of a brand campaign's budget per location. It is a read of
 * its own, never a field on the campaign: the phone parses a campaign strictly.
 * Stating a budget stays the organization's.
 */

import {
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
  AdContractEndSchema,
  AdContractWriteSchema,
  enterpriseAdProductCatalogue,
  type AdContract,
  type CampaignLocationBudgets,
  type EnterpriseAdProductCatalogue,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../ads.errors.js';
import { toContract } from '../ads.views.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import { AdContractService } from './ad-contract.service.js';
import {
  AdContractEndDto,
  AdContractWriteDto,
  AdminContractListQueryDto,
} from './enterprise-ads.dto.js';
import { EnterpriseCampaignService } from './enterprise-campaign.service.js';

const READ = 'permission.ad.read';
const MANAGE = 'permission.ad.manage';

@ApiTags('admin-ads')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ads', version: '1' })
export class AdminAdContractsController {
  constructor(
    private readonly contracts: AdContractService,
    private readonly campaigns: EnterpriseCampaignService,
  ) {}

  @Get('enterprise-products')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'The enterprise product catalogue, placeholders included.' })
  @ApiOkResponse({ description: '`EnterpriseAdProductCatalogueSchema`.' })
  products(): EnterpriseAdProductCatalogue {
    return enterpriseAdProductCatalogue();
  }

  @Get('contracts')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Enterprise contracts, newest first.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async list(
    @Query() query: AdminContractListQueryDto,
  ): Promise<{ items: AdContract[]; total: number }> {
    const { items, total } = await this.contracts.list({
      status: query.status,
      organizationId: query.organizationId,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
    return { items: items.map(({ contract, lines }) => toContract(contract, lines)), total };
  }

  @Get('contracts/:contractId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One contract and its lines.' })
  @ApiOkResponse({ description: 'The contract.' })
  async get(@Param('contractId', ParseUUIDPipe) contractId: string): Promise<AdContract> {
    return answer(async () => {
      const { contract, lines } = await this.contracts.get(contractId);
      return toContract(contract, lines);
    });
  }

  @Post('contracts')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Offer an organization an enterprise contract.',
    description:
      'Whole months; one line per product; a placeholder product (display, video, CTV, audio) ' +
      'is refused — nothing can serve it. One open contract per organization (`contract_open`).',
  })
  @ApiOkResponse({ description: 'The contract, `offered`.' })
  async offer(
    @Body() body: AdContractWriteDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdContract> {
    const write = parseOrRefuse(AdContractWriteSchema, body);
    return answer(async () => {
      const { contract, lines } = await this.contracts.offer(write, principal.id);
      return toContract(contract, lines);
    });
  }

  @Put('contracts/:contractId')
  @RequiresPermission(MANAGE)
  @ApiOperation({ summary: 'Change an offered contract’s terms. An accepted one is not changed.' })
  @ApiOkResponse({ description: 'The contract.' })
  async update(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body() body: AdContractWriteDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdContract> {
    const write = parseOrRefuse(AdContractWriteSchema, body);
    return answer(async () => {
      const { contract, lines } = await this.contracts.update(contractId, write, principal.id);
      return toContract(contract, lines);
    });
  }

  @Post('contracts/:contractId/end')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Withdraw an offer, or end an active contract.',
    description:
      'Its campaigns complete (or, never having run, are cancelled); what it already owes is still invoiced.',
  })
  @ApiOkResponse({ description: 'The contract, `ended`.' })
  async end(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body() body: AdContractEndDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdContract> {
    const { note } = parseOrRefuse(AdContractEndSchema, body);
    return answer(async () => {
      const { contract, lines } = await this.contracts.end(contractId, note, principal.id);
      return toContract(contract, lines);
    });
  }

  @Get('campaigns/:campaignId/location-budgets')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'A campaign’s daily budget per location, as its organization stated it.',
    description:
      'Empty for a campaign that states none, which is every campaign but a brand one. ' +
      'Read-only: the budgets are the organization’s to state.',
  })
  @ApiOkResponse({ description: '`{ budgets: [{ businessId, dailyBudgetMinor }] }`.' })
  async locationBudgets(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
  ): Promise<CampaignLocationBudgets> {
    return answer(async () => ({
      budgets: await this.campaigns.locationBudgetsOfCampaign(campaignId),
    }));
  }
}
