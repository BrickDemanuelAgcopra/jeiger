import 'server-only';

/**
 * Permits as the dashboard reads them — TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * Two reads, each parsed with the contracts' wire schema (a `.strict()` schema
 * nothing parses with drifts silently):
 *
 * - the business's **seller permits** (`GET /businesses/:id/permits`,
 *   `permission.business.edit`);
 * - a product's **Permits section** (`GET …/products/:productId/permits`,
 *   `permission.product.manage`): each kind its type lists, the newest permit
 *   of it, whether it is live, and what blocks publishing today.
 *
 * Proof URLs are short-lived signed URLs the API mints for this team only.
 */

import {
  PermitListSchema,
  ProductPermitStateSchema,
  type Permit,
  type ProductPermitState,
} from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

export async function businessPermits(businessId: string): Promise<ReadResult<readonly Permit[]>> {
  const read = await readApi(
    `/businesses/${encodeURIComponent(businessId)}/permits`,
    PermitListSchema,
  );
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function productPermitState(
  businessId: string,
  productId: string,
): Promise<ReadResult<ProductPermitState>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}/permits`,
    ProductPermitStateSchema,
  );
}
