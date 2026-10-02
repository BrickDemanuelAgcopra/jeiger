/**
 * `/api/v1/admin/finance` — feature map §28's last row, in full.
 *
 * > GMV, ticket/service-fee/subscription/ad revenue, refunds, chargebacks,
 * > failures, retries, coupons, taxes, credits, invoices (PDF), MRR/ARR,
 * > payouts, reconciliation, fraud alerts, webhook logs
 *
 * **Every route carries `@AdminOnly()` *and* names its permission**, which
 * `test/admin-routes.e2e.test.ts` sweeps the shipped router to prove. The reads
 * take `permission.analytics.view` rather than `permission.finance.manage`,
 * deliberately: a revenue dashboard is what an Analyst and the Read-only
 * Auditor are for, and `permission.finance.manage` is `mutating: true` — gating
 * the reads on it would put the whole console out of the auditor's reach, which
 * is the opposite of what an auditor is.
 *
 * The one write here — issuing a refund — takes `permission.refund.issue`, the
 * catalogue's own separate permission for exactly this.
 *
 * **No `@Requires()`.** PDD §6's `can()` gates *user* capabilities; the admin
 * surface is gated by internal RBAC instead.
 *
 * ## An invoice PDF is served as a signed URL, never proxied
 *
 * The archived document lives in the private bucket. The console gets a
 * short-lived signed URL rather than the bytes, so a large PDF does not pass
 * through the API process — the same rule every other media read in this
 * repository follows.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  FORECAST_HISTORY_MONTHS,
  FORECAST_HORIZON_MONTHS,
  monthsBetween,
  utcMonthOf,
  type CohortLtvReport,
  type RevenueForecastReport,
  type UnitEconomicsReport,
} from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { StorageService } from '../../../infra/storage/storage.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { ConnectStore, toPayoutAccount } from '../connect/connect.store.js';
import {
  AdFreeConversionReportResponse,
  AdminRefundDto,
  CohortQueryDto,
  ForecastQueryDto,
  AttributionCoverageResponse,
  FailureSummaryResponse,
  FinanceWindowQueryDto,
  PayoutListResponse,
  ReconciliationResponse,
  RecurringRevenueListResponse,
  RevenueQueryDto,
  RevenueResponse,
  TaxCreditResponse,
  TransactionIdParamDto,
  WebhookEventListResponse,
  WebhookLogQueryDto,
} from '../dto/admin-commerce.dto.js';
import {
  InvoiceListResponse,
  PayoutAccountResponse,
  TransactionResponse,
} from '../dto/commerce.dto.js';
import { InvoiceStore, toInvoice } from '../invoices/invoice.store.js';
import { minorUnits } from '../entities/transaction.entity.js';
import { RefundRejectedError, RefundService } from '../refunds/refund.service.js';
import { LifetimePurchaseService } from '../subscriptions/lifetime-purchase.service.js';
import { CoinPurchaseService } from '../coins/coin-purchase.service.js';
import { SubscriptionAttributionService } from '../subscriptions/subscription-attribution.service.js';
import { FinanceAnalyticsService } from './finance-analytics.service.js';
import { FinanceReadModelService } from './finance-read-model.service.js';

/** TASK-092h · how many cohorts one LTV read carries. */
const MAX_COHORTS = 24;

/** How long an invoice download link lives. Long enough to click, short enough to expire. */
const INVOICE_URL_TTL_SECONDS = 300;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/finance', version: '1' })
export class AdminFinanceController {
  constructor(
    private readonly finance: FinanceReadModelService,
    private readonly invoices: InvoiceStore,
    private readonly connect: ConnectStore,
    private readonly refunds: RefundService,
    private readonly storage: StorageService,
    private readonly lifetime: LifetimePurchaseService,
    private readonly checkouts: SubscriptionAttributionService,
    private readonly analytics: FinanceAnalyticsService,
    private readonly coins: CoinPurchaseService,
  ) {}

  @Get('revenue')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'GMV and net revenue over a window, sliced by one dimension.',
    description:
      'Both numbers are returned on every row: `gross` is everything that moved through JEIGER, `net` is what JEIGER retained. Refunds and chargebacks are reported separately rather than netted off, so a past window’s GMV does not change.',
  })
  @ApiOkResponse({ type: RevenueResponse })
  async revenue(@Query() query: RevenueQueryDto): Promise<RevenueResponse> {
    const items = await this.finance.revenue(query.dimension, {
      from: new Date(query.from),
      to: new Date(query.to),
    });
    return { items: items as unknown as RevenueResponse['items'] };
  }

  @Get('attribution')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'How much of the ledger is attributed, by transaction type and missing dimension.',
    description:
      'P92a · `MON-5`. A row is attributed when it carries every dimension its type requires (`attributionGapsOf`): a sale needs stream, region and surface, plus the plan in force when an account paid; a payout or adjustment needs stream and region only when it earned a fee. `partner` is never required. Every status counts.',
  })
  @ApiOkResponse({ type: AttributionCoverageResponse })
  async attribution(@Query() query: FinanceWindowQueryDto): Promise<AttributionCoverageResponse> {
    return this.finance.attribution({ from: new Date(query.from), to: new Date(query.to) });
  }

  @Get('ad-free-conversions')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'Ad-free upgrades credited to the "remove ads" prompt that sold them, per placement.',
    description:
      'TASK-092g · feature map §39 "conversion analytics (ad impression → upgrade)". Conversions are succeeded subscription charges carrying a prompt (a web subscription’s first charge, a lifetime sale) created in the window; impressions are the placement’s served impressions on the UTC days the window touches (campaign-local days, q709). `rate` is `null` where nothing was served.',
  })
  @ApiOkResponse({ type: AdFreeConversionReportResponse })
  async adFreeConversions(
    @Query() query: FinanceWindowQueryDto,
  ): Promise<AdFreeConversionReportResponse> {
    return this.checkouts.conversions({ from: new Date(query.from), to: new Date(query.to) });
  }

  @Get('unit-economics')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'ARPU and ARPPU per currency over a window.',
    description:
      'TASK-092h · `MON-5`. Revenue is gross (what payers paid) and net (the platform’s fee) on sales — not reversals, in a status that took money. ARPU divides by the distinct active accounts over the window’s UTC days and is `null` when they cannot be counted (a window older than 31 days); ARPPU divides by the accounts that paid. Currencies are never added together.',
  })
  @ApiOkResponse({ description: '`UnitEconomicsReportSchema`.' })
  async unitEconomics(@Query() query: FinanceWindowQueryDto): Promise<UnitEconomicsReport> {
    return this.analytics.unitEconomics({ from: new Date(query.from), to: new Date(query.to) });
  }

  @Get('cohorts')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'Cohort LTV: cumulative revenue per payer, by the month of their first sale.',
    description:
      'TASK-092h · `MON-5`. A payer’s cohort is the UTC month of their first sale in that currency; lapsed payers stay in the cohort’s size. Month 0 is the cohort’s own.',
  })
  @ApiOkResponse({ description: '`CohortLtvReportSchema`.' })
  async cohorts(@Query() query: CohortQueryDto): Promise<CohortLtvReport> {
    const asOf = query.asOf ?? utcMonthOf(new Date());
    if (query.from > query.to || monthsBetween(query.from, query.to) >= MAX_COHORTS) {
      throw new ValidationFailedException([
        {
          path: 'to',
          code: 'cohort_range',
          message: `Choose between 1 and ${MAX_COHORTS} cohort months, from before to.`,
        },
      ]);
    }
    if (query.to > asOf) {
      throw new ValidationFailedException([
        {
          path: 'asOf',
          code: 'cohort_as_of',
          message: 'LTV is accumulated up to a month no earlier than the last cohort.',
        },
      ]);
    }
    return this.analytics.cohorts({ fromCohort: query.from, toCohort: query.to, asOf });
  }

  @Get('forecast')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'A linear-trend forecast of monthly net revenue per currency.',
    description:
      'TASK-092h · `MON-5`. An ordinary least-squares line through the last `months` complete UTC months, extended `horizon` months and never below zero. `projection` is `null` below three months. It knows nothing of seasonality, prices or launches.',
  })
  @ApiOkResponse({ description: '`RevenueForecastReportSchema`.' })
  async forecast(@Query() query: ForecastQueryDto): Promise<RevenueForecastReport> {
    return this.analytics.forecast({
      months: query.months ?? FORECAST_HISTORY_MONTHS.default,
      horizon: query.horizon ?? FORECAST_HORIZON_MONTHS.default,
    });
  }

  @Get('mrr')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'MRR and ARR, normalised to a month.',
    description:
      'Weekly plans count 52/12 of their price and annual plans a twelfth. Lifetime plans count zero — they are not recurring revenue, and counting them would inflate the figure permanently.',
  })
  @ApiOkResponse({ type: RecurringRevenueListResponse })
  async mrr(): Promise<RecurringRevenueListResponse> {
    const items = await this.finance.recurringRevenue();
    return { items: items as unknown as RecurringRevenueListResponse['items'] };
  }

  @Get('failures')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({ summary: 'Failed charges in the window, and the recovery attempts outstanding.' })
  @ApiOkResponse({ type: FailureSummaryResponse })
  failures(@Query() query: FinanceWindowQueryDto): Promise<FailureSummaryResponse> {
    return this.finance.failures({ from: new Date(query.from), to: new Date(query.to) });
  }

  @Get('tax')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({ summary: 'Tax charged and customer credits applied, over a window.' })
  @ApiOkResponse({ type: TaxCreditResponse })
  tax(@Query() query: FinanceWindowQueryDto): Promise<TaxCreditResponse> {
    return this.finance.taxAndCredits({ from: new Date(query.from), to: new Date(query.to) });
  }

  @Get('reconciliation')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Is the ledger internally consistent?',
    description:
      'Every count is zero on a healthy deployment. This is not a Stripe balance comparison — that needs the live API and belongs to the nightly job.',
  })
  @ApiOkResponse({ type: ReconciliationResponse })
  reconcile(@Query() query: FinanceWindowQueryDto): Promise<ReconciliationResponse> {
    return this.finance.reconcile({ from: new Date(query.from), to: new Date(query.to) });
  }

  @Get('webhooks')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'The webhook delivery log.',
    description:
      'One row per provider event id. A `duplicate` row is a replay that was recognised and changed nothing; a `failed` row is work somebody has to redrive.',
  })
  @ApiOkResponse({ type: WebhookEventListResponse })
  async webhooks(@Query() query: WebhookLogQueryDto): Promise<WebhookEventListResponse> {
    const rows = await this.finance.webhookLog(query.status, query.limit ?? 200);
    return { items: rows.map(toWebhookResponse) };
  }

  @Get('fraud-alerts')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Stripe Radar warnings and manual reviews.',
    description:
      'A read model over the verified webhook payloads rather than a table of its own — the payload is already stored, and a copy would be a second thing to keep in step.',
  })
  @ApiOkResponse({ type: WebhookEventListResponse })
  async fraudAlerts(): Promise<WebhookEventListResponse> {
    const rows = await this.finance.fraudAlerts();
    return { items: rows.map(toWebhookResponse) };
  }

  @Get('payouts')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({ summary: 'Connect payouts, newest first.' })
  @ApiOkResponse({ type: PayoutListResponse })
  async payouts(@Query('payoutAccountId') payoutAccountId?: string): Promise<PayoutListResponse> {
    const rows = await this.connect.listPayouts(payoutAccountId);
    return {
      items: rows.map((row) => ({
        id: row.id,
        payoutAccountId: row.payoutAccountId,
        amount: minorUnits(row.amount) ?? 0,
        currency: row.currency,
        status: row.status,
        arrivalDate: row.arrivalDate?.toISOString() ?? null,
        failureCode: row.failureCode,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  @Get('payout-accounts')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({ summary: 'Every connected payout account.' })
  @ApiOkResponse({ type: [PayoutAccountResponse] })
  async payoutAccounts(): Promise<{ items: PayoutAccountResponse[] }> {
    const items = (await this.connect.list()).map(toPayoutAccount);
    return { items: items as unknown as PayoutAccountResponse[] };
  }

  @Get('invoices')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Invoices, with a signed URL for each archived PDF.',
    description:
      'The document is Stripe’s, archived into the private bucket by a worker. JEIGER does not render its own: a second document for one transaction is a record that can disagree with the first.',
  })
  @ApiOkResponse({ type: InvoiceListResponse })
  async invoiceList(): Promise<InvoiceListResponse> {
    const rows = await this.invoices.list();
    const items = await Promise.all(
      rows.map(async (row) => {
        const invoice = toInvoice(row);
        const pdfUrl =
          row.pdfObjectKey === null
            ? null
            : await this.storage.signedGetUrl('private', row.pdfObjectKey, INVOICE_URL_TTL_SECONDS);
        return Object.assign(invoice, { pdfUrl });
      }),
    );
    return { items: items as unknown as InvoiceListResponse['items'] };
  }

  /**
   * The one write on this console.
   *
   * `permission.refund.issue` — the catalogue's own permission for it, separate
   * from `permission.finance.manage` because returning money is a different
   * decision from configuring a fee schedule. `enforceWindow: false`: a
   * statutory or goodwill refund is precisely the case
   * `billing.refund_window_days` gets in the way of, and that key bounds the
   * self-service path only.
   */
  @Post('transactions/:id/refund')
  @RequiresPermission('permission.refund.issue')
  @ApiOperation({ summary: 'Refund a transaction, in whole or in part.' })
  @ApiCreatedResponse({ type: TransactionResponse })
  async refund(
    @CurrentUser() principal: Principal,
    @Param() params: TransactionIdParamDto,
    @Body() body: AdminRefundDto,
  ): Promise<TransactionResponse> {
    try {
      const refund = await this.refunds.refund({
        transactionId: params.id,
        actorId: principal.id,
        ...(body.amount == null ? {} : { amount: body.amount }),
        ...(body.reason === undefined ? {} : { reason: body.reason }),
        surface: 'admin',
        enforceWindow: false,
      });
      // TASK-092b: a refund of a lifetime purchase ends the plan per
      // `billing.lifetime_refund_policy`; a no-op for every other charge.
      await this.lifetime.reconcile(params.id);
      // P102b: a refund of a coin purchase takes back the coins it paid for.
      await this.coins.reconcile(params.id);
      return refund as unknown as TransactionResponse;
    } catch (error) {
      throw mapRefundError(error);
    }
  }
}

/** The stored row as the console renders it. The payload is deliberately not included. */
function toWebhookResponse(row: {
  id: string;
  provider: string;
  eventId: string;
  type: string;
  status: string;
  attempts: number;
  error: string | null;
  receivedAt: Date;
  processedAt: Date | null;
}): WebhookEventListResponse['items'][number] {
  return {
    id: row.id,
    provider: row.provider,
    eventId: row.eventId,
    type: row.type,
    status: row.status as WebhookEventListResponse['items'][number]['status'],
    attempts: row.attempts,
    error: row.error,
    receivedAt: row.receivedAt.toISOString(),
    processedAt: row.processedAt?.toISOString() ?? null,
  };
}

/** Each refusal maps to the status the console can act on. */
export function mapRefundError(error: unknown): unknown {
  if (!(error instanceof RefundRejectedError)) return error;
  switch (error.reason) {
    case 'not_found':
      return new NotFoundException(error.message);
    case 'not_configured':
      return new ServiceUnavailableException(error.message);
    case 'not_refundable':
      return new ConflictException({ message: error.message, reason: error.reason });
    default:
      return new BadRequestException({ message: error.message, reason: error.reason });
  }
}
