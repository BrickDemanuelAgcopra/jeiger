import 'server-only';

/**
 * Monetization ▸ Partnerships/Affiliates — the reads (TASK-106l · `MON-4`;
 * ADR-164), each parsed with its contracts wire schema so a shape the API
 * changes fails here as "unavailable" rather than drawing a wrong figure (the
 * P51 rule).
 *
 * Every route here asks `permission.plan.read` (PRD §12 q1114), the fee
 * schedule's read; it is non-mutating, so the Read-only Auditor sees the whole
 * console. The writes are `partners.actions.ts`, on `permission.finance.manage`.
 *
 * TASK-106u adds the payouts (`/admin/affiliate-payouts`) and the ordering
 * providers' statements (`/admin/ordering-statements`), both read on the same
 * key (PRD §12 q1157, q1158).
 */

import {
  AffiliatePayoutListSchema,
  AffiliatePayoutSchema,
  AdminClickOutListSchema,
  AdminOrderingReferralListSchema,
  AdminReportedOrderListSchema,
  ClickOutSummarySchema,
  OrderingStatementListSchema,
  OrderingStatementSchema,
  AdminAffiliateConversionListSchema,
  AdminAffiliateConversionSchema,
  AffiliateLinkListSchema,
  PartnerContractListSchema,
  PartnerListSchema,
  PartnerSchema,
  type AdminAffiliateConversion,
  type AdminAffiliateConversionList,
  type AffiliateConversionState,
  type AffiliatePayout,
  type AffiliatePayoutList,
  type AffiliatePayoutStatus,
  type AdminClickOutList,
  type AdminOrderingReferralList,
  type AdminReportedOrderList,
  type ClickOutSummary,
  type OrderingStatement,
  type OrderingStatementList,
  type AffiliateLinkList,
  type Partner,
  type PartnerContract,
  type PartnerKind,
  type PartnerList,
  type PartnerState,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One page of each list, under the API's maximum of 100. */
export const PARTNER_PAGE_SIZE = 25;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

const partnerBase = (id: string): string => `/admin/partners/${encodeURIComponent(id)}`;

/** The registry, newest first, by state and kind. */
export function listPartners(filter: {
  readonly state?: PartnerState;
  readonly kind?: PartnerKind;
  readonly after?: string;
}): Promise<ReadResult<PartnerList>> {
  return parsed(
    `/admin/partners${queryString({
      state: filter.state,
      kind: filter.kind,
      after: filter.after,
      limit: PARTNER_PAGE_SIZE,
    })}`,
    PartnerListSchema,
  );
}

/** The API's own maximum page, for a picker that must offer every row. */
const PICKER_PAGE_SIZE = 100;
/** A bound on the walk: a kind with more rows than this needs a search box, not a longer list. */
export const PICKER_MAX_PAGES = 20;

/**
 * Every partner of a kind, for a form's picker. One page of the registry is
 * `PARTNER_PAGE_SIZE` rows keyed on a random uuid, so a picker built from
 * `listPartners` offered an arbitrary 25 once a kind had more — the brand and
 * SDK licence forms could not offer a partner registered a minute earlier
 * (TASK-108). Walks `nextAfter` to the end, or to `PICKER_MAX_PAGES`.
 */
export async function listAllPartners(filter: {
  readonly kind: PartnerKind;
  readonly state?: PartnerState;
}): Promise<ReadResult<PartnerList>> {
  const items: Partner[] = [];
  let after: string | undefined;
  for (let page = 0; page < PICKER_MAX_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const result = await parsed(
      `/admin/partners${queryString({
        state: filter.state,
        kind: filter.kind,
        after,
        limit: PICKER_PAGE_SIZE,
      })}`,
      PartnerListSchema,
    );
    if (!result.ok) return result;
    items.push(...result.data.items);
    if (result.data.nextAfter === null) return { ok: true, data: { items, nextAfter: null } };
    after = result.data.nextAfter;
  }
  return { ok: true, data: { items, nextAfter: after ?? null } };
}

export function getPartner(id: string): Promise<ReadResult<Partner>> {
  return parsed(partnerBase(id), PartnerSchema);
}

/** Every contract with a partner, newest first. */
export async function listContracts(partnerId: string): Promise<ReadResult<PartnerContract[]>> {
  const result = await parsed(`${partnerBase(partnerId)}/contracts`, PartnerContractListSchema);
  return result.ok ? { ok: true, data: result.data.items } : result;
}

/** A partner's links, newest first. */
export function listLinks(
  partnerId: string,
  after?: string,
): Promise<ReadResult<AffiliateLinkList>> {
  return parsed(
    `${partnerBase(partnerId)}/links${queryString({ after, limit: PARTNER_PAGE_SIZE })}`,
    AffiliateLinkListSchema,
  );
}

/** Attributed, refused and reversed conversions, newest first — the fraud review. */
export function listConversions(filter: {
  readonly partnerId?: string;
  readonly state?: AffiliateConversionState;
  readonly after?: string;
}): Promise<ReadResult<AdminAffiliateConversionList>> {
  return parsed(
    `/admin/affiliate-conversions${queryString({
      partnerId: filter.partnerId,
      state: filter.state,
      after: filter.after,
      limit: PARTNER_PAGE_SIZE,
    })}`,
    AdminAffiliateConversionListSchema,
  );
}

export function getConversion(id: string): Promise<ReadResult<AdminAffiliateConversion>> {
  return parsed(
    `/admin/affiliate-conversions/${encodeURIComponent(id)}`,
    AdminAffiliateConversionSchema,
  );
}

/** Affiliate payouts, newest first, by partner and status (TASK-106u). */
export function listPayouts(filter: {
  readonly partnerId?: string;
  readonly status?: AffiliatePayoutStatus;
  readonly after?: string;
}): Promise<ReadResult<AffiliatePayoutList>> {
  return parsed(
    `/admin/affiliate-payouts${queryString({
      partnerId: filter.partnerId,
      status: filter.status,
      after: filter.after,
      limit: PARTNER_PAGE_SIZE,
    })}`,
    AffiliatePayoutListSchema,
  );
}

/** One payout with every commission entry it claimed. */
export function getPayout(id: string): Promise<ReadResult<AffiliatePayout>> {
  return parsed(`/admin/affiliate-payouts/${encodeURIComponent(id)}`, AffiliatePayoutSchema);
}

/** Recorded ordering statements, newest first, with their outcome counts (TASK-106u). */
export function listOrderingStatements(filter: {
  readonly provider?: string;
  readonly after?: string;
}): Promise<ReadResult<OrderingStatementList>> {
  return parsed(
    `/admin/ordering-statements${queryString({
      provider: filter.provider,
      after: filter.after,
      limit: PARTNER_PAGE_SIZE,
    })}`,
    OrderingStatementListSchema,
  );
}

/** One statement, every line with what it did. */
export function getOrderingStatement(id: string): Promise<ReadResult<OrderingStatement>> {
  return parsed(`/admin/ordering-statements/${encodeURIComponent(id)}`, OrderingStatementSchema);
}

/** TASK-339 · click-outs across every listing over the last thirty days. */
export async function clickOutSummary(): Promise<ReadResult<ClickOutSummary>> {
  const result = await readApi<unknown>('/admin/click-outs/summary?days=30');
  if (!result.ok) return result;
  const summary = ClickOutSummarySchema.loose().safeParse(result.data);
  return summary.success ? { ok: true, data: summary.data } : { ok: false, reason: 'unavailable' };
}

/**
 * TASK-339 · the newest Order taps, reported orders and booking click-outs, for every listing or
 * one. Three reads: the first two ask `permission.plan.read`, the third
 * `permission.analytics.view`, so each panel answers for itself.
 */
export function listOrderingReferrals(
  businessId: string | undefined,
): Promise<ReadResult<AdminOrderingReferralList>> {
  return parsed(
    `/admin/ordering-referrals${queryString({ businessId, limit: PARTNER_PAGE_SIZE })}`,
    AdminOrderingReferralListSchema,
  );
}

export function listReportedOrders(
  businessId: string | undefined,
): Promise<ReadResult<AdminReportedOrderList>> {
  return parsed(
    `/admin/ordering-referrals/orders${queryString({ businessId, limit: PARTNER_PAGE_SIZE })}`,
    AdminReportedOrderListSchema,
  );
}

export function listClickOuts(
  businessId: string | undefined,
): Promise<ReadResult<AdminClickOutList>> {
  return parsed(
    `/admin/click-outs${queryString({ businessId, limit: PARTNER_PAGE_SIZE })}`,
    AdminClickOutListSchema,
  );
}
