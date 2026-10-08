/* oxlint-disable no-await-in-loop -- `recurringRevenue` resolves one plan price
   per live subscription, and the plan lookup is a small cached read. Running
   them concurrently would open a connection per subscriber on a console query
   nobody is waiting on a millisecond for. P89's roll-ups replace this loop when
   the subscriber count makes it matter. */
/**
 * The Super Admin finance console (feature map §28, last row; `MON-5`).
 *
 * > GMV, ticket/service-fee/subscription/ad revenue, refunds, chargebacks,
 * > failures, retries, coupons, taxes, credits, invoices (PDF), MRR/ARR,
 * > payouts, reconciliation, fraud alerts, webhook logs
 *
 * Every one of those is answered here, and all but three from `transactions`
 * alone — which is the argument for having one ledger rather than seven tables
 * that each nearly are one.
 *
 * ## GMV and net are different numbers and both are reported
 *
 * Feature map §39: "GMV vs net revenue split (e.g., dues processing charge vs
 * platform retained fee)". `gross` is the sum of `amount` — everything that
 * moved through JEIGER. `net` is the sum of `fee_amount` — what JEIGER kept.
 * Reporting one as the other is the single most common way a marketplace
 * overstates its revenue, so the read model returns both on every row and never
 * a single "revenue" figure.
 *
 * ## Reversals are counted separately, not netted off
 *
 * A refund does not reduce `gross`; it appears as `refunded`. Netting would
 * make a month's GMV change retroactively every time somebody refunded, and the
 * question "how much did we transact in March" has one answer that does not
 * move. The console subtracts if it wants to show a net.
 *
 * ## These are queries, not roll-ups
 *
 * `MON-5`'s dashboards, cohort LTV and forecasting are P89 (`analytics`), which
 * owns the aggregation pipeline and the Cassandra time series. What this module
 * owes is the *authoritative* answer over its own table for an operator looking
 * at a window — correct on the first read, no lag, no rebuild. The
 * `transactions_reporting_idx` on `(created_at DESC, status)` is what keeps
 * that honest; a deployment large enough for these to hurt has outgrown the
 * console and wants P89's roll-ups.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  FRAUD_ALERT_EVENT_PREFIXES,
  attributionCoverageOf,
  ledgerViolations,
  monthlyAmountOf,
  type AttributionCoverage,
  type ReconciliationReport,
  type RecurringRevenue,
  type RevenueBucket,
  type RevenueDimension,
  type TransactionType,
  type WebhookStatus,
} from '@jeiger/contracts';

import {
  PLAN_PRICING,
  type PlanPricingPort,
} from '../../entitlement/subscriptions/plan-pricing.port.js';
import { Inject } from '@nestjs/common';
import { TransactionRow, minorUnits } from '../entities/transaction.entity.js';
import { InvoiceStore } from '../invoices/invoice.store.js';
import { toContract } from '../ledger/ledger.store.js';
import { SubscriptionStore } from '../subscriptions/subscription.store.js';
import { WebhookLogStore } from '../webhooks/webhook-log.store.js';

/** The window every finance query takes. */
export interface FinanceWindow {
  readonly from: Date;
  readonly to: Date;
}

/** The `transactions` column each `MON-5` dimension groups by. Never interpolated blindly. */
const DIMENSION_COLUMN: Readonly<Record<RevenueDimension, string>> = {
  stream: 't.stream',
  region: 't.region',
  plan: 't.plan_id',
  surface: 't.surface',
  type: 't.type',
  // P92a · the fifth attribution dimension.
  partner: 't.partner_id',
  // TASK-107b · cross-brand reporting (ADR-170 §5).
  brand: 't.brand_id',
};

/**
 * What a `NULL` reads as in a breakdown. For four dimensions a missing value is
 * a gap; for `partner` it is the ordinary case — no partner priced the row.
 */
const NULL_KEY: Readonly<Record<RevenueDimension, string>> = {
  stream: 'unattributed',
  region: 'unattributed',
  plan: 'unattributed',
  surface: 'unattributed',
  type: 'unattributed',
  partner: 'none',
  brand: 'core',
};

/** One shape of row, counted — the input `attributionCoverageOf` sums. */
interface RawAttributionRow {
  type: TransactionType;
  fee_amount: string;
  payer_id: string | null;
  stream: string | null;
  region: string | null;
  plan_id: string | null;
  surface: string | null;
  count: number;
}

@Injectable()
export class FinanceReadModelService {
  constructor(
    @InjectRepository(TransactionRow) private readonly transactions: Repository<TransactionRow>,
    private readonly invoices: InvoiceStore,
    private readonly subscriptions: SubscriptionStore,
    private readonly webhooks: WebhookLogStore,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
  ) {}

  /**
   * `MON-5`'s "revenue by stream/region/plan/surface", plus GMV.
   *
   * One query with conditional aggregates rather than four, because the console
   * shows gross, net, refunds and chargebacks side by side and four round trips
   * would have four different ideas of "now".
   *
   * The `GROUP BY` column comes from {@link DIMENSION_COLUMN}, a closed map —
   * the dimension is never interpolated from the request, which is what keeps
   * this parameterised in the sense CLAUDE.md means.
   */
  async revenue(
    dimension: RevenueDimension,
    window: FinanceWindow,
    only: { readonly brandId?: string } = {},
  ): Promise<RevenueBucket[]> {
    const column = DIMENSION_COLUMN[dimension];

    const query = this.transactions
      .createQueryBuilder('t')
      .select(`COALESCE(${column}::text, '${NULL_KEY[dimension]}')`, 'key')
      .addSelect('t.currency', 'currency')
      // Gross and net count only movements that are *not* reversals: a refund
      // row's `amount` is money going the other way and adding it to GMV would
      // double-count the original.
      .addSelect(
        `COALESCE(SUM(CASE WHEN t.type NOT IN ('refund','chargeback') AND t.status IN ('succeeded','partially_refunded','refunded') THEN t.amount ELSE 0 END), 0)::bigint`,
        'gross',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN t.type NOT IN ('refund','chargeback') AND t.status IN ('succeeded','partially_refunded','refunded') THEN t.fee_amount ELSE 0 END), 0)::bigint`,
        'net',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN t.type = 'refund' AND t.status = 'succeeded' THEN t.amount ELSE 0 END), 0)::bigint`,
        'refunded',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN t.type = 'chargeback' AND t.status = 'succeeded' THEN t.amount ELSE 0 END), 0)::bigint`,
        'chargedBack',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN t.type NOT IN ('refund','chargeback') THEN t.tax_amount ELSE 0 END), 0)::bigint`,
        'tax',
      )
      .addSelect('COUNT(*)::int', 'count')
      .where('t.created_at >= :from AND t.created_at < :to', window);
    // TASK-107b · one brand's own rows — a reversal carries its parent's brand,
    // so the brand's refunds come with it.
    if (only.brandId !== undefined)
      query.andWhere('t.brand_id = :brandId', { brandId: only.brandId });
    const rows = (await query
      .groupBy(column)
      .addGroupBy('t.currency')
      .orderBy('gross', 'DESC')
      .getRawMany()) as RawRevenueRow[];

    return rows.map((row) => ({
      key: row.key,
      currency: row.currency,
      gross: minorUnits(row.gross) ?? 0,
      net: minorUnits(row.net) ?? 0,
      refunded: minorUnits(row.refunded) ?? 0,
      chargedBack: minorUnits(row.chargedBack) ?? 0,
      tax: minorUnits(row.tax) ?? 0,
      count: row.count,
    }));
  }

  /**
   * P92a · `MON-5`: how much of the window's ledger is attributed, by type and
   * missing dimension (`GET /admin/finance/attribution`).
   *
   * The SQL only reduces each row to its *shape* — which dimensions are present,
   * whether it earned a fee, whether an account paid — and counts identical
   * shapes; the rule itself is `attributionCoverageOf`, the same function the
   * ledger asks on every write, so the report and the counter cannot disagree.
   * Every status counts: a failed attempt is a movement the console splits too.
   */
  async attribution(window: FinanceWindow): Promise<AttributionCoverage> {
    const rows = await this.transactions.manager.query<RawAttributionRow[]>(
      `SELECT type,
              CASE WHEN fee_amount > 0 THEN '1' ELSE '0' END AS fee_amount,
              CASE WHEN payer_id IS NULL THEN NULL ELSE 'x' END AS payer_id,
              CASE WHEN stream IS NULL THEN NULL ELSE 'x' END AS stream,
              CASE WHEN region IS NULL THEN NULL ELSE 'x' END AS region,
              CASE WHEN plan_id IS NULL THEN NULL ELSE 'x' END AS plan_id,
              CASE WHEN surface IS NULL THEN NULL ELSE 'x' END AS surface,
              COUNT(*)::int AS count
         FROM transactions
        WHERE created_at >= $1 AND created_at < $2
        GROUP BY 1, 2, 3, 4, 5, 6, 7`,
      [window.from, window.to],
    );
    const coverage = attributionCoverageOf(
      rows.map((row) => ({
        type: row.type,
        feeAmount: Number(row.fee_amount),
        payerId: row.payer_id,
        stream: row.stream,
        region: row.region,
        planId: row.plan_id,
        surface: row.surface,
        count: row.count,
      })),
    );
    return { from: window.from.toISOString(), to: window.to.toISOString(), ...coverage };
  }

  /**
   * Feature map §28's "failures, retries".
   *
   * Failures are `transactions` in `failed` — one row per attempt, which is why
   * `failed` is terminal in the state machine. Retries are the dunning attempts
   * currently outstanding, which is a different question from "how many
   * failures" and is what tells an operator whether recovery is working.
   */
  async failures(window: FinanceWindow): Promise<{
    readonly failed: number;
    readonly failedAmount: number;
    readonly retriesScheduled: number;
  }> {
    const row = (await this.transactions
      .createQueryBuilder('t')
      .select('COUNT(*)::int', 'failed')
      .addSelect('COALESCE(SUM(t.amount), 0)::bigint', 'amount')
      .where('t.created_at >= :from AND t.created_at < :to', window)
      .andWhere(`t.status = 'failed'`)
      .getRawOne()) as { failed: number; amount: string } | undefined;

    return {
      failed: row?.failed ?? 0,
      failedAmount: minorUnits(row?.amount ?? '0') ?? 0,
      // A count, not the length of a capped page: "how many recoveries are
      // outstanding" is the number that tells an operator whether recovery is
      // working, and a page limit would silently cap it.
      retriesScheduled: await this.subscriptions.countDueForRetry(),
    };
  }

  /**
   * Feature map §28's "MRR/ARR".
   *
   * Normalised to a month, because MRR is a *rate* and mixing cadences without
   * normalising makes a January of annual renewals look like a twelve-fold
   * month. `lifetime` plans contribute **nothing**: they are not recurring
   * revenue by definition, and `PLAN-1`'s lifetime tier would otherwise inflate
   * the figure permanently. A lifetime sale appears in `gross` on the day it
   * happens, like any other one-off.
   *
   * Only entitling subscriptions are counted — `trialing`, `active`, `grace`.
   * A trial counts because it will bill unless it is cancelled, which is the
   * convention every SaaS metric uses; a `past_due` one does not, because by
   * then a payment has already failed.
   */
  async recurringRevenue(): Promise<RecurringRevenue[]> {
    const live = await this.subscriptions.listLive();
    const byCurrency = new Map<string, { mrr: number; count: number }>();

    for (const row of live) {
      const plan = await this.pricing.priceFor(row.planId);
      if (plan === null) continue;

      // TASK-092f · a free-granted row bills nothing; it is still a subscription.
      const monthly = row.freeGrant === null ? monthlyAmountOf(plan.amount, plan.interval) : 0;
      if (monthly === null) continue;

      const bucket = byCurrency.get(plan.currency) ?? { mrr: 0, count: 0 };
      // TASK-092f · a per-group plan's price is per unit.
      bucket.mrr += monthly * row.quantity;
      bucket.count += 1;
      byCurrency.set(plan.currency, bucket);
    }

    return [...byCurrency.entries()].map(([currency, bucket]) => ({
      currency: currency as RecurringRevenue['currency'],
      mrr: bucket.mrr,
      arr: bucket.mrr * 12,
      subscriptions: bucket.count,
    }));
  }

  /** Feature map §28's "taxes" and "credits", off the invoices. */
  taxAndCredits(window: FinanceWindow) {
    return this.invoices.totals(window.from, window.to);
  }

  /** Feature map §28's "webhook logs". */
  webhookLog(status?: WebhookStatus, limit = 200) {
    return this.webhooks.list({ ...(status === undefined ? {} : { status }), limit });
  }

  /** Feature map §28's "fraud alerts" — a read model over the verified Radar payloads. */
  fraudAlerts(limit = 100) {
    return this.webhooks.fraudAlerts(FRAUD_ALERT_EVENT_PREFIXES, limit);
  }

  /**
   * Feature map §28's "reconciliation".
   *
   * Not a Stripe balance comparison — that needs the live API and belongs to
   * P92's nightly job. What this answers is the question an operator asks
   * first: *is the ledger internally consistent?* Every count here is a thing
   * somebody has to act on, and each is zero on a healthy deployment.
   */
  async reconcile(window: FinanceWindow, stuckAfterMinutes = 60): Promise<ReconciliationReport> {
    const rows = await this.transactions
      .createQueryBuilder('t')
      .where('t.created_at >= :from AND t.created_at < :to', window)
      .getMany();

    const parents = rows.map(toContract);
    const childrenByParent = new Map<string, ReturnType<typeof toContract>[]>();
    for (const row of parents) {
      if (row.parentTransactionId === null) continue;
      const list = childrenByParent.get(row.parentTransactionId) ?? [];
      list.push(row);
      childrenByParent.set(row.parentTransactionId, list);
    }

    let violations = 0;
    let missingProviderRef = 0;
    const stuckBefore = new Date(Date.now() - stuckAfterMinutes * 60 * 1_000);
    let stuckPending = 0;

    for (const row of parents) {
      if (ledgerViolations(row, childrenByParent.get(row.id) ?? []).length > 0) violations += 1;
      if (row.status === 'pending' && Date.parse(row.createdAt) < stuckBefore.getTime()) {
        stuckPending += 1;
      }
      if (row.status === 'succeeded' && row.provider !== 'internal' && row.providerRef === null) {
        missingProviderRef += 1;
      }
    }

    const orphanDisputes = (await this.transactions.manager
      .createQueryBuilder()
      .select('COUNT(*)::int', 'count')
      .from('disputes', 'd')
      .where('d.transaction_id IS NULL')
      .andWhere('d.created_at >= :from AND d.created_at < :to', window)
      .getRawOne()) as { count: number } | undefined;

    return {
      windowStart: window.from.toISOString(),
      windowEnd: window.to.toISOString(),
      violations,
      stuckPending,
      missingProviderRef,
      orphanDisputes: orphanDisputes?.count ?? 0,
      failedWebhooks: await this.webhooks.countFailed(window.from),
    };
  }
}

/** The raw shape of a revenue row, so the mapping is typed rather than cast twice. */
interface RawRevenueRow {
  readonly key: string;
  readonly currency: RevenueBucket['currency'];
  readonly gross: string;
  readonly net: string;
  readonly refunded: string;
  readonly chargedBack: string;
  readonly tax: string;
  readonly count: number;
}

/**
 * One subscription's contribution to MRR — the duration catalogue's own rule
 * (`@jeiger/contracts` `monthlyAmountOf`, TASK-092b), re-exported under the name
 * the read models already import.
 */
export { monthlyAmountOf };
