/**
 * Advertising for the Super Admin (P79; feature map §26 "Campaign mgmt, budget
 * limits, auction/ranking, moderation, tracking, billing", "Promotion
 * products, approval, ranking override"; §40 Advertising).
 *
 * The P55 split: every read asks `permission.ad.read` (non-mutating, so the
 * derived Read-only Auditor sees the console) and every decision
 * `permission.ad.manage`. Each decision is audited inside its own transaction
 * by the service that makes it.
 *
 * The auction's numbers are **explained, not edited, here** (the P74 rule):
 * `GET /admin/ads/rules` reports each `ads.*` key's resolved value or that it
 * is unset; the Central Settings editor (`ads.*`) and the fee-schedule console
 * (`ad_cpc`/`ad_cpm` floors and ceilings) remain where they are changed.
 */

import {
  BadRequestException,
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
  AdCreditGrantSchema,
  AdPackageWriteSchema,
  summariseAdRevenue,
  type AdCampaign,
  type AdCreditEntry,
  type AdCredits,
  type AdInvoicePage,
  type AdReport,
  type AdPackage,
  type AdRevenueSplitReport,
  type ConfigKey,
} from '@jeiger/contracts';

import { AuditService } from '../config/audit.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../config/config-store.types.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  AdminAdvertiserListQueryDto,
  AdminCampaignListQueryDto,
  AdminCreditGrantDto,
  AdminInvoiceListQueryDto,
  AdReportQueryDto,
  AdminCreditVoidDto,
  AdminNoteDto,
  AdminQualityDto,
  AdminReviewDto,
  AdPackageWriteDto,
  AdRevenueSplitQueryDto,
} from './ads.dto.js';
import { AdsRejectedError, answer } from './ads.errors.js';
import { AdsStore } from './ads.store.js';
import { toAdvertiser, toCampaign, toInvoice, toPackage } from './ads.views.js';
import { parseOrRefuse } from './business-ads.controller.js';
import { AdCreditService } from './billing/ad-credit.service.js';
import { CampaignService } from './campaigns/campaign.service.js';
import { AdCandidateCache } from './serving/ad-candidate.cache.js';
import { AdStatsService } from './stats/ad-stats.service.js';

const READ = 'permission.ad.read';
const MANAGE = 'permission.ad.manage';

/** Every `ads.*` key the rules panel explains. */
const EXPLAINED_KEYS = [
  'ads.weights',
  // TASK-315 · first or second price.
  'ads.auction_pricing',
  'ads.inventory',
  'ads.budget_limits',
  'ads.invalid_click_rules',
  'ads.attribution_window_hours',
  'ads.review_mode',
  // TASK-319 · the categories that may not advertise.
  'ads.restricted_category_ids',
  'ads.billing_cron',
  // TASK-318 · when a declined card is charged again.
  'ads.card_retry_days',
  'ads.flush_cron',
  'ads.cache_seconds',
  /*
   * P87e. Added at P87a with the organizer's Event Boost and left out of this
   * list, so the one key that bounds how many boosts a person may have in
   * flight was the one key the ads console could not explain. Found by
   * building the first caller of this route.
   */
  'ads.organizer_boosts_max',
] as const satisfies readonly ConfigKey[];

@ApiTags('admin-ads')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ads', version: '1' })
export class AdminAdsController {
  constructor(
    private readonly store: AdsStore,
    private readonly campaigns: CampaignService,
    private readonly candidates: AdCandidateCache,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly credits: AdCreditService,
    private readonly stats: AdStatsService,
  ) {}

  /* ------------------------------------------- TASK-320 · the console's reads */

  @Get('invoices')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Businesses’ advertising invoices, newest first.',
    description:
      'What each was charged is already net of any ad credit. An organization’s invoices are its contract’s.',
  })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async invoices(@Query() query: AdminInvoiceListQueryDto): Promise<AdInvoicePage> {
    const { rows, total } = await this.store.listInvoices({
      businessId: query.businessId,
      status: query.status,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
    return { items: rows.map(toInvoice), total };
  }

  @Get('campaigns/:campaignId/report')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'One campaign’s impressions, clicks, invalid clicks, spend and leads by day.',
    description: 'The report its advertiser reads, for any campaign.',
  })
  @ApiOkResponse({ description: 'The report.' })
  async report(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Query() query: AdReportQueryDto,
  ): Promise<AdReport> {
    return answer(async () => {
      const row = await this.store.findCampaign(campaignId);
      if (row === null) throw new AdsRejectedError('not_found', 'There is no such campaign.');
      return this.stats.report(row, query.from, query.to);
    });
  }

  @Post('campaigns/:campaignId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'End an auction campaign for good.',
    description:
      'Spend already accrued is still invoiced. A paid promotion is refused: rejecting it in review refunds it.',
  })
  @ApiOkResponse({ description: 'The campaign.' })
  async cancel(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdminNoteDto,
  ): Promise<AdCampaign> {
    return answer(async () => {
      const row = await this.campaigns.cancelByAdmin(campaignId, principal.id, body.note);
      this.candidates.invalidate();
      return toCampaign(row);
    });
  }

  /* ---------------------------------------------------------- ad credits */

  @Get('advertisers/:businessId/credits')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'An advertiser’s ad credits: what is left per currency, and every entry (ADS-4).',
  })
  @ApiOkResponse({ description: '`{ balances, entries }`.' })
  async creditsOf(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<AdCredits> {
    return this.credits.view(businessId);
  }

  @Post('advertisers/:businessId/credits')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Grant an advertiser a credit against its next auction spend.',
    description:
      'Advertising given back, never cash. The daily invoice run spends it on the auction part of the next invoice.',
  })
  @ApiOkResponse({ description: 'The entry written.' })
  async grantCredit(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdminCreditGrantDto,
  ): Promise<AdCreditEntry> {
    const grant = AdCreditGrantSchema.safeParse({
      amountMinor: body.amountMinor,
      currency: body.currency,
      source: body.source,
      reason: body.reason,
    });
    if (!grant.success) throw new BadRequestException(grant.error.issues[0]?.message);
    return answer(async () => this.credits.grant(businessId, grant.data, principal.id));
  }

  @Post('credits/:creditId/void')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Take back what is left of a credit granted in error.',
    description: 'What invoices already spent of it stays spent. Refused when nothing is left.',
  })
  @ApiOkResponse({ description: 'The entry written.' })
  async voidCredit(
    @Param('creditId', ParseUUIDPipe) creditId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdminCreditVoidDto,
  ): Promise<AdCreditEntry> {
    return answer(async () => this.credits.void(creditId, body.reason, principal.id));
  }

  /**
   * TASK-092h · `MON-5` (q512, q786). Advertising revenue by line and market:
   * paid invoices whose payment landed in the window, each split when it was
   * raised. Reporting only — each invoice was one charge, as it always was.
   */
  @Get('revenue-split')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'Paid advertising invoices split into CPC and CPM lines and by campaign market.',
    description:
      'An invoice’s split is apportioned from the spend each campaign accrued and frozen when it is raised; one raised before TASK-092h counts as `unsplit`. `market: null` is spend by campaigns confined to no region. Currencies are never added together.',
  })
  @ApiOkResponse({ description: '`AdRevenueSplitReportSchema`.' })
  async revenueSplit(@Query() query: AdRevenueSplitQueryDto): Promise<AdRevenueSplitReport> {
    const from = new Date(query.from);
    const to = new Date(query.to);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      currencies: summariseAdRevenue(await this.store.paidInvoicesBetween(from, to)),
    };
  }

  @Get('advertisers')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Advertisers and their billing standing.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async advertisers(@Query() query: AdminAdvertiserListQueryDto) {
    const { rows, total } = await this.store.listAdvertisers({
      status: query.status,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
    // The console shows standing, not cards: whether a card exists is the billing member's business.
    return { items: rows.map((row) => toAdvertiser(row, false)), total };
  }

  @Get('campaigns')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Campaigns and promotions; `status=in_review` is the review queue, oldest first.',
  })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async list(
    @Query() query: AdminCampaignListQueryDto,
  ): Promise<{ items: AdCampaign[]; total: number }> {
    const { rows, total } = await this.store.listCampaigns({
      status: query.status,
      kind: query.kind,
      businessId: query.businessId,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
    return { items: rows.map(toCampaign), total };
  }

  @Get('campaigns/:campaignId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One campaign and every status move it made.' })
  @ApiOkResponse({ description: '`{ campaign, transitions }`.' })
  async get(@Param('campaignId', ParseUUIDPipe) campaignId: string) {
    return answer(async () => {
      const row = await this.store.findCampaign(campaignId);
      if (row === null) throw new AdsRejectedError('not_found', 'There is no such campaign.');
      const transitions = await this.campaigns.transitions(campaignId);
      return {
        campaign: toCampaign(row),
        // TASK-319 · beside the campaign, never inside it (the phone parses that shape).
        reviewReason: row.reviewReason,
        transitions: transitions.map((entry) => ({
          from: entry.fromStatus,
          to: entry.toStatus,
          actorType: entry.actorType,
          actorId: entry.actorId,
          note: entry.note,
          at: entry.at.toISOString(),
        })),
      };
    });
  }

  @Post('campaigns/:campaignId/review')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Approve or reject a submitted campaign or paid promotion.',
    description: 'A rejection needs a note. A rejected paid promotion is refunded in full.',
  })
  @ApiOkResponse({ description: 'The campaign.' })
  async review(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdminReviewDto,
  ): Promise<AdCampaign> {
    return answer(async () => {
      const row = await this.campaigns.review(
        campaignId,
        principal.id,
        body.approve,
        body.note ?? null,
        new Date(),
        // TASK-319 · only a rejection has a reason.
        body.approve ? null : (body.reason ?? null),
      );
      this.candidates.invalidate();
      return toCampaign(row);
    });
  }

  @Post('campaigns/:campaignId/suspend')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({ summary: 'Stop a campaign from serving (policy, fraud).' })
  @ApiOkResponse({ description: 'The campaign.' })
  async suspend(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdminNoteDto,
  ): Promise<AdCampaign> {
    return answer(async () => {
      const row = await this.campaigns.suspend(campaignId, principal.id, body.note);
      this.candidates.invalidate();
      return toCampaign(row);
    });
  }

  @Post('campaigns/:campaignId/reinstate')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({ summary: 'Let a suspended campaign serve again.' })
  @ApiOkResponse({ description: 'The campaign.' })
  async reinstate(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdminNoteDto,
  ): Promise<AdCampaign> {
    return answer(async () => {
      const row = await this.campaigns.reinstate(campaignId, principal.id, body.note);
      this.candidates.invalidate();
      return toCampaign(row);
    });
  }

  @Put('campaigns/:campaignId/quality')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary:
      'Set a creative’s quality score — the auction’s “quality” term (feature map §26 “ranking override”).',
  })
  @ApiOkResponse({ description: 'The campaign.' })
  async quality(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdminQualityDto,
  ): Promise<AdCampaign> {
    return answer(async () => {
      const row = await this.campaigns.setQuality(campaignId, principal.id, body.quality);
      this.candidates.invalidate();
      return toCampaign(row);
    });
  }

  @Get('packages')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Promotion packages, active or not, with every price.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async packages(): Promise<{ items: AdPackage[] }> {
    return {
      items: (await this.store.listPackages(false)).map(({ row, prices }) =>
        toPackage(row, prices),
      ),
    };
  }

  @Post('packages')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Create a promotion package (Event Boost, Featured masonry placement).',
  })
  @ApiOkResponse({ description: 'The package.' })
  async createPackage(
    @CurrentUser() principal: Principal,
    @Body() body: AdPackageWriteDto,
  ): Promise<AdPackage> {
    return this.savePackage(null, principal.id, body);
  }

  @Put('packages/:packageId')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Change a package’s terms or prices.',
    description: 'A promotion already sold keeps the price and duration it was sold at.',
  })
  @ApiOkResponse({ description: 'The package.' })
  async updatePackage(
    @Param('packageId', ParseUUIDPipe) packageId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AdPackageWriteDto,
  ): Promise<AdPackage> {
    return this.savePackage(packageId, principal.id, body);
  }

  @Get('rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'The auction and inventory rules in force, explained.',
    description:
      'Each `ads.*` key’s resolved global value, or `unset` for a key with no default nobody has written. Edited in Central Settings.',
  })
  @ApiOkResponse({ description: '`{ keys }`.' })
  async rules(): Promise<{ keys: { key: string; value: unknown; unset: boolean }[] }> {
    const keys = await Promise.all(
      EXPLAINED_KEYS.map(async (key) => {
        try {
          return { key, value: await this.config.get(key), unset: false };
        } catch (error) {
          if (error instanceof ConfigValueUnavailableError)
            return { key, value: null, unset: true };
          throw error;
        }
      }),
    );
    return { keys };
  }

  /* ---------------------------------------------------------------- private */

  private async savePackage(
    packageId: string | null,
    actorId: string,
    body: AdPackageWriteDto,
  ): Promise<AdPackage> {
    const write = parseOrRefuse(AdPackageWriteSchema, body);
    return answer(async () => {
      const id = await this.store.transaction(async (manager) => {
        const before = packageId === null ? null : await this.store.findPackage(packageId, manager);
        if (packageId !== null && before === null) {
          throw new AdsRejectedError('not_found', 'There is no such package.');
        }
        const saved = await this.store
          .savePackage(manager, packageId, write, actorId)
          .catch((error: unknown) => {
            if ((error as { code?: unknown }).code === '23505') {
              throw new AdsRejectedError(
                'package_code_taken',
                `A package with the code "${write.code}" exists.`,
              );
            }
            throw error;
          });
        await this.audit.record(
          {
            actorId,
            action: packageId === null ? 'ads.package.create' : 'ads.package.update',
            entityType: 'ad_package',
            entityId: saved,
            before: before === null ? undefined : toPackage(before.row, before.prices),
            after: write,
          },
          manager,
        );
        return saved;
      });
      const found = await this.store.findPackage(id);
      if (found === null) throw new AdsRejectedError('not_found', 'There is no such package.');
      return toPackage(found.row, found.prices);
    });
  }
}
