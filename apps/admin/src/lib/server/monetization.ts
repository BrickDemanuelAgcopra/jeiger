import 'server-only';

/**
 * Monetization ▸ Revenue Streams and ▸ Dynamic Pricing, and Subscriptions ▸
 * Lifetime Plans — the reads (feature map §39; `MON-2`, `MON-3`, `MON-5`;
 * TASK-092e over TASK-092a's attribution, 092c's price book and 092d's
 * streams).
 *
 * Every read is parsed with its contracts wire schema (P51): a response
 * nothing parses with has drifted by the time somebody looks. Each asks what
 * its route asks — the price book and the streams `permission.plan.read`, the
 * attribution, the revenue breakdown and a test's results
 * `permission.analytics.view` — so a role holding one and not the other sees
 * one panel and a sentence where the other would be.
 */

import {
  AdFreeConversionReportSchema,
  AdRevenueSplitReportSchema,
  AttributionCoverageSchema,
  CohortLtvReportSchema,
  PriceParityReportSchema,
  PriceQuoteSchema,
  PriceRowListSchema,
  PriceTestListSchema,
  PriceTestResultsSchema,
  RevenueBreakdownSchema,
  RevenueForecastReportSchema,
  RevenueStreamsResponseSchema,
  UnitEconomicsReportSchema,
  type AdFreeConversionReport,
  type AdRevenueSplitReport,
  type AttributionCoverage,
  type CohortLtvReport,
  type PricePlatform,
  type PriceParityReport,
  type PriceQuote,
  type PriceRowList,
  type PriceTestList,
  type PriceTestResults,
  type RevenueBreakdown,
  type RevenueDimension,
  type RevenueForecastReport,
  type RevenueStreamsResponse,
  type UnitEconomicsReport,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

/* ------------------------------------------------------ revenue streams */

/** `GET /admin/fee-schedule/streams` — every stream, priced or said to be unpriced. */
export function revenueStreams(): Promise<ReadResult<RevenueStreamsResponse>> {
  return parsed('/admin/fee-schedule/streams', RevenueStreamsResponseSchema);
}

/** `GET /admin/finance/attribution` over `[from, to)`. */
export function attributionCoverage(window: {
  readonly fromIso: string;
  readonly toIso: string;
}): Promise<ReadResult<AttributionCoverage>> {
  return parsed(
    `/admin/finance/attribution${queryString({ from: window.fromIso, to: window.toIso })}`,
    AttributionCoverageSchema,
  );
}

/** `GET /admin/finance/revenue` over `[from, to)`, sliced by one dimension. */
export function revenueBy(
  dimension: RevenueDimension,
  window: { readonly fromIso: string; readonly toIso: string },
): Promise<ReadResult<RevenueBreakdown>> {
  return parsed(
    `/admin/finance/revenue${queryString({ from: window.fromIso, to: window.toIso, dimension })}`,
    RevenueBreakdownSchema,
  );
}

/* -------------------------------------------------------- price book */

export function priceRows(planId: string): Promise<ReadResult<PriceRowList>> {
  return parsed(`/admin/plans/${encodeURIComponent(planId)}/prices`, PriceRowListSchema);
}

export function priceTests(planId?: string): Promise<ReadResult<PriceTestList>> {
  return parsed(`/admin/pricing/tests${queryString({ planId })}`, PriceTestListSchema);
}

export function priceTestResults(testId: string): Promise<ReadResult<PriceTestResults>> {
  return parsed(
    `/admin/finance/price-tests/${encodeURIComponent(testId)}/results`,
    PriceTestResultsSchema,
  );
}

export function priceParity(planId: string): Promise<ReadResult<PriceParityReport>> {
  return parsed(`/admin/pricing/parity${queryString({ planId })}`, PriceParityReportSchema);
}

export interface QuoteRequest {
  readonly country?: string | undefined;
  readonly platform?: PricePlatform | undefined;
  readonly userId?: string | undefined;
  readonly at?: string | undefined;
}

/** What the checkout would charge this buyer. A 404 is "not sold to that buyer". */
export function priceQuote(planId: string, request: QuoteRequest): Promise<ReadResult<PriceQuote>> {
  return parsed(
    `/admin/plans/${encodeURIComponent(planId)}/quote${queryString({ ...request })}`,
    PriceQuoteSchema,
  );
}

/* ------------------------------------- value drivers and finance analytics */

/*
 * TASK-092i · TASK-092g's ad-free conversions and TASK-092h's unit economics,
 * cohorts, forecast and advertising split. Every one asks
 * `permission.analytics.view`, the Analytics node's permission, which is why
 * they are drawn beneath Analytics ▸ Revenue.
 */

type Window = { readonly fromIso: string; readonly toIso: string };

/** `GET /admin/finance/ad-free-conversions` — upgrades per impression, by placement. */
export function adFreeConversions(window: Window): Promise<ReadResult<AdFreeConversionReport>> {
  return parsed(
    `/admin/finance/ad-free-conversions${queryString({ from: window.fromIso, to: window.toIso })}`,
    AdFreeConversionReportSchema,
  );
}

/** `GET /admin/finance/unit-economics` — ARPU and ARPPU per currency. */
export function unitEconomics(window: Window): Promise<ReadResult<UnitEconomicsReport>> {
  return parsed(
    `/admin/finance/unit-economics${queryString({ from: window.fromIso, to: window.toIso })}`,
    UnitEconomicsReportSchema,
  );
}

/** `GET /admin/finance/cohorts` — cumulative revenue per cohort member. */
export function cohortLtv(range: {
  readonly from: string;
  readonly to: string;
  readonly asOf: string;
}): Promise<ReadResult<CohortLtvReport>> {
  return parsed(`/admin/finance/cohorts${queryString({ ...range })}`, CohortLtvReportSchema);
}

/** `GET /admin/finance/forecast` at the route's own defaults (six months, three ahead). */
export function revenueForecast(): Promise<ReadResult<RevenueForecastReport>> {
  return parsed('/admin/finance/forecast', RevenueForecastReportSchema);
}

/** `GET /admin/ads/revenue-split` — paid advertising invoices, CPC/CPM and by market. */
export function adRevenueSplit(window: Window): Promise<ReadResult<AdRevenueSplitReport>> {
  return parsed(
    `/admin/ads/revenue-split${queryString({ from: window.fromIso, to: window.toIso })}`,
    AdRevenueSplitReportSchema,
  );
}
