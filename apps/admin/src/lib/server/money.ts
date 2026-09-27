import 'server-only';

/**
 * Money's reads over `/admin/finance/*` (`PAY-3`, `MON-2`; feature map §28,
 * §40 Money; P95 · TASK-095).
 *
 * - `GET /admin/finance/transactions` — the ledger, one `type` at a time (the
 *   route requires it), under `permission.finance.manage`.
 * - `GET /admin/finance/mrr` — recurring revenue per currency, under
 *   `permission.analytics.view`, parsed with `RecurringRevenueListSchema`,
 *   added at P95 because nothing had called the route.
 * - `GET /admin/finance/store-parity` — store purchases whose price differed
 *   from the catalogue (PRD §12 q496, answered by Money ▸ Revenue).
 *
 * Revenue by dimension is `lib/server/monetization.ts`' `revenueBy`, which
 * Revenue Streams already reads — not a second copy.
 */

import {
  AdminTransactionListSchema,
  RecurringRevenueListSchema,
  StoreParityListSchema,
  type AdminTransactionList,
  type RecurringRevenueList,
  type StoreParityRow,
  type TransactionStatus,
  type TransactionType,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const LEDGER_PAGE_SIZE = 50;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

export async function ledgerPage(filter: {
  readonly type: TransactionType;
  readonly status?: TransactionStatus | undefined;
  readonly offset: number;
}): Promise<ReadResult<AdminTransactionList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/finance/transactions${queryString({ ...filter, limit: LEDGER_PAGE_SIZE })}`,
    ),
    AdminTransactionListSchema,
  );
}

export async function recurringRevenue(): Promise<ReadResult<RecurringRevenueList>> {
  return parsed(await readApi<unknown>('/admin/finance/mrr'), RecurringRevenueListSchema);
}

export async function storeParity(): Promise<ReadResult<{ items: StoreParityRow[] }>> {
  return parsed(
    await readApi<unknown>('/admin/finance/store-parity?limit=50'),
    StoreParityListSchema,
  );
}
