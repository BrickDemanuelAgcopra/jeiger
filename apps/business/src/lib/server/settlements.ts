import 'server-only';

/**
 * This venue's cost-share payouts (P77 · TASK-077b · `CS-8`, `PAY-3`; feature
 * map §28 "Receive payouts").
 *
 * `GET /businesses/:businessId/settlements` answers under
 * `permission.billing.manage` at that business: collected, both commissions,
 * the transfer and any deposit kept from a cancellation — and no payer, because
 * a venue is owed by the event, not by a person. **Parsed with the contracts
 * wire schema** (P51).
 */

import {
  BusinessEarningsSchema,
  BusinessSettlementListSchema,
  type BusinessEarnings,
  type BusinessSettlement,
  type SettlementStatus,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface BusinessSettlementPage {
  readonly items: readonly BusinessSettlement[];
  readonly total: number;
}

export async function businessSettlements(
  businessId: string,
  filter: { readonly status?: SettlementStatus | undefined } = {},
): Promise<ReadResult<BusinessSettlementPage>> {
  const read = await readApi<unknown>(
    `/businesses/${encodeURIComponent(businessId)}/settlements${queryString({
      status: filter.status,
      limit: 50,
      offset: 0,
    })}`,
  );
  if (!read.ok) return read;
  const parsed = BusinessSettlementListSchema.safeParse(read.data);
  if (!parsed.success) {
    throw new Error(
      'The API answered GET /businesses/:id/settlements with a shape this app does not recognise.',
    );
  }
  return { ok: true, data: parsed.data };
}

/** TASK-340 · one statement of what the platform paid this business in the last days. */
export async function businessEarnings(
  businessId: string,
  days = 90,
): Promise<ReadResult<BusinessEarnings>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/earnings?days=${String(days)}`,
    BusinessEarningsSchema.loose(),
  );
}
