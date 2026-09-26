/**
 * `commerce`'s figures for `MON-5` and §34's revenue (P89 · `ANA-1`, `CS-9`):
 * gross volume, platform revenue and refunds by stream, region, plan and
 * surface; gifts sold and their value per business; subscriptions started,
 * cancelled and live at the end of the day with the MRR they carry; consumables
 * bought.
 *
 * ## The ledger's own arithmetic
 *
 * Gross and net are `FinanceReadModelService.revenue`'s definitions, applied
 * per day: movements that are not reversals and succeeded (or were later
 * refunded), `amount` for gross and `fee_amount` for what JEIGER kept; a refund
 * is its own succeeded `refund` row. So a day on this dashboard and the same
 * window on Money ▸ Revenue add up to the same number. Currencies are never
 * summed together.
 *
 * ## MRR as of the end of a day
 *
 * `GET /admin/finance/mrr` is live — it prices every subscription entitling
 * *now*. A nightly pass recomputing last Tuesday cannot use "now", or every
 * recomputed day would carry today's figure. So a subscription is live at the
 * end of a day when it was created by then and is either still entitling, or
 * ended only after that day (`cancelled_at`, else the period it ran to). A
 * subscription that is `past_due` today is not counted on any day, the finance
 * console's rule; that understates a past day on which it was still paid up,
 * and is recorded rather than reconstructed (PRD §12 q716). Each is priced at
 * its plan's **current** base price through `PLAN_PRICING` and normalised to a
 * month with the finance console's own `monthlyAmountOf`; a lifetime plan
 * carries no MRR.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  analyticsFactsOf,
  regionOrNull,
  type AnalyticsFactDraft,
  type AnalyticsSourceRow,
} from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';
import {
  PLAN_PRICING,
  type PlanPricingPort,
} from '../../entitlement/subscriptions/plan-pricing.port.js';
import { monthlyAmountOf } from '../finance/finance-read-model.service.js';

interface RevenueRow {
  stream: string | null;
  region: string | null;
  plan_id: string | null;
  surface: string | null;
  currency: string;
  gross: string;
  net: string;
  refunded: string;
}

interface PlanCountRow {
  plan_id: string;
  value: string;
}

/** TASK-092f · a live row per plan also carries the units it bills (a per-group plan's groups). */
interface LivePlanRow extends PlanCountRow {
  /** Σ `quantity` over rows with no free grant — what the plan's price is multiplied by. */
  units: string;
}

/** Statuses a subscription entitles in; a row in one of these today is live on every day since it began. */
const ENTITLING = `('trialing', 'active', 'grace')`;
/** Statuses a subscription ends in; it was live on every day before it ended. */
const ENDED = `('cancelled', 'expired')`;

const perPlan = (rows: readonly PlanCountRow[]): AnalyticsSourceRow[] =>
  rows.map((row) => ({ dims: { plan: row.plan_id }, value: row.value }));

@Injectable()
export class CommerceAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'commerce',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const window = [from, until];
    const [revenue, gifts, started, cancelled, live, consumables] = await Promise.all([
      this.dataSource.query<RevenueRow[]>(
        `SELECT stream, region, plan_id, surface, currency,
                COALESCE(SUM(amount) FILTER (WHERE type NOT IN ('refund', 'chargeback')
                  AND status IN ('succeeded', 'partially_refunded', 'refunded')), 0) AS gross,
                COALESCE(SUM(fee_amount) FILTER (WHERE type NOT IN ('refund', 'chargeback')
                  AND status IN ('succeeded', 'partially_refunded', 'refunded')), 0) AS net,
                COALESCE(SUM(amount) FILTER (WHERE type = 'refund' AND status = 'succeeded'), 0) AS refunded
           FROM transactions
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY stream, region, plan_id, surface, currency`,
        window,
      ),
      this.dataSource.query<
        { business_id: string; currency: string; value: string; gmv: string }[]
      >(
        `SELECT business_id, currency, count(*) AS value, SUM(price_amount) AS gmv
           FROM gifts
          WHERE activated_at >= $1 AND activated_at < $2
          GROUP BY business_id, currency`,
        window,
      ),
      this.dataSource.query<PlanCountRow[]>(
        `SELECT plan_id, count(*) AS value FROM billing_subscriptions
          WHERE created_at >= $1 AND created_at < $2 GROUP BY plan_id`,
        window,
      ),
      this.dataSource.query<PlanCountRow[]>(
        `SELECT plan_id, count(*) AS value FROM billing_subscriptions
          WHERE cancelled_at >= $1 AND cancelled_at < $2 GROUP BY plan_id`,
        window,
      ),
      this.dataSource.query<LivePlanRow[]>(
        `SELECT plan_id, count(*) AS value,
                COALESCE(SUM(quantity) FILTER (WHERE free_grant IS NULL), 0) AS units
           FROM billing_subscriptions
          WHERE created_at < $1
            AND (status IN ${ENTITLING}
                 OR (status IN ${ENDED}
                     AND COALESCE(cancelled_at, current_period_end, updated_at) >= $1))
          GROUP BY plan_id`,
        [until],
      ),
      this.dataSource.query<{ kind: string; value: string }[]>(
        `SELECT kind, count(*) AS value FROM wallet_ledger
          WHERE reason = 'purchase' AND created_at >= $1 AND created_at < $2
          GROUP BY kind`,
        window,
      ),
    ]);

    const sliced = (column: 'gross' | 'net' | 'refunded'): AnalyticsSourceRow[] =>
      revenue.map((row) => ({
        dims: {
          stream: row.stream,
          region: regionOrNull(row.region),
          plan: row.plan_id,
          surface: row.surface,
        },
        currency: row.currency,
        value: row[column],
      }));

    return [
      ...analyticsFactsOf('revenue.gross', sliced('gross')),
      ...analyticsFactsOf('revenue.net', sliced('net')),
      ...analyticsFactsOf('revenue.refunded', sliced('refunded')),
      ...analyticsFactsOf(
        'gifts.sold',
        gifts.map((row) => ({ subjects: { business: row.business_id }, value: row.value })),
      ),
      ...analyticsFactsOf(
        'gifts.gmv',
        gifts.map((row) => ({
          subjects: { business: row.business_id },
          currency: row.currency,
          value: row.gmv,
        })),
      ),
      ...analyticsFactsOf('subscriptions.started', perPlan(started)),
      ...analyticsFactsOf('subscriptions.cancelled', perPlan(cancelled)),
      ...analyticsFactsOf('subscriptions.active', perPlan(live)),
      ...analyticsFactsOf('subscriptions.mrr', await this.mrrRows(live)),
      ...analyticsFactsOf(
        'consumables.purchased',
        consumables.map((row) => ({ dims: { type: row.kind }, value: row.value })),
      ),
    ];
  }

  /**
   * One row per plan: the units its live subscriptions bill × its monthly
   * price, in its currency. TASK-092f · units, not rows — a per-group row bills
   * its quantity and a free-granted row bills nothing.
   */
  private async mrrRows(live: readonly LivePlanRow[]): Promise<AnalyticsSourceRow[]> {
    const rows = await Promise.all(
      live.map(async (row): Promise<AnalyticsSourceRow | null> => {
        const price = await this.pricing.priceFor(row.plan_id);
        if (price === null) return null;
        const monthly = monthlyAmountOf(price.amount, price.interval);
        if (monthly === null) return null;
        return {
          dims: { plan: row.plan_id },
          currency: price.currency,
          value: monthly * Number(row.units),
        };
      }),
    );
    return rows.filter((row): row is AnalyticsSourceRow => row !== null);
  }
}
