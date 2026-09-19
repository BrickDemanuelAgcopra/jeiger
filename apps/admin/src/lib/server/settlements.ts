import 'server-only';

/**
 * Money ▸ Cost-Share Settlements, ▸ Refunds, ▸ Payouts and ▸ Disputes (P77 ·
 * TASK-077b · `CS-8`, `PAY-3`; feature map §28, §40 Money; ADR-085).
 *
 * Four reads, each parsed with its contracts wire schema (P51) — a schema
 * nothing parses with drifts silently — under `permission.finance.manage`, the
 * Money console's read permission.
 */

import {
  AdminDisputeListSchema,
  AdminSettlementDetailSchema,
  AdminSettlementListSchema,
  AdminTransactionListSchema,
  type AdminDisputeList,
  type AdminSettlementDetail,
  type AdminSettlementList,
  type AdminTransactionList,
  type SettlementStatus,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

export function adminSettlements(
  filter: { readonly status?: SettlementStatus | undefined } = {},
): Promise<ReadResult<AdminSettlementList>> {
  return parsed(
    `/admin/settlements${queryString({ status: filter.status, limit: 100, offset: 0 })}`,
    AdminSettlementListSchema,
  );
}

export function adminSettlement(settlementId: string): Promise<ReadResult<AdminSettlementDetail>> {
  return parsed(
    `/admin/settlements/${encodeURIComponent(settlementId)}`,
    AdminSettlementDetailSchema,
  );
}

/** Ledger rows of one type: `refund` for Money ▸ Refunds, `payout` for ▸ Payouts. */
export function adminLedger(type: 'refund' | 'payout'): Promise<ReadResult<AdminTransactionList>> {
  return parsed(
    `/admin/finance/transactions${queryString({ type, limit: 100, offset: 0 })}`,
    AdminTransactionListSchema,
  );
}

export function adminDisputes(): Promise<ReadResult<AdminDisputeList>> {
  return parsed(
    `/admin/finance/disputes${queryString({ limit: 100, offset: 0 })}`,
    AdminDisputeListSchema,
  );
}
