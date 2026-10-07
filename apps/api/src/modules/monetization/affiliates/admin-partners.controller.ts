/**
 * `/api/v1/admin/partners`, `/admin/affiliate-conversions` and
 * `/admin/affiliate-payouts` — the partner registry, contracts, links made on
 * a partner's behalf, the fraud review, and payouts (TASK-106c, TASK-106i ·
 * `MON-4`; feature map §39 "Partner registry, affiliate program
 * (commission rules, tracking codes, cookie windows) … fraud checks", §40
 * Monetization ▸ Partnerships/Affiliates; the console is TASK-106l).
 *
 * Permissions (PRD §12 q1114): reading is `permission.plan.read`, the fee
 * schedule's read; every write commits JEIGER to paying somebody, so it is
 * finance's (`permission.finance.manage`), the fee schedule's write. The rate
 * itself is an `affiliate_commission` row written at `/admin/fee-schedule`.
 * Every write is audited in its own transaction. No `@Requires()`: these are
 * internal routes (the `/admin/flags` reasoning).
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
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AffiliateLinkInputSchema,
  PartnerContractInputSchema,
  PartnerContractTransitionSchema,
  PartnerInputSchema,
  PartnerTransitionSchema,
  PartnerUpdateSchema,
  type AdminAffiliateConversion,
  type AdminAffiliateConversionList,
  type AffiliateLink,
  type AffiliateLinkList,
  type AffiliatePayout,
  type AffiliatePayoutList,
  type Partner,
  type PartnerContract,
  type PartnerContractList,
  type PartnerList,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AffiliateConversionsService } from './affiliate-conversions.service.js';
import { AffiliateLinksService } from './affiliate-links.service.js';
import { AffiliatePartnersService } from './affiliate-partners.service.js';
import { AffiliatePayoutsService } from './affiliate-payouts.service.js';
import { AFFILIATES_DEFAULT_PAGE } from './affiliates.constants.js';
import {
  ConversionIdParamDto,
  ConversionListQueryDto,
  CreateAffiliateLinkDto,
  CreatePartnerContractDto,
  CreatePartnerDto,
  PageQueryDto,
  PartnerContractParamDto,
  PartnerContractTransitionDto,
  PartnerIdParamDto,
  PartnerLinkParamDto,
  PartnerListQueryDto,
  PartnerTransitionDto,
  PayoutIdParamDto,
  PayoutListQueryDto,
  UpdatePartnerDto,
} from './affiliates.dto.js';
import { parse, run } from './affiliates.http.js';

const READ = 'permission.plan.read' as const;
const WRITE = 'permission.finance.manage' as const;

@ApiTags('admin/partners')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin', version: '1' })
export class AdminPartnersController {
  constructor(
    private readonly partners: AffiliatePartnersService,
    private readonly links: AffiliateLinksService,
    private readonly conversions: AffiliateConversionsService,
    private readonly payouts: AffiliatePayoutsService,
  ) {}

  /* ---------------------------------------------------------------- partners */

  @Get('partners')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'The partner registry, newest first.' })
  @ApiOkResponse({ description: 'A `PartnerList`.' })
  async list(@Query() query: PartnerListQueryDto): Promise<PartnerList> {
    return this.partners.list({
      state: query.state ?? null,
      kind: query.kind ?? null,
      after: query.after ?? null,
      limit: query.limit ?? AFFILIATES_DEFAULT_PAGE,
    });
  }

  @Post('partners')
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Register a partner (`pending`).',
    description:
      'An affiliate, a brand or an integration; optionally the business or the account it is.',
  })
  @ApiCreatedResponse({ description: 'The `Partner`.' })
  @ApiBadRequestResponse({ description: 'Not a partner (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such business.' })
  @ApiConflictResponse({ description: '`already_partner`.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreatePartnerDto,
  ): Promise<Partner> {
    const input = parse(PartnerInputSchema, body);
    return run(() => this.partners.create(input, principal.id));
  }

  @Get('partners/:partnerId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One partner, with its active contract.' })
  @ApiOkResponse({ description: 'The `Partner`.' })
  @ApiNotFoundResponse({ description: 'No such partner.' })
  async get(@Param() params: PartnerIdParamDto): Promise<Partner> {
    return run(() => this.partners.get(params.partnerId));
  }

  @Put('partners/:partnerId')
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Replace a partner’s name, site and notes.' })
  @ApiOkResponse({ description: 'The `Partner`.' })
  @ApiBadRequestResponse({ description: 'Not an update (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such partner.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: PartnerIdParamDto,
    @Body() body: UpdatePartnerDto,
  ): Promise<Partner> {
    const input = parse(PartnerUpdateSchema, body);
    return run(() => this.partners.update(params.partnerId, input, principal.id));
  }

  @Post('partners/:partnerId/status')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Activate, suspend, reinstate or terminate a partner.',
    description:
      'Suspending or terminating needs a reason and stops clicks and attribution at once.',
  })
  @ApiOkResponse({ description: 'The `Partner`.' })
  @ApiBadRequestResponse({ description: 'Not an action, or no reason.' })
  @ApiNotFoundResponse({ description: 'No such partner.' })
  @ApiConflictResponse({ description: '`invalid_transition`.' })
  async transition(
    @CurrentUser() principal: Principal,
    @Param() params: PartnerIdParamDto,
    @Body() body: PartnerTransitionDto,
  ): Promise<Partner> {
    const input = parse(PartnerTransitionSchema, body);
    return run(() => this.partners.transition(params.partnerId, input, principal.id));
  }

  /* --------------------------------------------------------------- contracts */

  @Get('partners/:partnerId/contracts')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every contract with a partner, newest first.' })
  @ApiOkResponse({ description: 'A `PartnerContractList`.' })
  @ApiNotFoundResponse({ description: 'No such partner.' })
  async contracts(@Param() params: PartnerIdParamDto): Promise<PartnerContractList> {
    return run(async () => ({ items: await this.partners.contracts(params.partnerId) }));
  }

  @Post('partners/:partnerId/contracts')
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Draft a contract: its dates, cookie window and attribution model.',
    description: 'The rate is the partner’s `affiliate_commission` row in the fee schedule.',
  })
  @ApiCreatedResponse({ description: 'The `PartnerContract`, `draft`.' })
  @ApiBadRequestResponse({ description: 'Not a contract (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such partner.' })
  @ApiConflictResponse({ description: '`not_active`: the partner is terminated.' })
  async createContract(
    @CurrentUser() principal: Principal,
    @Param() params: PartnerIdParamDto,
    @Body() body: CreatePartnerContractDto,
  ): Promise<PartnerContract> {
    const input = parse(PartnerContractInputSchema, body);
    return run(() => this.partners.createContract(params.partnerId, input, principal.id));
  }

  @Post('partners/:partnerId/contracts/:contractId/status')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Activate a draft (ending the active one), or end a contract.',
  })
  @ApiOkResponse({ description: 'The `PartnerContract`.' })
  @ApiNotFoundResponse({ description: 'No such contract for this partner.' })
  @ApiConflictResponse({ description: '`invalid_transition` or `not_active`.' })
  async transitionContract(
    @CurrentUser() principal: Principal,
    @Param() params: PartnerContractParamDto,
    @Body() body: PartnerContractTransitionDto,
  ): Promise<PartnerContract> {
    const input = parse(PartnerContractTransitionSchema, body);
    return run(() =>
      this.partners.transitionContract(
        params.partnerId,
        params.contractId,
        input.action,
        principal.id,
      ),
    );
  }

  /* ------------------------------------------------------------------- links */

  @Get('partners/:partnerId/links')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'A partner’s affiliate links, newest first.' })
  @ApiOkResponse({ description: 'An `AffiliateLinkList`.' })
  @ApiNotFoundResponse({ description: 'No such partner.' })
  async linkList(
    @Param() params: PartnerIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<AffiliateLinkList> {
    return run(async () => {
      await this.partners.partnerOr404(params.partnerId);
      return this.links.list(params.partnerId, {
        after: query.after ?? null,
        limit: query.limit ?? AFFILIATES_DEFAULT_PAGE,
      });
    });
  }

  @Post('partners/:partnerId/links')
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Make a link on a partner’s behalf (a brand or an affiliate with no dashboard).',
  })
  @ApiCreatedResponse({ description: 'The `AffiliateLink`.' })
  @ApiBadRequestResponse({ description: 'Not a link, or `unknown_target`.' })
  @ApiNotFoundResponse({ description: 'No such partner.' })
  @ApiConflictResponse({ description: '`not_linking`, `not_active` or `own_target`.' })
  async createLink(
    @CurrentUser() principal: Principal,
    @Param() params: PartnerIdParamDto,
    @Body() body: CreateAffiliateLinkDto,
  ): Promise<AffiliateLink> {
    const input = parse(AffiliateLinkInputSchema, body);
    return run(async () => {
      const partner = await this.partners.partnerOr404(params.partnerId);
      return this.links.create(partner, input, principal.id, { audited: true });
    });
  }

  @Post('partners/:partnerId/links/:linkId/disable')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Disable a link: no more clicks; windows already given stand.' })
  @ApiOkResponse({ description: 'The `AffiliateLink`.' })
  @ApiNotFoundResponse({ description: 'No such link for this partner.' })
  async disableLink(
    @CurrentUser() principal: Principal,
    @Param() params: PartnerLinkParamDto,
  ): Promise<AffiliateLink> {
    return run(() =>
      this.links.disable(params.partnerId, params.linkId, principal.id, { audited: true }),
    );
  }

  /* ------------------------------------------------------------- conversions */

  @Get('affiliate-conversions')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Attributed, refused and reversed conversions, newest first — the fraud review.',
  })
  @ApiOkResponse({ description: 'An `AdminAffiliateConversionList`.' })
  async conversionList(
    @Query() query: ConversionListQueryDto,
  ): Promise<AdminAffiliateConversionList> {
    return this.conversions.list({
      partnerId: query.partnerId ?? null,
      state: query.state ?? null,
      after: query.after ?? null,
      limit: query.limit ?? AFFILIATES_DEFAULT_PAGE,
    });
  }

  @Get('affiliate-conversions/:conversionId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One conversion, with its purchase, click and buyer.' })
  @ApiOkResponse({ description: 'The `AdminAffiliateConversion`.' })
  @ApiNotFoundResponse({ description: 'No such conversion.' })
  async conversion(@Param() params: ConversionIdParamDto): Promise<AdminAffiliateConversion> {
    return run(() => this.conversions.get(params.conversionId));
  }

  /* ----------------------------------------------------------------- payouts */

  @Get('affiliate-payouts')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Affiliate payouts, newest first, by partner and status.' })
  @ApiOkResponse({ description: 'An `AffiliatePayoutList`.' })
  async payoutList(@Query() query: PayoutListQueryDto): Promise<AffiliatePayoutList> {
    return this.payouts.list({
      partnerId: query.partnerId ?? null,
      status: query.status ?? null,
      after: query.after ?? null,
      limit: query.limit ?? AFFILIATES_DEFAULT_PAGE,
    });
  }

  @Get('affiliate-payouts/:payoutId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One payout, with every commission entry it claimed.' })
  @ApiOkResponse({ description: 'The `AffiliatePayout`.' })
  @ApiNotFoundResponse({ description: 'No such payout.' })
  async payout(@Param() params: PayoutIdParamDto): Promise<AffiliatePayout> {
    return run(() => this.payouts.get(params.payoutId));
  }

  @Post('affiliate-payouts/:payoutId/retry')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary:
      'Try a failed payout again now — the same ledger row and transfer key, so never twice.',
  })
  @ApiOkResponse({ description: 'The `AffiliatePayout` after the attempt.' })
  @ApiNotFoundResponse({ description: 'No such payout.' })
  @ApiConflictResponse({ description: '`not_retryable` — only a failed payout is retried.' })
  async retryPayout(
    @CurrentUser() principal: Principal,
    @Param() params: PayoutIdParamDto,
  ): Promise<AffiliatePayout> {
    return run(() => this.payouts.retry(params.payoutId, principal.id));
  }
}
