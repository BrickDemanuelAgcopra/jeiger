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
 * - `GET /admin/dues-charges` and `GET /admin/donations` — every billed dues
 *   period and every gift (TASK-103d; P103a/P103b), read-only, under
 *   `permission.community.read`: the rsvp module's own rows, not the ledger,
 *   so they carry the period, the payout and the pledge a ledger row cannot.
 *   Both page by **page number**, as `/admin/ticket-orders` does.
 *
 * Revenue by dimension is `lib/server/monetization.ts`' `revenueBy`, which
 * Revenue Streams already reads — not a second copy.
 */

import {
  AdminDonationListSchema,
  AdminDuesChargeListSchema,
  AdminTransactionListSchema,
  PayeeRecoveryListSchema,
  RecurringRevenueListSchema,
  StoreParityListSchema,
  type AdminDonationList,
  type AdminDuesChargeList,
  type AdminTransactionList,
  type DonationStatus,
  type DuesChargeStatus,
  type PayeeRecoveryList,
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

/** The API's own page size for both lists (`ADMIN_DUES_PAGE_SIZE`, `ADMIN_DONATIONS_PAGE_SIZE`). */
export const GIVING_PAGE_SIZE = 50;

export async function duesChargesPage(filter: {
  readonly groupId?: string | undefined;
  readonly status?: DuesChargeStatus | undefined;
  readonly page: number;
}): Promise<ReadResult<AdminDuesChargeList>> {
  return parsed(
    await readApi<unknown>(`/admin/dues-charges${queryString(filter)}`),
    AdminDuesChargeListSchema,
  );
}

export async function donationsPage(filter: {
  readonly eventId?: string | undefined;
  readonly status?: DonationStatus | undefined;
  readonly page: number;
}): Promise<ReadResult<AdminDonationList>> {
  return parsed(
    await readApi<unknown>(`/admin/donations${queryString(filter)}`),
    AdminDonationListSchema,
  );
}

/** TASK-340 · what payees owe back after a lost charge, and what is still outstanding. */
export async function payeeRecoveries(): Promise<ReadResult<PayeeRecoveryList>> {
  return parsed(await readApi<unknown>('/admin/finance/recoveries'), PayeeRecoveryListSchema);
}
