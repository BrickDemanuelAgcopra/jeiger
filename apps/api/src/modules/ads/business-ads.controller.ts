/**
 * A business's advertising, from its dashboard (P79 · `ADS-1`, `ADS-2`;
 * feature map §26 "Campaign wizard & analytics", "Buy").
 *
 * Every route names the permission it asks at the business
 * (`{ scopeParam: 'businessId' }`), and the two capabilities are split the way
 * P54 split two consoles over one record:
 *
 * - **`permission.marketing.manage`** runs campaigns — the key whose `gates`
 *   include `ads.campaigns`, so `can()` step 5 is satisfied by it;
 * - **`permission.billing.manage`** decides who pays and pays a failed invoice.
 *
 * Creating, editing, submitting, resuming and buying carry
 * `@Requires('ads.campaigns')` — the plan's advertising capability, behind the
 * `ads` flag. Pausing, cancelling and reading do not: a business whose plan
 * lapsed must still be able to stop spending and see what it spent (the
 * `DELETE …/featured` rule).
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdCampaignWriteSchema,
  AdPromotionPurchaseSchema,
  type AdAdvertiser,
  type AdCampaign,
  type AdCampaignReview,
  type AdCredits,
  type AdInvoice,
  type AdPromotionPurchaseResult,
  type AdReport,
  type AdSuggestion,
  type AdTargetingOptions,
} from '@jeiger/contracts';
import type { ZodType } from 'zod';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import type { AdsHttpRequest } from './ads.controller.js';
import {
  BusinessCampaignParamsDto,
  AdCampaignWriteDto,
  AdPayInvoiceDto,
  AdPromotionPurchaseDto,
  AdReportQueryDto,
} from './ads.dto.js';
import { answer } from './ads.errors.js';
import { toAdvertiser, toCampaign } from './ads.views.js';
import { AdCreditService } from './billing/ad-credit.service.js';
import { AdInvoiceService } from './billing/ad-invoice.service.js';
import { AdSubjectsService } from './campaigns/ad-subjects.service.js';
import { AdvertiserService } from './campaigns/advertiser.service.js';
import { CampaignService } from './campaigns/campaign.service.js';
import { AD_OPTIMIZER, type AdOptimizerPort } from './optimizer/ad-optimizer.port.js';
import { PromotionService } from './promotions/promotion.service.js';
import { AdStatsService } from './stats/ad-stats.service.js';
import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { CatalogItemsQueryDto } from '../taxonomy/dto/catalog.dto.js';

const MARKETING = 'permission.marketing.manage';
const BILLING = 'permission.billing.manage';
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-ads')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/ads', version: '1' })
export class BusinessAdsController {
  constructor(
    private readonly campaigns: CampaignService,
    private readonly advertisers: AdvertiserService,
    private readonly promotions: PromotionService,
    private readonly invoices: AdInvoiceService,
    private readonly stats: AdStatsService,
    @Inject(AD_OPTIMIZER) private readonly optimizer: AdOptimizerPort,
    private readonly subjects: AdSubjectsService,
    private readonly credits: AdCreditService,
  ) {}

  /* --------------------------------------------------------------- credits */

  @Get('credits')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({
    summary: 'This business’s ad credits (ADS-4).',
    description:
      'What is left per currency and every entry. A credit is spent on the auction part of the next invoice; it is never paid out.',
  })
  @ApiOkResponse({ description: '`{ balances, entries }`.' })
  async creditsOf(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<AdCredits> {
    return this.credits.view(businessId);
  }

  /* ------------------------------------------------------------- targeting */

  @Get('targeting-options')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'What this business may aim a campaign at (ADS-1).',
    description:
      'Its own categories and their parents, its own place and the areas above it, and the interest catalogue. ' +
      'A campaign aimed at a category serves on pages about it and anything filed under it.',
  })
  @ApiOkResponse({ description: '`{ categories, locations, interests }`.' })
  async targetingOptions(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: CatalogItemsQueryDto,
  ): Promise<AdTargetingOptions> {
    return answer(async () => this.subjects.targetingOptions(businessId, query.locale));
  }

  /* ------------------------------------------------------------ advertiser */

  @Get('advertiser')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'Who pays for this business’s ads, and whether it is paid up.' })
  @ApiOkResponse({ description: 'The advertiser.' })
  async advertiser(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<AdAdvertiser> {
    const { row, hasPaymentMethod } = await this.advertisers.view(businessId);
    return toAdvertiser(row, hasPaymentMethod);
  }

  @Put('advertiser')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({
    summary: 'Pay for this business’s ads with your saved card.',
    description: 'Makes the caller the billing member the daily invoice charges (PRD §12 q501).',
  })
  @ApiOkResponse({ description: 'The advertiser.' })
  async becomeBillingMember(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
  ): Promise<AdAdvertiser> {
    return answer(async () => {
      await this.advertisers.setBillingMember(businessId, principal.id);
      const { row, hasPaymentMethod } = await this.advertisers.view(businessId);
      return toAdvertiser(row, hasPaymentMethod);
    });
  }

  @Get('invoices')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({ summary: 'Advertising invoices, newest first.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listInvoices(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: AdInvoice[] }> {
    return { items: await this.advertisers.invoices(businessId) };
  }

  @Post('invoices/:invoiceId/pay')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING, SCOPE)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Pay a failed invoice on-session — the way out of past due.',
    description:
      'Answers the client secret to confirm with Stripe Elements when no saved card is named.',
  })
  @ApiOkResponse({ description: 'The payment attempt.' })
  async payInvoice(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() principal: Principal,
    @Req() request: AdsHttpRequest,
    @Body() body: AdPayInvoiceDto,
  ) {
    return answer(() =>
      this.invoices.payByHand(
        businessId,
        invoiceId,
        principal.id,
        request.geo?.country ?? null,
        body.paymentMethodId,
      ),
    );
  }

  /* ------------------------------------------------------------- campaigns */

  @Get('campaigns')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'This business’s campaigns and promotions.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: AdCampaign[] }> {
    return { items: (await this.campaigns.list(businessId)).map(toCampaign) };
  }

  @Post('campaigns')
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('ads.campaigns')
  @ApiOperation({
    summary: 'Draft an auction campaign (ADS-1).',
    description:
      'Saved as a draft; submitting it checks the budget bounds, the bid floor and billing.',
  })
  @ApiOkResponse({ description: 'The campaign.' })
  async create(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdCampaignWriteDto,
  ): Promise<AdCampaign> {
    const write = parseOrRefuse(AdCampaignWriteSchema, body);
    return answer(async () =>
      toCampaign(await this.campaigns.create(businessId, principal.id, write)),
    );
  }

  @Get('campaigns/:campaignId')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'One campaign.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async get(@Param() params: BusinessCampaignParamsDto): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(await this.campaigns.get(params.businessId, params.campaignId)),
    );
  }

  @Put('campaigns/:campaignId')
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('ads.campaigns')
  @ApiOperation({
    summary: 'Edit a campaign.',
    description:
      'A draft or rejected campaign changes freely; a submitted one keeps its reviewed creative and subject (`creative_locked`).',
  })
  @ApiOkResponse({ description: 'The campaign.' })
  async update(
    @Param() params: BusinessCampaignParamsDto,
    @CurrentUser() principal: Principal,
    @Body() body: AdCampaignWriteDto,
  ): Promise<AdCampaign> {
    const write = parseOrRefuse(AdCampaignWriteSchema, body);
    return answer(async () =>
      toCampaign(
        await this.campaigns.update(params.businessId, params.campaignId, principal.id, write),
      ),
    );
  }

  @Post('campaigns/:campaignId/submit')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('ads.campaigns')
  @ApiOperation({ summary: 'Submit a draft for review.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async submit(
    @Param() params: BusinessCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(await this.campaigns.submit(params.businessId, params.campaignId, principal.id)),
    );
  }

  @Post('campaigns/:campaignId/pause')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'Pause an auction campaign.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async pause(
    @Param() params: BusinessCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(await this.campaigns.pause(params.businessId, params.campaignId, principal.id)),
    );
  }

  @Post('campaigns/:campaignId/resume')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('ads.campaigns')
  @ApiOperation({ summary: 'Resume a paused campaign.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async resume(
    @Param() params: BusinessCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(await this.campaigns.resume(params.businessId, params.campaignId, principal.id)),
    );
  }

  @Post('campaigns/:campaignId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Cancel a campaign or promotion.',
    description:
      'A promotion cancelled before it went live is refunded in full; one already running is not (PRD §12 q515).',
  })
  @ApiOkResponse({ description: 'The campaign.' })
  async cancel(
    @Param() params: BusinessCampaignParamsDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdCampaign> {
    return answer(async () =>
      toCampaign(await this.campaigns.cancel(params.businessId, params.campaignId, principal.id)),
    );
  }

  @Get('campaigns/:campaignId/report')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Impressions, clicks, invalid clicks, spend, leads and conversions by day.',
  })
  @ApiOkResponse({ description: 'The report.' })
  async report(
    @Param() params: BusinessCampaignParamsDto,
    @Query() query: AdReportQueryDto,
  ): Promise<AdReport> {
    return answer(async () => {
      const campaign = await this.campaigns.get(params.businessId, params.campaignId);
      return this.stats.report(campaign, query.from, query.to);
    });
  }

  @Get('campaigns/:campaignId/review')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'What the reviewer decided about this campaign’s creative, and why (ADS-4).',
    description:
      'The rule a rejection names, beside the reviewer’s note. `reason` is null when nothing was rejected, or for a rejection made before reasons were kept.',
  })
  @ApiOkResponse({ description: '`{ reviewStatus, reason, note }`.' })
  async review(@Param() params: BusinessCampaignParamsDto): Promise<AdCampaignReview> {
    return answer(async () => {
      const campaign = await this.campaigns.get(params.businessId, params.campaignId);
      return {
        reviewStatus: campaign.reviewStatus,
        reason: campaign.reviewReason,
        note: campaign.reviewNote,
      };
    });
  }

  @Get('campaigns/:campaignId/suggestions')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Optimisation suggestions (feature map §26 “AI optimization”).',
    description:
      'Advice only; nothing is changed. Empty until an optimiser is configured (PRD §12 q517).',
  })
  @ApiOkResponse({ description: '`{ items }`.' })
  async suggestions(
    @Param() params: BusinessCampaignParamsDto,
  ): Promise<{ items: readonly AdSuggestion[] }> {
    return answer(async () => {
      const campaign = await this.campaigns.get(params.businessId, params.campaignId);
      const to = new Date().toISOString().slice(0, 10);
      const from = new Date(Date.now() - 13 * 86_400_000).toISOString().slice(0, 10);
      const recent = await this.stats.report(campaign, from, to);
      return { items: await this.optimizer.suggest(toCampaign(campaign), recent) };
    });
  }

  /* ------------------------------------------------------------ promotions */

  @Post('promotions')
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('ads.campaigns')
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Buy an Event Boost or Featured masonry placement (ADS-2).',
    description:
      'Priced for the business’s country; paid now. It is reviewed once paid and runs for the package’s days from approval.',
  })
  @ApiOkResponse({ description: 'The purchase: the campaign, the payment and its client secret.' })
  async buy(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: AdsHttpRequest,
    @Body() body: AdPromotionPurchaseDto,
  ): Promise<AdPromotionPurchaseResult> {
    const purchase = parseOrRefuse(AdPromotionPurchaseSchema, body);
    const header = request.headers?.['idempotency-key'];
    const key = Array.isArray(header) ? header[0] : header;
    return answer(() =>
      this.promotions.purchase({
        businessId,
        buyerId: principal.id,
        request: purchase,
        idempotencyKey: key === undefined ? undefined : `ad-promotion:${key}`,
      }),
    );
  }
}

/** Parse with the contracts schema; its cross-field rules answer as a 400 with the issues. */
export function parseOrRefuse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      message: parsed.error.issues[0]?.message ?? 'The request is not valid.',
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
