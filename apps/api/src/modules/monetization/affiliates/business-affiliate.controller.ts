/**
 * `/api/v1/businesses/:businessId/affiliate`, `…/affiliate-links`,
 * `…/affiliate-conversions` and `…/affiliate-payouts` (TASK-106i) — a business
 * that is an affiliate partner (TASK-106c · `MON-4`; feature map §39 "Affiliate link generation for
 * businesses"; the dashboard is TASK-106p).
 *
 * Permissions (PRD §12 q1114):
 *
 * - **Applying** commits the business to an agreement it will be paid under,
 *   so it is `permission.billing.manage` — the people who commit its money
 *   (the q1100 reasoning) — and so is reading what its links **earned**.
 * - **Making and disabling links**, and reading its standing, are marketing:
 *   `permission.marketing.manage`, held by the owner, managers and the
 *   marketing role (feature map §38).
 *
 * No `@Requires()`: §29's matrix sells no tier of an affiliate program (q543's
 * shape), so the `affiliates` flag is asked in the service at the acts that
 * begin something — applying and making a link. Disabling a link and reading
 * are never gated: a switch turned off must not trap a partner's links live.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AffiliateApplicationSchema,
  AffiliateLinkInputSchema,
  type AffiliateConversionList,
  type AffiliateLink,
  type AffiliateLinkList,
  type BusinessAffiliate,
  type BusinessAffiliatePayouts,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AffiliateConversionsService } from './affiliate-conversions.service.js';
import { AffiliateLinksService } from './affiliate-links.service.js';
import { AffiliatePartnersService } from './affiliate-partners.service.js';
import { AffiliatePayoutsService } from './affiliate-payouts.service.js';
import { AFFILIATES_DEFAULT_PAGE } from './affiliates.constants.js';
import {
  AffiliateApplicationDto,
  BusinessIdParamDto,
  BusinessLinkParamDto,
  CreateAffiliateLinkDto,
  PageQueryDto,
} from './affiliates.dto.js';
import { parse, run } from './affiliates.http.js';

const BILLING = 'permission.billing.manage' as const;
const MARKETING = 'permission.marketing.manage' as const;
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('businesses/affiliate')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class BusinessAffiliateController {
  constructor(
    private readonly partners: AffiliatePartnersService,
    private readonly links: AffiliateLinksService,
    private readonly conversions: AffiliateConversionsService,
    private readonly payouts: AffiliatePayoutsService,
  ) {}

  @Get('affiliate')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'Whether this business is an affiliate partner, and its contract.' })
  @ApiOkResponse({ description: 'A `BusinessAffiliate`; `partner: null` when it is not one.' })
  async standing(@Param() params: BusinessIdParamDto): Promise<BusinessAffiliate> {
    return this.partners.ofBusiness(params.businessId);
  }

  @Post('affiliate')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({
    summary: 'Apply to become an affiliate partner; an administrator activates it.',
  })
  @ApiCreatedResponse({ description: 'The `BusinessAffiliate`, `pending`.' })
  @ApiBadRequestResponse({ description: 'Not an application (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'The program is switched off here (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'No such business.' })
  @ApiConflictResponse({ description: '`already_partner`.' })
  async apply(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessIdParamDto,
    @Body() body: AffiliateApplicationDto,
  ): Promise<BusinessAffiliate> {
    const input = parse(AffiliateApplicationSchema, body);
    return run(() => this.partners.apply(params.businessId, input, principal.id));
  }

  @Get('affiliate-links')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'This business’s affiliate links, newest first.' })
  @ApiOkResponse({ description: 'An `AffiliateLinkList`.' })
  @ApiNotFoundResponse({ description: 'This business is not an affiliate partner.' })
  async linkList(
    @Param() params: BusinessIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<AffiliateLinkList> {
    return run(async () => {
      const partner = await this.partners.partnerOfBusiness(params.businessId);
      return this.links.list(partner.id, {
        after: query.after ?? null,
        limit: query.limit ?? AFFILIATES_DEFAULT_PAGE,
      });
    });
  }

  @Post('affiliate-links')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Make an affiliate link to another business’s product or venue.',
  })
  @ApiCreatedResponse({ description: 'The `AffiliateLink`, with its tracking code.' })
  @ApiBadRequestResponse({ description: 'Not a link, or `unknown_target`.' })
  @ApiForbiddenResponse({ description: 'The program is switched off here (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'This business is not an affiliate partner.' })
  @ApiConflictResponse({ description: '`not_active` or `own_target`.' })
  async createLink(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessIdParamDto,
    @Body() body: CreateAffiliateLinkDto,
  ): Promise<AffiliateLink> {
    const input = parse(AffiliateLinkInputSchema, body);
    return run(async () => {
      const partner = await this.partners.partnerOfBusiness(params.businessId);
      return this.links.create(partner, input, principal.id, { audited: false });
    });
  }

  @Post('affiliate-links/:linkId/disable')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'Disable one of this business’s links.' })
  @ApiOkResponse({ description: 'The `AffiliateLink`.' })
  @ApiNotFoundResponse({ description: 'No such link for this business.' })
  async disableLink(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLinkParamDto,
  ): Promise<AffiliateLink> {
    return run(async () => {
      const partner = await this.partners.partnerOfBusiness(params.businessId);
      return this.links.disable(partner.id, params.linkId, principal.id, { audited: false });
    });
  }

  @Get('affiliate-conversions')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({
    summary: 'What this business’s links earned, newest first — never who bought.',
  })
  @ApiOkResponse({ description: 'An `AffiliateConversionList`.' })
  @ApiNotFoundResponse({ description: 'This business is not an affiliate partner.' })
  async conversionList(
    @Param() params: BusinessIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<AffiliateConversionList> {
    return run(async () => {
      const partner = await this.partners.partnerOfBusiness(params.businessId);
      return this.conversions.ofPartner(partner.id, {
        after: query.after ?? null,
        limit: query.limit ?? AFFILIATES_DEFAULT_PAGE,
      });
    });
  }

  @Get('affiliate-payouts')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({
    summary: 'What this business is owed per currency, and its payouts, newest first.',
  })
  @ApiOkResponse({ description: 'A `BusinessAffiliatePayouts`.' })
  @ApiNotFoundResponse({ description: 'This business is not an affiliate partner.' })
  async payoutList(
    @Param() params: BusinessIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<BusinessAffiliatePayouts> {
    return run(async () => {
      const partner = await this.partners.partnerOfBusiness(params.businessId);
      return this.payouts.ofPartner(partner.id, {
        after: query.after ?? null,
        limit: query.limit ?? AFFILIATES_DEFAULT_PAGE,
      });
    });
  }
}
