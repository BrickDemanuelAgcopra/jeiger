/**
 * TASK-092h · `MON-5` — feature map §39 "Revenue attribution & finance
 * analytics": "cohort LTV, ARPU/ARPPU, … forecasting", and the two splits P79
 * and P92a left open (q512's CPM line, q786's per-market advertising line).
 *
 * Every figure here is a pure function of rows the API has already read, so
 * the service reads, asks, answers — and a test can compute the same numbers
 * from a fixture ledger. Four rules hold throughout:
 *
 * - **Currencies are never added together.** Every figure is per currency; a
 *   platform that sells in GBP and USD has two ARPUs, not one.
 * - **A sale is what `GET /admin/finance/revenue` calls one**: a movement that
 *   is not a reversal, in a status that took money. `gross` is what the payer
 *   paid, `net` the platform's fee on it. Refunds are not netted out (q828).
 * - **Unmeasured is `null`, never zero** (P85e): an ARPU with nobody active, an
 *   ARPPU with nobody paying, a forecast from too little history.
 * - **An average is a statistic, not money**: rounded to whole minor units once,
 *   at the end, and never charged.
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Apportionment
 * ---------------------------------------------------------------------------
 */

/**
 * Split `total` minor units in proportion to `weights`, exactly: floors, then
 * the leftover units to the largest remainders (ties to the earlier part).
 * The parts always sum to `total`. All-zero weights put everything on the first
 * part — a total that exists must land somewhere, and "the first" is at least
 * deterministic. Weights are integers (milli-minor spend), so no float enters.
 */
export function apportionByWeight(total: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new RangeError(`apportionByWeight: ${total} is not a safe non-negative amount`);
  }
  if (weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) {
    throw new RangeError('apportionByWeight: weights must be safe non-negative integers');
  }
  if (weights.length === 0) {
    if (total !== 0) throw new RangeError('apportionByWeight: nothing to apportion onto');
    return [];
  }
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (sum === 0) return weights.map((_, index) => (index === 0 ? total : 0));

  const big = BigInt(total);
  const bigSum = BigInt(sum);
  const floors = weights.map((weight) => (big * BigInt(weight)) / bigSum);
  const parts = floors.map(Number);
  let leftover = total - parts.reduce((acc, part) => acc + part, 0);
  const order = weights
    .map((weight, index) => ({ index, remainder: (big * BigInt(weight)) % bigSum }))
    .toSorted((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
  for (const { index } of order) {
    if (leftover === 0) break;
    parts[index] = (parts[index] ?? 0) + 1;
    leftover -= 1;
  }
  return parts;
}

/*
 * ---------------------------------------------------------------------------
 * The advertising invoice's split (q512, q786)
 * ---------------------------------------------------------------------------
 */

/**
 * The lines an advertising invoice is split into: the auction's CPC and CPM,
 * and (TASK-106k) email placements and syndicated network spend.
 */
export const AD_REVENUE_LINES = ['cpc', 'cpm', 'email', 'syndicated'] as const;
export const AdRevenueLineSchema = z.enum(AD_REVENUE_LINES);
export type AdRevenueLine = z.infer<typeof AdRevenueLineSchema>;

/** One campaign's accrued spend on an invoice: its bid model and the market it ran in. */
export interface AdSpendPart {
  readonly bidModel: AdRevenueLine;
  /** The campaign's `region`, `null` when it was not confined to one. */
  readonly market: string | null;
  readonly spendMillis: number;
}

/** `ad_invoices.split_json` — frozen when the invoice is raised. Each list sums to the invoice. */
export const AdInvoiceSplitSchema = z
  .object({
    lines: z.array(z.object({ line: AdRevenueLineSchema, amount: z.int().nonnegative() }).strict()),
    markets: z.array(
      z.object({ market: z.string().length(2).nullable(), amount: z.int().nonnegative() }).strict(),
    ),
  })
  .strict();
export type AdInvoiceSplit = z.infer<typeof AdInvoiceSplitSchema>;

/**
 * An invoice of `amountMinor` split by bid model and by market in proportion
 * to the milli-minor spend each accrued. Reporting only: the advertiser is
 * charged the one amount they always were (q786 — invoicing per market would
 * change what they pay).
 */
export function adInvoiceSplit(amountMinor: number, parts: readonly AdSpendPart[]): AdInvoiceSplit {
  const byLine = new Map<AdRevenueLine, number>();
  const byMarket = new Map<string | null, number>();
  for (const part of parts) {
    byLine.set(part.bidModel, (byLine.get(part.bidModel) ?? 0) + part.spendMillis);
    byMarket.set(part.market, (byMarket.get(part.market) ?? 0) + part.spendMillis);
  }
  const lineKeys = AD_REVENUE_LINES.filter((line) => byLine.has(line));
  const marketKeys = [...byMarket.keys()].toSorted((a, b) =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1,
  );
  const lineAmounts = apportionByWeight(
    lineKeys.length === 0 ? 0 : amountMinor,
    lineKeys.map((line) => byLine.get(line) ?? 0),
  );
  const marketAmounts = apportionByWeight(
    marketKeys.length === 0 ? 0 : amountMinor,
    marketKeys.map((market) => byMarket.get(market) ?? 0),
  );
  return {
    lines: lineKeys.map((line, index) => ({ line, amount: lineAmounts[index] ?? 0 })),
    markets: marketKeys.map((market, index) => ({ market, amount: marketAmounts[index] ?? 0 })),
  };
}

/** `GET /admin/ads/revenue-split` — paid advertising invoices in a window, per currency. */
export const AdRevenueSplitReportSchema = z
  .object({
    from: IsoDateTimeSchema,
    to: IsoDateTimeSchema,
    currencies: z.array(
      z
        .object({
          currency: CurrencyCodeSchema,
          invoiced: z.int().nonnegative(),
          lines: AdInvoiceSplitSchema.shape.lines,
          markets: AdInvoiceSplitSchema.shape.markets,
          /** Invoices raised before TASK-092h, which carry no split. */
          unsplit: z.int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type AdRevenueSplitReport = z.infer<typeof AdRevenueSplitReportSchema>;

/**
 * Paid invoices summed per currency: the invoiced total, the split lines and
 * markets added across the invoices that carry a split, and the total of those
 * that do not (`unsplit`) — so `Σ lines + unsplit = invoiced` in every currency.
 * A split that no longer parses is counted unsplit rather than guessed at.
 */
export function summariseAdRevenue(
  invoices: readonly { currency: string; amount: number; split: unknown }[],
): AdRevenueSplitReport['currencies'] {
  interface Acc {
    invoiced: number;
    unsplit: number;
    lines: Map<AdRevenueLine, number>;
    markets: Map<string | null, number>;
  }
  const byCurrency = new Map<string, Acc>();
  for (const invoice of invoices) {
    const acc = byCurrency.get(invoice.currency) ?? {
      invoiced: 0,
      unsplit: 0,
      lines: new Map(),
      markets: new Map(),
    };
    acc.invoiced += invoice.amount;
    const split = AdInvoiceSplitSchema.safeParse(invoice.split);
    if (split.success) {
      for (const row of split.data.lines)
        acc.lines.set(row.line, (acc.lines.get(row.line) ?? 0) + row.amount);
      for (const row of split.data.markets) {
        acc.markets.set(row.market, (acc.markets.get(row.market) ?? 0) + row.amount);
      }
    } else {
      acc.unsplit += invoice.amount;
    }
    byCurrency.set(invoice.currency, acc);
  }
  return [...byCurrency.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, acc]) => ({
      currency: currency as AdRevenueSplitReport['currencies'][number]['currency'],
      invoiced: acc.invoiced,
      lines: AD_REVENUE_LINES.filter((line) => acc.lines.has(line)).map((line) => ({
        line,
        amount: acc.lines.get(line) ?? 0,
      })),
      markets: [...acc.markets.entries()]
        .toSorted(([a], [b]) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1))
        .map(([market, amount]) => ({ market, amount })),
      unsplit: acc.unsplit,
    }));
}

/*
 * ---------------------------------------------------------------------------
 * ARPU and ARPPU
 * ---------------------------------------------------------------------------
 */

/** One payer's sales in one currency and UTC month — the grain every figure below reads. */
export interface PayerMonthSales {
  readonly payerId: string;
  readonly currency: string;
  /** `YYYY-MM`, UTC. */
  readonly month: string;
  readonly gross: number;
  readonly net: number;
}

/** Revenue ÷ people, rounded to whole minor units; `null` when there is nobody to divide by. */
export function perHead(revenue: number, people: number | null): number | null {
  if (people === null || people <= 0) return null;
  return Math.round(revenue / people);
}

export const MoneyPairSchema = z
  .object({ gross: z.int().nullable(), net: z.int().nullable() })
  .strict();

export const UnitEconomicsRowSchema = z
  .object({
    currency: CurrencyCodeSchema,
    gross: z.int().nonnegative(),
    net: z.int().nonnegative(),
    /** Distinct accounts with a sale in this currency in the window. */
    payingAccounts: z.int().nonnegative(),
    /** Revenue per active account — `null` when active accounts could not be counted. */
    arpu: MoneyPairSchema,
    /** Revenue per paying account. */
    arppu: MoneyPairSchema,
  })
  .strict();
export type UnitEconomicsRow = z.infer<typeof UnitEconomicsRowSchema>;

/** `GET /admin/finance/unit-economics`. */
export const UnitEconomicsReportSchema = z
  .object({
    from: IsoDateTimeSchema,
    to: IsoDateTimeSchema,
    /**
     * Distinct active accounts over the window's UTC days (the P89 HyperLogLog,
     * kept 32 days), `null` when the window reaches past what is kept or Redis
     * could not answer — ARPU is then `null` too.
     */
    activeAccounts: z.int().nonnegative().nullable(),
    /** Distinct paying accounts across every currency. */
    payingAccounts: z.int().nonnegative(),
    currencies: z.array(UnitEconomicsRowSchema),
  })
  .strict();
export type UnitEconomicsReport = z.infer<typeof UnitEconomicsReportSchema>;

/** ARPU and ARPPU per currency from a window's payer-month sales. */
export function unitEconomics(
  sales: readonly PayerMonthSales[],
  activeAccounts: number | null,
): { payingAccounts: number; currencies: UnitEconomicsRow[] } {
  const byCurrency = new Map<string, { gross: number; net: number; payers: Set<string> }>();
  const payers = new Set<string>();
  for (const sale of sales) {
    if (sale.gross <= 0 && sale.net <= 0) continue;
    const entry = byCurrency.get(sale.currency) ?? { gross: 0, net: 0, payers: new Set() };
    entry.gross += sale.gross;
    entry.net += sale.net;
    entry.payers.add(sale.payerId);
    byCurrency.set(sale.currency, entry);
    payers.add(sale.payerId);
  }
  const currencies = [...byCurrency.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, entry]) => ({
      currency: currency as UnitEconomicsRow['currency'],
      gross: entry.gross,
      net: entry.net,
      payingAccounts: entry.payers.size,
      arpu: {
        gross: perHead(entry.gross, activeAccounts),
        net: perHead(entry.net, activeAccounts),
      },
      arppu: {
        gross: perHead(entry.gross, entry.payers.size),
        net: perHead(entry.net, entry.payers.size),
      },
    }));
  return { payingAccounts: payers.size, currencies };
}

/*
 * ---------------------------------------------------------------------------
 * Cohort LTV
 * ---------------------------------------------------------------------------
 */

/** `YYYY-MM` of an instant, UTC. */
export function utcMonthOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}

/** Whole months from `from` to `to`, both `YYYY-MM`. */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

/** The `YYYY-MM` `offset` months after `month`. */
export function addMonths(month: string, offset: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

export const CohortLtvSchema = z
  .object({
    /** The UTC month of the members' first sale in this currency. */
    cohort: z.string().regex(/^\d{4}-\d{2}$/u),
    currency: CurrencyCodeSchema,
    size: z.int().positive(),
    /** Month 0 is the cohort's own; the last is the report's month. Cumulative per member. */
    months: z.array(
      z
        .object({
          offset: z.int().nonnegative(),
          gross: z.int().nonnegative(),
          net: z.int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type CohortLtv = z.infer<typeof CohortLtvSchema>;

/** `GET /admin/finance/cohorts`. */
export const CohortLtvReportSchema = z
  .object({
    /** First and last cohort month included, `YYYY-MM`. */
    from: z.string(),
    to: z.string(),
    cohorts: z.array(CohortLtvSchema),
  })
  .strict();
export type CohortLtvReport = z.infer<typeof CohortLtvReportSchema>;

/**
 * Cumulative revenue per cohort member, month by month.
 *
 * A payer's cohort is the month of their **first** sale in that currency across
 * *all* of `sales` — so the caller passes every payer-month up to `asOf`, and
 * `fromCohort`/`toCohort` only choose which cohorts are reported. A member who
 * bought nothing in a month still counts in the cohort's size: LTV is revenue
 * per acquired payer, and dropping the lapsed would inflate it.
 */
export function cohortLtv(
  sales: readonly PayerMonthSales[],
  range: { readonly fromCohort: string; readonly toCohort: string; readonly asOf: string },
): CohortLtv[] {
  const first = new Map<string, string>();
  for (const sale of sales) {
    if (sale.gross <= 0 && sale.net <= 0) continue;
    const key = `${sale.currency}\u0000${sale.payerId}`;
    const seen = first.get(key);
    if (seen === undefined || sale.month < seen) first.set(key, sale.month);
  }

  interface Acc {
    members: Set<string>;
    gross: number[];
    net: number[];
  }
  const cohorts = new Map<string, Acc>();
  const accFor = (cohort: string, currency: string): Acc => {
    const key = `${cohort}\u0000${currency}`;
    const found = cohorts.get(key);
    if (found !== undefined) return found;
    const span = monthsBetween(cohort, range.asOf) + 1;
    const created: Acc = {
      members: new Set(),
      gross: Array.from({ length: span }, () => 0),
      net: Array.from({ length: span }, () => 0),
    };
    cohorts.set(key, created);
    return created;
  };

  for (const sale of sales) {
    if (sale.month > range.asOf) continue;
    const cohort = first.get(`${sale.currency}\u0000${sale.payerId}`);
    if (cohort === undefined || cohort < range.fromCohort || cohort > range.toCohort) continue;
    const acc = accFor(cohort, sale.currency);
    acc.members.add(sale.payerId);
    const offset = monthsBetween(cohort, sale.month);
    acc.gross[offset] = (acc.gross[offset] ?? 0) + sale.gross;
    acc.net[offset] = (acc.net[offset] ?? 0) + sale.net;
  }

  return [...cohorts.entries()]
    .map(([key, acc]) => {
      const [cohort, currency] = key.split('\u0000') as [string, string];
      let gross = 0;
      let net = 0;
      const size = acc.members.size;
      return {
        cohort,
        currency: currency as CohortLtv['currency'],
        size,
        months: acc.gross.map((monthGross, offset) => {
          gross += monthGross;
          net += acc.net[offset] ?? 0;
          return { offset, gross: Math.round(gross / size), net: Math.round(net / size) };
        }),
      };
    })
    .toSorted((a, b) =>
      a.cohort === b.cohort
        ? a.currency < b.currency
          ? -1
          : a.currency > b.currency
            ? 1
            : 0
        : a.cohort < b.cohort
          ? -1
          : 1,
    );
}

/*
 * ---------------------------------------------------------------------------
 * Forecasting
 * ---------------------------------------------------------------------------
 */

/** The fewest complete months a trend is drawn through. Two points always fit a line exactly. */
export const FORECAST_MIN_HISTORY = 3;

export const RevenueForecastSchema = z
  .object({
    currency: CurrencyCodeSchema,
    /** Complete UTC months, oldest first, each `{ month, net }`. */
    history: z.array(z.object({ month: z.string(), net: z.int().nonnegative() }).strict()),
    /** `null` when there are fewer than {@link FORECAST_MIN_HISTORY} months to draw through. */
    projection: z
      .array(z.object({ month: z.string(), net: z.int().nonnegative() }).strict())
      .nullable(),
    /** Change in monthly net revenue per month, minor units; `null` with no projection. */
    slope: z.number().nullable(),
  })
  .strict();
export type RevenueForecast = z.infer<typeof RevenueForecastSchema>;

/** `GET /admin/finance/forecast`. */
export const RevenueForecastReportSchema = z
  .object({
    method: z.literal('linear_trend'),
    asOf: z.string(),
    currencies: z.array(RevenueForecastSchema),
  })
  .strict();
export type RevenueForecastReport = z.infer<typeof RevenueForecastReportSchema>;

/**
 * An ordinary least-squares line through `values` (month 0 … n-1), extended
 * `horizon` months, never below zero and rounded to whole minor units. `null`
 * below {@link FORECAST_MIN_HISTORY} points. A trend, stated as one: it knows
 * nothing about seasonality, a price change or a launch.
 */
export function linearForecast(
  values: readonly number[],
  horizon: number,
): { projection: number[]; slope: number } | null {
  const n = values.length;
  if (n < FORECAST_MIN_HISTORY || horizon < 1) return null;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((acc, value) => acc + value, 0) / n;
  let covariance = 0;
  let variance = 0;
  for (let x = 0; x < n; x += 1) {
    covariance += (x - meanX) * ((values[x] ?? 0) - meanY);
    variance += (x - meanX) ** 2;
  }
  const slope = covariance / variance;
  const intercept = meanY - slope * meanX;
  const projection = Array.from({ length: horizon }, (_, index) =>
    Math.max(0, Math.round(intercept + slope * (n + index))),
  );
  return { projection, slope };
}

/** Bounds on the forecast's query: months of history read, months projected. */
export const FORECAST_HISTORY_MONTHS = { min: FORECAST_MIN_HISTORY, max: 36, default: 6 } as const;
export const FORECAST_HORIZON_MONTHS = { min: 1, max: 12, default: 3 } as const;
